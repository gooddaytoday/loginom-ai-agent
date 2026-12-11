import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client as AgentClient} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import * as executor from '../../lib/executor.mjs';
import * as workspace from '../../lib/workspace.mjs';
import {createBundledSkillFixture} from './bundled-skill-fixture.mjs';
import {createActionCatalogFixture} from './action-catalog-fixture.mjs';
import {closeManagedResources} from '../../../src/managed-resources-close.mjs';

let current;
const target = {profile_id: 'test', loginom_build: '7.4.2', platform: 'macos', browser: 'chromium'};
const path = '/test-2/packages/result.lgp';

class ExternalClient {
  constructor(identity) {
    this.browser = identity.name === 'loginom-dock-browser';
    this.f = current;
  }
  async connect(t) { this.transport = t; }
  async close() {
    this.f.events.push(this.browser ? 'browser-close' : 'remote-close');
    this.transport?.onclose?.();
  }
  async listTools() {
    return {tools: [{name: this.browser ? 'browser_run_code_unsafe' : 'read', inputSchema: {type: 'object'}}]};
  }
  async callTool(request) {
    if (!this.browser) {
      const text = this.f.catalog.files.get(request.arguments.uris[0]);
      assert.equal(typeof text, 'string');
      return {content: [{type: 'text', text}]};
    }
    const code = request.arguments.code;
    if (code.includes('async function prepareWorkspace')) {
      const arg = code.slice(code.lastIndexOf('(page, ') + 7, -1);
      const parsed = arg.startsWith('{') ? JSON.parse(arg) : {};
      if (this.f.failedDraft) {
        return {content: [{type: 'text', text: JSON.stringify({
          status: 'NOT_READY', reason: 'NATIVE_MESSAGE_BOX_BLOCKED', phase: 'exact_workflow_ready',
          authenticated: true, target_verified: true, target,
          loginom_account: 'test-2', document_id: 'own-doc', created_draft: true, ownership_verified: false,
          effect_possible: true, operation_id: parsed.operationId, session_id: parsed.sessionId,
        })}]};
      }
      if (parsed.bindOpenOnly) {
        this.f.events.push('bind-open-only');
        if (this.f.packageClosed) {
          return {content: [{type: 'text', text: JSON.stringify({
            status: 'NOT_READY', reason: 'NO_ACTIVE_PACKAGE', authenticated: true, target_verified: true,
            target, loginom_account: 'test-2', document_id: 'own-doc', created_draft: false, effect_possible: false,
          })}]};
        }
        return {content: [{type: 'text', text: JSON.stringify({
          status: 'READY', authenticated: true, target_verified: true, target,
          loginom_account: 'test-2', document_id: 'own-doc', created_draft: false, ownership_verified: false,
          effect_possible: false, workflow_ref: {tab_tid: this.f.reopenedTab, prefix: 'MF;TF-5', workflow_id: 'own-workflow', navigation_path: []},
          package_ref: {path, persisted: true},
        })}]};
      }
      return {content: [{type: 'text', text: JSON.stringify({
        status: 'READY', authenticated: true, target_verified: true, target,
        loginom_account: 'test-2', document_id: 'own-doc', created_draft: true, ownership_verified: true,
        effect_possible: true, workflow_ref: {tab_tid: 'own-tab', prefix: 'own', workflow_id: 'own-workflow', navigation_path: []},
        package_ref: {path: null, persisted: false},
      })}]};
    }
    if (code.includes('async function observeGeometry')) {
      return {content: [{type: 'text', text: JSON.stringify({version: 1, source: 'prepare_same_browser_page', observed: {document_id: 'own-doc'}})}]};
    }
    if (code.includes('function bindFailedOpen')) {
      const parsed = JSON.parse(code.match(/const o=(\{[\s\S]*?\}),deadline=/)?.[1] ?? '{}');
      this.f.events.push(parsed.bindOnly ? 'failed-open-bind' : parsed.checkOnly ? 'failed-open-check' : 'failed-open-cleanup');
      if (parsed.bindOnly) {
        return {content: [{type: 'text', text: JSON.stringify({
          document_id: 'own-doc', account: 'test-2', tab_tid: 'own-tab', read_only: false,
          session_id: parsed.sessionId, operation_id: parsed.operationId, package_path: parsed.packagePath,
        })}]};
      }
      if (this.f.failedDraftBlocked) {
        return {content: [{type: 'text', text: JSON.stringify({
          version: 1, session_id: parsed.sessionId, document_id: 'own-doc', account: 'test-2', package_path: parsed.packagePath,
          status: 'BLOCKED', reason: this.f.failedDraftBlocked, package_closed: false, logged_out: false, unsaved_changes_discarded: false,
        })}]};
      }
      return {content: [{type: 'text', text: JSON.stringify(parsed.checkOnly
        ? {version: 1, session_id: parsed.sessionId, document_id: 'own-doc', account: 'test-2', package_path: parsed.packagePath,
            status: 'READY', reason: null, package_closed: false, logged_out: false, unsaved_changes_discarded: false}
        : {version: 1, session_id: parsed.sessionId, document_id: 'own-doc', account: 'test-2', package_path: parsed.packagePath,
            status: 'SUCCEEDED', reason: null, package_closed: true, logged_out: true, unsaved_changes_discarded: false,
            packages_before: 1, packages_after: 0})}]};
    }
    if (code.includes('async function closeOwnedPackage')) {
      const [options] = JSON.parse('[' + code.slice(code.lastIndexOf(')(page,') + 7, -1) + ']');
      this.f.cleanupOptions = options;
      this.f.events.push(options.checkOnly ? 'package-check' : 'package-cleanup');
      const dirty = this.f.saves === 1 && !this.f.reopen;
      let value;
      if (dirty) {
        value = {version: 1, session_id: 'own-session', document_id: 'own-doc', status: 'BLOCKED', package_closed: false,
          logged_out: false, account: 'test-2', package_path: path, unsaved_changes_discarded: false, packages_before: 1,
          packages_after: 1, reason: 'UNSAVED_CHANGES'};
      } else if (options.checkOnly) {
        value = {version: 1, session_id: 'own-session', document_id: 'own-doc', status: 'READY', package_closed: false,
          logged_out: false, account: 'test-2', package_path: path, unsaved_changes_discarded: false, packages_before: this.f.packageClosed ? 0 : 1,
          reason: null};
      } else if (this.f.failLogoutOnce) {
        this.f.failLogoutOnce = false;
        this.f.packageClosed = true;
        value = {version: 1, session_id: 'own-session', document_id: 'own-doc', status: 'BLOCKED', package_closed: true,
          logged_out: false, account: 'test-2', package_path: path, unsaved_changes_discarded: false, packages_before: 1,
          packages_after: 0, reason: 'CLEANUP_UNCONFIRMED', stage: 'logout_click'};
      } else {
        this.f.packageClosed = true;
        value = {version: 1, session_id: 'own-session', document_id: 'own-doc', status: 'SUCCEEDED', package_closed: true,
          logged_out: true, account: 'test-2', package_path: path, unsaved_changes_discarded: false, packages_before: 1,
          packages_after: 0, reason: null};
      }
      return {content: [{type: 'text', text: JSON.stringify(value)}]};
    }
    throw Error('Unexpected browser code');
  }
}

mock.module('@modelcontextprotocol/sdk/client/index.js', {namedExports: {Client: ExternalClient}});
mock.module('@modelcontextprotocol/sdk/client/stdio.js', {namedExports: {StdioClientTransport: class { async close() {} }, getDefaultEnvironment: () => ({})}});
mock.module('@modelcontextprotocol/sdk/client/streamableHttp.js', {namedExports: {StreamableHTTPClientTransport: class {}}});
mock.module(new URL('../../lib/workspace.mjs', import.meta.url).href, {namedExports: {
  ...workspace,
  makeWorkspacePrepareCode: options => workspace.makeWorkspacePrepareCode({...options, platform: 'darwin'}),
  resolveExecutable: async () => '/test/browser',
  ensureBrowserExit: async () => true,
  launchBrowserTransport: async () => ({transport: {}, stop: async () => true}),
}});
mock.module(new URL('../../lib/executor.mjs', import.meta.url).href, {namedExports: {
  ...executor,
  createActionRuntime: () => {
    const f = current;
    return {
      tools: executor.executorTools,
      describe: () => ({available_node_types: [], actions: [], node_types: []}),
      assertPreparationAllowed() {},
      hasActiveWork: () => false,
      hasUnsettledWork: () => false,
      async cleanupServerCache() {},
      closeArtifactDeliveries: async () => {},
      requestFailure: error => ({status: 'NOT_APPLIED', operation_id: 'refused', effect_possible: false, cleanup_complete: true, error: error.message}),
      async run(key, parameters, {operationId}) {
        if (key === 'package.save_checkpoint' || key === 'package.save_as') {
          f.saves++;
          const output = {package_ref: {path: parameters.path}};
          if (f.reopen) output.reopened = true;
          return {status: 'SUCCEEDED', operation_id: operationId, action_key: key, output};
        }
        throw Error('Unexpected action ' + key);
      },
    };
  },
}});

const {createBridge} = await import('../../lib/bridge.mjs');

async function makeFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'cleanup-tui-exit-'));
  const resources = await createBundledSkillFixture(t);
  const catalog = await createActionCatalogFixture(target);
  const f = current = {events: [], saves: 0, catalog};
  const session = {
    directory, browserCli: '/test/browser', browserRoot: '/test', browserConfig: '/test/config',
    metadata: {client: 'test', sessionId: 'own-session', clientRevision: 'a'.repeat(64)},
    async save() {},
    artifactStore: {list: () => [], async releaseUploads() { f.events.push('release-uploads'); }},
  };
  const bridge = await createBridge({
    resources: resources.resources, actionManifestUri: catalog.manifestUri, actionManifestSha256: catalog.manifestSha256,
    mode: 'executor-replay', resultProfile: 'user-v1', apiKey: 'test-only', endpoint: 'https://dock.invalid/mcp',
    stateDir: directory, loginomUrl: 'http://loginom.invalid/app', replayBootstrap: true, replayLoginUser: 'test-2',
  }, session);
  const client = new AgentClient({name: 'interactive-cleanup', version: '1'});
  const [a, b] = InMemoryTransport.createLinkedPair();
  await bridge.server.connect(b);
  await client.connect(a);
  const state = {bridge, session, client, browser: {async close() { f.events.push('managed-browser-close'); }}};
  const save = async operation_id => {
    const saved = await client.callTool({name: 'dock_action_run', arguments: {action_key: 'package.save_checkpoint', parameters: {path}, operation_id}});
    assert.equal(JSON.parse(saved.content[0].text).status, 'SUCCEEDED');
  };
  t.after(async () => {
    await client.close();
    await bridge.close();
    await rm(directory, {recursive: true, force: true});
  });
  return {directory, f, state, client, save};
}

test('interactive exit retains the original bridge until an explicit Save permits retry', async t => {
  const {directory, f, state, client, save} = await makeFixture(t);
  const prepared = await client.callTool({name: 'dock_prepare', arguments: {}});
  assert.notEqual(prepared.isError, true, JSON.stringify(prepared));
  await save('own-save');
  const result = await closeManagedResources(state, [], {prepareOnly: true});
  const refused = JSON.parse(await readFile(join(directory, 'package-cleanup.json'), 'utf8'));
  assert.equal(Object.hasOwn(refused, 'policy'), false);
  assert.deepEqual([refused.status, refused.reason, refused.package_closed, refused.logged_out, refused.unsaved_changes_discarded],
    ['BLOCKED', 'UNSAVED_CHANGES', false, false, false]);
  assert.deepEqual(result, {ready: false, reason: 'UNSAVED_CHANGES'});
  assert.equal(f.events.includes('browser-close'), false);
  assert.equal(f.events.includes('managed-browser-close'), false);
  assert.equal(f.events.includes('release-uploads'), false);
  assert.equal(f.cleanupOptions.diagnosticDiscard, false);
  await save('explicit-save');
  assert.deepEqual(await closeManagedResources(state, [], {prepareOnly: true}), {ready: true});
  const confirmed = JSON.parse(await readFile(join(directory, 'package-cleanup.json'), 'utf8'));
  assert.equal(confirmed.save_operation_id, 'explicit-save');
  assert.equal(confirmed.session_id, refused.session_id);
  assert.equal(confirmed.document_id, refused.document_id);
  assert.deepEqual([confirmed.status, confirmed.package_closed, confirmed.logged_out, confirmed.unsaved_changes_discarded],
    ['SUCCEEDED', true, true, false]);
  assert.equal(f.events.includes('browser-close'), false);
  await closeManagedResources(state, []);
  assert.deepEqual(
    f.events.filter(event => ['package-cleanup', 'browser-close', 'managed-browser-close', 'release-uploads'].includes(event)),
    ['package-cleanup', 'package-cleanup', 'browser-close', 'release-uploads', 'managed-browser-close'],
  );
});

test('interactive checkOnly verifies clean readiness without closing the bridge or package', async t => {
  const {f, state, client, save} = await makeFixture(t);
  await client.callTool({name: 'dock_prepare', arguments: {}});
  await save('own-save');
  assert.deepEqual(await closeManagedResources(state, [], {prepareOnly: true, checkOnly: true}),
    {ready: false, reason: 'UNSAVED_CHANGES'});
  await save('clean-save');
  assert.deepEqual(await closeManagedResources(state, [], {prepareOnly: true, checkOnly: true}), {ready: true});
  assert.equal(f.events.includes('package-cleanup'), false);
  assert.equal(f.events.includes('browser-close'), false);
  await save('still-active-after-check');
  assert.deepEqual(await closeManagedResources(state, [], {prepareOnly: true}), {ready: true});
  assert.deepEqual(
    f.events.filter(e => e === 'package-check' || e === 'package-cleanup'),
    ['package-check', 'package-check', 'package-cleanup'],
  );
});

test('interactive retry after reopened Save close + logout failure reuses verified tab binding', async t => {
  const {f, state, client, save} = await makeFixture(t);
  f.reopen = true;
  f.reopenedTab = 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-5';
  f.failLogoutOnce = true;
  await client.callTool({name: 'dock_prepare', arguments: {}});
  await save('reopened-save');
  assert.deepEqual(await closeManagedResources(state, [], {prepareOnly: true}),
    {ready: false, reason: 'CLEANUP_UNCONFIRMED'});
  assert.equal(f.cleanupOptions.tabTid, f.reopenedTab);
  assert.equal(f.events.filter(e => e === 'bind-open-only').length, 1);
  // Package is now closed; bindOpenOnly would fail if retried.
  assert.deepEqual(await closeManagedResources(state, [], {prepareOnly: true, checkOnly: true}), {ready: true});
  assert.equal(f.cleanupOptions.tabTid, f.reopenedTab);
  assert.deepEqual(await closeManagedResources(state, [], {prepareOnly: true}), {ready: true});
  assert.equal(f.cleanupOptions.tabTid, f.reopenedTab);
  assert.equal(f.events.filter(e => e === 'bind-open-only').length, 1);
});

test('interactive failedDraft checkOnly runs full preflight check instead of assuming READY after bind', async t => {
  const {f, state, client} = await makeFixture(t);
  f.failedDraft = true;
  f.failedDraftBlocked = 'UNSAVED_CHANGES';
  await client.callTool({name: 'dock_prepare', arguments: {intent: 'new_draft'}});
  assert.deepEqual(await closeManagedResources(state, [], {prepareOnly: true, checkOnly: true}),
    {ready: false, reason: 'UNSAVED_CHANGES'});
  assert.deepEqual(f.events.filter(e => e.startsWith('failed-open-')), ['failed-open-bind', 'failed-open-check']);
  f.failedDraftBlocked = null;
  assert.deepEqual(await closeManagedResources(state, [], {prepareOnly: true, checkOnly: true}), {ready: true});
  assert.deepEqual(f.events.filter(e => e.startsWith('failed-open-')),
    ['failed-open-bind', 'failed-open-check', 'failed-open-bind', 'failed-open-check']);
});

test('interactive unprepared prepareExit returns closed:false and does not latch bridge shutdown', async t => {
  const {state, client} = await makeFixture(t);
  assert.deepEqual(await closeManagedResources(state, [], {prepareOnly: true}), {ready: true, closed: false});
  // Unprepared chat must remain usable for subsequent preparation after a sibling refuses exit.
  const prepared = await client.callTool({name: 'dock_prepare', arguments: {}});
  assert.notEqual(prepared.isError, true, JSON.stringify(prepared));
});
