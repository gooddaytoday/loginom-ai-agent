import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createArtifactStore } from '../../lib/artifacts.mjs';
import { createBundledSkillFixture } from './bundled-skill-fixture.mjs';
import { createActionCatalogFixture } from './action-catalog-fixture.mjs';

test('the managed bridge pins the bundled catalog without reading it from the knowledge service', async t => {
  const resources = await createBundledSkillFixture(t);
  const directory = await mkdtemp(join(tmpdir(), 'loginom-bundled-catalog-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  // The knowledge service could serve this other release; a bundled pin must still refuse it.
  const served = await createActionCatalogFixture();
  const reads = [];
  const alpha = '7.5.0-alpha+build.9001', pinnedBuild = '7.5.0-beta+build.8672';
  let actualBuild = alpha, calls = 0;
  const location = { origin: 'https://loginom.invalid', pathname: '/' };
  const page = {
    url: () => location.origin + '/',
    evaluate: async (fn, args) => runInNewContext('(' + fn.toString() + ')(args)', {
      args, location, bg: { app: { Version: actualBuild } },
    }),
    locator: selector => ({ isVisible: async () => selector.includes('edtUsername') }),
  };
  class ExternalClient {
    constructor(identity) { this.browser = identity.name === 'loginom-dock-browser'; }
    async connect(transport) { this.transport = transport; }
    async close() { this.transport?.onclose?.(); }
    async listTools() {
      return { tools: (this.browser ? ['browser_run_code_unsafe'] : ['read']).map(name => ({ name, inputSchema: { type: 'object' } })) };
    }
    async callTool(request) {
      if (this.browser) {
        calls++;
        const output = await runInNewContext(request.arguments.code)(page);
        return { content: [{ type: 'text', text: JSON.stringify(output) }] };
      }
      reads.push(request.arguments?.uris?.[0]);
      return { content: [{ type: 'text', text: served.files.get(request.arguments?.uris?.[0]) ?? '' }] };
    }
  }
  class ExternalTransport {}
  t.mock.module('@modelcontextprotocol/sdk/client/index.js', { namedExports: { Client: ExternalClient } });
  t.mock.module('@modelcontextprotocol/sdk/client/stdio.js', { namedExports: { StdioClientTransport: ExternalTransport, getDefaultEnvironment: () => ({}) } });
  t.mock.module('@modelcontextprotocol/sdk/client/streamableHttp.js', { namedExports: { StreamableHTTPClientTransport: ExternalTransport } });
  const { createBridge } = await import('../../lib/bridge.mjs');
  const session = { directory, browserCli: '/external/browser', browserConfig: '/external/config', browserRoot: '/external/browsers',
    artifactStore: await createArtifactStore({ directory: join(directory, 'input') }),
    metadata: { client: 'unit-test', clientRevision: 'd'.repeat(64), sessionId: 'user-session' }, async save() {} };
  const release = JSON.parse(await readFile(new URL('../../../../product/loginom-release.json', import.meta.url), 'utf8'));
  const config = { resources: resources.resources, endpoint: 'https://dock.invalid/mcp', apiKey: 'UNIT-NONSECRET',
    loginomUrl: 'https://loginom.invalid/?testable=true', mode: 'executor-replay', resultProfile: 'user-v1',
    actionManifestUri: release.actionManifestUri, actionManifestSha256: release.actionManifestSha256, bundledCatalog: true };
  const options = () => ({ browserTransport: new ExternalTransport() });
  await assert.rejects(createBridge({ ...config, bundledCatalog: 'true' }, session, options()), /Invalid bundled action catalog policy/);
  await assert.rejects(createBridge({ ...config, mode: 'executor-preview' }, session, options()), /Invalid bundled action catalog policy/);
  await assert.rejects(createBridge({ ...config, actionManifestUri: served.manifestUri, actionManifestSha256: served.manifestSha256 },
    session, options()), /is not bundled/);
  const bridge = await createBridge(config, session, options());
  try {
    assert.equal(session.metadata.actionManifestDigest, release.actionManifestSha256);
    assert.equal(session.metadata.catalogLifecycleStatus, 'candidate');
    assert.deepEqual(reads, []);
  } finally { await bridge.close(); }
  const matrix = [
    [alpha, true], [pinnedBuild, true], ['7.5.0-beta+build.9002', true], ['7.5.0', true],
    ['7.4.2', false], ['7.6.0-alpha+build.9001', false], ['7.5.0-alphabeta', false],
    ['7.5.0-alpha+build.', false], ['7.5.0-alpha+build.42\n', false], [null, false],
  ];
  for (const channel of ['dev', 'prod', 'beta', 'unknown', null]) {
    for (const [build, devAllowed] of matrix) {
      const managed = { ...options(), studio: { channel, build } };
      actualBuild = build;
      const count = calls;
      if (!(channel === 'dev' && devAllowed || ['prod','beta'].includes(channel) && build === pinnedBuild)) {
        await assert.rejects(createBridge(config, session, managed), /build mismatch|non-empty string|Unknown Loginom agent channel/);
        assert.equal(calls, count);
        continue;
      }
      const instance = await createBridge(config, session, managed);
      const client = new Client({ name: 'studio-' + channel, version: '1' });
      try {
        const [agent, server] = InMemoryTransport.createLinkedPair();
        await Promise.all([client.connect(agent), instance.server.connect(server)]);
        const prepare = async () => {
          const reply = await client.callTool({ name: 'dock_prepare', arguments: {} });
          return JSON.parse(reply.content[0].text).workspace;
        };
        const workspace = await prepare();
        assert.equal(workspace.status, 'LOGIN_REQUIRED');
        assert.equal(workspace.target.loginom_build, build);
        actualBuild = build === alpha ? pinnedBuild : alpha;
        const drift = await prepare();
        assert.equal(drift.reason, 'UI_BUILD_MISMATCH');
        assert.equal(drift.effect_possible, false);
      } finally { await client.close(); await instance.close(); }
    }
  }
});
