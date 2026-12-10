import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {createBridge} from '../lib/bridge.mjs';
import {createBundledSkillFixture} from './support/bundled-skill-fixture.mjs';

const unconditionalSave = [
  /save the package (?:at the end|separately|with package\.save_checkpoint)\b(?! only if the user explicitly asked\b)/gi,
  /(?:call|use) package\.save_checkpoint\b(?! only if the user explicitly asked\b)/gi,
  /save the (?:(?:completed|retained) )?scenario\b(?! only if)/gi,
  /so call dock_prepare\(intent="existing_workflow"\) before Save/gi,
];
const saveMatches = text => unconditionalSave.flatMap(pattern => text.match(pattern) ?? []);

for (const name of ['bridge', 'node-api', 'executor', 'node-apply', 'text-export-output', 'user-workflow']) {
  test(`${name} does not instruct the agent to save an unrequested package`, () => {
    const source = readFileSync(new URL(`../lib/${name}.mjs`, import.meta.url), 'utf8');
    // Include instructions split across consecutive string literals.
    const instructions = source.replace(/(['"])\s*\+\s*\1/g, '');
    assert.deepEqual(saveMatches(instructions), []);
  });
}

test('user-v1 MCP tools/list and initialize do not instruct the agent to save an unrequested package', async t => {
  const {resources} = await createBundledSkillFixture(t);
  const directory = await mkdtemp(join(tmpdir(), 'dock-no-autosave-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const {actionManifestUri, actionManifestSha256} = JSON.parse(readFileSync(
    new URL('../../../product/loginom-release.json', import.meta.url), 'utf8'));
  const browser = new Server({name: 'test-browser', version: '1'}, {capabilities: {tools: {}}});
  browser.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [{name: 'browser_run_code_unsafe', inputSchema: {type: 'object'}}],
  }));
  const [browserTransport, browserServerTransport] = InMemoryTransport.createLinkedPair();
  const [agentTransport, bridgeTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({name: 'test-agent', version: '1'});
  let bridge;
  try {
    await browser.connect(browserServerTransport);
    bridge = await createBridge({
      resources, stateDir: directory, loginomUrl: 'https://loginom.invalid/',
      mode: 'executor-replay', resultProfile: 'user-v1', bundledCatalog: true,
      storageDirectories: {inputs: '/user', packages: '/user', exports: '/user'},
      actionManifestUri, actionManifestSha256,
    }, {
      directory, metadata: {client: 'unit-test', clientRevision: 'd'.repeat(64), sessionId: 'no-autosave'},
      artifactStore: await createArtifactStore({directory: join(directory, 'input')}), async save() {},
    }, {browserTransport});
    await Promise.all([bridge.server.connect(bridgeTransport), client.connect(agentTransport)]);
    const instructions = client.getInstructions();
    const {tools} = await client.listTools();
    assert.ok(instructions);
    for (const name of ['dock_action_run', 'dock_node_apply']) assert.ok(tools.some(tool => tool.name === name), name);
    assert.deepEqual([
      ...saveMatches(instructions).map(match => `initialize: ${match}`),
      ...tools.flatMap(tool => saveMatches(JSON.stringify(tool)).map(match => `${tool.name}: ${match}`)),
    ], []);
  } finally {
    await client.close();
    await bridge?.close();
    await browser.close();
  }
});
