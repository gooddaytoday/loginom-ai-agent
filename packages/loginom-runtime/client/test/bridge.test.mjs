import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { createRedactor } from '../lib/redact.mjs';
import { actionReply, browserProcessEnvironment, createBridge } from '../lib/bridge.mjs';
import { ACTION_CATALOG_ROOT, BUNDLED_CATALOG_RELEASES } from '../lib/action-catalog.mjs';
import { createArtifactStore } from '../lib/artifacts.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createBundledSkillFixture } from './support/bundled-skill-fixture.mjs';
import { nestedWorkspacePage } from './support/nested-workspace-page.mjs';

const desktopEnvironment = { DISPLAY: ':98', XAUTHORITY: '/unit/Xauthority',
  XDG_RUNTIME_DIR: '/unit/runtime', WAYLAND_DISPLAY: 'wayland-test',
  XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' };

test('Linux browser receives only desktop settings in addition to the SDK environment', () => {
  const environment = { ...desktopEnvironment, DOCK_TEST_SECRET: 'private',
    NODE_OPTIONS: '--require=/untrusted.js', LD_PRELOAD: '/untrusted.so',
    PLAYWRIGHT_BROWSERS_PATH: '/untrusted/browser' };
  assert.deepEqual(browserProcessEnvironment('/pinned/browser', { platform: 'linux', environment }),
    { ...getDefaultEnvironment(), ...desktopEnvironment, PLAYWRIGHT_BROWSERS_PATH: '/pinned/browser' });
  assert.equal(environment.PLAYWRIGHT_BROWSERS_PATH, '/untrusted/browser');
});

test('SDK subprocess retains native Wayland selection without DISPLAY and omits unrelated environment', async () => {
  const environment = { ...desktopEnvironment, DOCK_TEST_SECRET: 'private' };
  delete environment.DISPLAY;
  const keys = [...Object.keys(desktopEnvironment), 'PLAYWRIGHT_BROWSERS_PATH', 'DOCK_TEST_SECRET'];
  const code = `process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'environment',params:
    Object.fromEntries(${JSON.stringify(keys)}.map(key=>[key,process.env[key]??null]))})+'\\n')`;
  const transport = new StdioClientTransport({ command: process.execPath, args: ['-e', code],
    env: browserProcessEnvironment('/pinned/browser', { platform: 'linux', environment }), stderr: 'pipe' });
  let timer;
  try {
    const received = new Promise((resolve, reject) => {
      transport.onmessage = resolve; transport.onerror = reject;
      timer = setTimeout(() => reject(Error('Environment probe timed out')), 10_000);
    });
    await transport.start();
    const message = await received;
    assert.equal(message.method, 'environment');
    assert.deepEqual(message.params, { ...desktopEnvironment, DISPLAY: null,
      PLAYWRIGHT_BROWSERS_PATH: '/pinned/browser', DOCK_TEST_SECRET: null });
  } finally { clearTimeout(timer); await transport.close(); }
});

for (const platform of ['darwin', 'win32']) {
  test(`${platform} browser environment is identical to the pre-fix environment`, () => {
    // Any accidental read of Linux settings on another platform fails the test.
    const environment = new Proxy(desktopEnvironment, { get() { throw Error('Unexpected desktop environment access'); } });
    assert.deepEqual(browserProcessEnvironment('/pinned/browser', { platform, environment }),
      { ...getDefaultEnvironment(), PLAYWRIGHT_BROWSERS_PATH: '/pinned/browser' });
  });
}

for (const [name, environment] of [
  ['absent settings', {}],
  ['empty settings', Object.fromEntries(Object.keys(desktopEnvironment).map(key => [key, '']))],
  ['shell functions', Object.fromEntries(Object.keys(desktopEnvironment).map(key => [key, '() { echo unsafe; }']))],
  ['non-string settings', { DISPLAY: undefined, XAUTHORITY: null, XDG_RUNTIME_DIR: 123, WAYLAND_DISPLAY: false,
    XDG_SESSION_TYPE: false, XDG_CURRENT_DESKTOP: 123 }],
]) {
  test(`Linux browser omits ${name}`, () => {
    assert.deepEqual(browserProcessEnvironment('/pinned/browser', { platform: 'linux', environment }),
      { ...getDefaultEnvironment(), PLAYWRIGHT_BROWSERS_PATH: '/pinned/browser' });
  });
}

test('user action rejected during a known node job waits instead of suggesting inspection',()=>{
 const receipt={status:'AMBIGUOUS',request_rejected:true,operation_id:'active',effect_possible:true,
  error:{code:'REQUEST_REJECTED',message:'A background node operation is running'},
  output:{active_node_job:{operation_id:'active',state:'running'},operation:{private_details:'retained locally'}}};
 const original=structuredClone(receipt),reply=actionReply(receipt,{userProfile:true,observe:true});
 assert.equal(reply.content.length,1);assert.equal(reply.structuredContent.state,'running');
 assert.equal(reply.structuredContent.status,undefined);
 assert.equal(reply.structuredContent.next_step.tool,'dock_node_wait');
 assert.deepEqual(reply.structuredContent.next_step.arguments,{operation_id:'active',timeout_ms:10000});
 assert.equal(reply.structuredContent.effect_possible,true);
 assert.ok(!reply.content[0].text.includes('private_details'));assert.deepEqual(receipt,original);
 assert.deepEqual(JSON.parse(actionReply(receipt).content[0].text),receipt);
 for(const mutate of [r=>delete r.request_rejected,r=>delete r.output.active_node_job,
  r=>{r.output.active_node_job.state='settled'},r=>{r.output.active_node_job.operation_id=''}]){
  const unknown=structuredClone(receipt);mutate(unknown);
  assert.deepEqual(JSON.parse(actionReply(unknown,{userProfile:true}).content[0].text),unknown);
 }
});

test('observation usage is a separate bounded hint and never changes the authoritative receipt', () => {
  const receipt = { status: 'SUCCEEDED', action_key: 'workspace.observe', operation_id: 'receipt-only',
    output: { observation_id: 'issued-observation', observation_kind: 'roots',
      wizard: { root_ref: 'ui-metadata' }, page: { next_cursor: 'next-page' },
      operation: { operation_id: 'pending-operation', state: 'pending' },
      recovery: { operation_id: 'recovery-operation' },
      ui: { elements: Array.from({ length: 5 }, (_, i) => ({ ref: `ui-root-${i}`, kind: 'region', allowed_actions: [] })) } } };
  const original = JSON.stringify(receipt);
  const reply = actionReply(receipt, { observe: true });
  assert.equal(reply.content[0].text, original);
  assert.equal(JSON.stringify(receipt), original);
  // The exporter selects this first unchanged status/action_key/operation_id object.
  assert.deepEqual(JSON.parse(reply.content[0].text), receipt);
  const delivered = actionReply(receipt, { observe: true, userProfile: true });
  assert.deepEqual(delivered.content, reply.content);
  assert.deepEqual(delivered.structuredContent, { operation_id: 'receipt-only' });
  for (const candidate of [{ ...receipt, status: 'NOT_APPLIED' }, { ...receipt, operation_id: null }]) {
    assert.equal(actionReply(candidate, { observe: true, userProfile: true }).structuredContent, undefined);
  }
  const usage = JSON.parse(reply.content[1].text);
  assert.equal(usage.kind, 'dock_observation_usage');
  assert.equal(usage.observation_id, 'issued-observation');
  assert.deepEqual(usage.next_page_arguments, { cursor: 'next-page' });
  assert.deepEqual(usage.root_read_arguments, [0, 1, 2].map(i => ({ root_ref: `ui-root-${i}`, observation_id: 'issued-observation' })));
  assert.equal(JSON.stringify(usage).includes('ui-metadata'), false);
  assert.equal(JSON.stringify(usage).includes('pending-operation'), false);
  assert.match(usage.reference_usage, /Metadata refs alone are not issued/);
  assert.match(usage.reference_usage, /allowed_actions/);
  assert.match(usage.receipt_id_usage, /never an observation_id alias/);
  for (const modify of [r => delete r.output.ui, r => delete r.output.observation_id,
    r => { r.output.observation_id = ''; }, r => { r.status = 'NOT_APPLIED'; }]) {
    const candidate = structuredClone(receipt); modify(candidate);
    const result = actionReply(candidate, { observe: true });
    assert.equal(result.content.length, 1);
    assert.equal(result.content[0].text, JSON.stringify(candidate));
  }
  assert.equal(actionReply(receipt).content.length, 1);
  const noCursor = structuredClone(receipt); delete noCursor.output.page.next_cursor;
  assert.equal(Object.hasOwn(JSON.parse(actionReply(noCursor, { observe: true }).content[1].text), 'next_page_arguments'), false);
  const ambiguous = structuredClone(receipt);
  ambiguous.output.ui.elements = [
    { ref: 'ui-duplicate', kind: 'region', allowed_actions: [] },
    { ref: 'ui-duplicate', kind: 'region', allowed_actions: [] },
    { ref: 'ui-button', kind: 'button', allowed_actions: ['click'] },
    { ref: 'ui-unsafe-region', kind: 'region', allowed_actions: ['click'] },
  ];
  assert.deepEqual(JSON.parse(actionReply(ambiguous, { observe: true }).content[1].text).root_read_arguments, []);
});

const testBudgetMs = 480_000;
// Round up from 1.5 times the longest run with 22 CPU stressors on mas3.
const startupBudgetMs = 240_000;
const journalBudgetMs = 420_000;
const protocolBudgetMs = 300_000;
const catalogFaults = ['initialize-one', 'list-one', 'read-one', 'list-two', 'read-two', 'list-semantic'];

test('bridge child budgets fit the parent test timeout', () => {
  assert.ok([startupBudgetMs, journalBudgetMs, protocolBudgetMs].every(budgetMs => budgetMs < testBudgetMs));
});

// One process per scenario keeps module mocks away from the rest of the suite.
async function runBridgeContract(scenario, timeout) {
  const environment = { ...process.env, ...desktopEnvironment, DOCK_TEST_SECRET: 'must-not-reach-browser',
    LOGINOM_TEST_BRIDGE_SCENARIO: scenario };
  delete environment.NODE_TEST_CONTEXT;
  let result;
  try {
    result = await promisify(execFile)(process.execPath, ['--experimental-test-module-mocks', '--test',
      '--test-isolation=none', '--test-reporter=tap', fileURLToPath(new URL('./support/bridge-contract.mjs', import.meta.url))],
    { timeout, env: environment });
  } catch (error) {
    const redactor = createRedactor();
    const diagnostic = redactor.text(`stdout:\n${String(error.stdout ?? '')}\nstderr:\n${String(error.stderr ?? '')}`).slice(0, 16000);
    const failure = error.killed ? `timed out after ${timeout} ms` : `failed (${error.signal ?? error.code ?? 'unknown'})`;
    assert.fail(`Bridge ${scenario} subprocess ${failure}.\n${diagnostic}`);
  }
  assert.match(result.stdout, /^# pass 1$/m);
  assert.match(result.stdout, /^# fail 0$/m);
}

for (const fault of catalogFaults) {
  test(`bridge startup ${fault}: retry only catalog reads before a single prepare`, { timeout: testBudgetMs },
    () => runBridgeContract(fault, startupBudgetMs));
}

test('bridge keeps application feedback recoverable over the MCP protocol', { timeout: testBudgetMs },
  () => runBridgeContract('protocol', protocolBudgetMs));

test('bridge journal preserves safe native errors and redacts private details', { timeout: testBudgetMs },
  () => runBridgeContract('journal', journalBudgetMs));

test('bridge replays dock_prepare with reordered graph_navigation keys', async t => {
  const { resources } = await createBundledSkillFixture(t);
  const directory = await mkdtemp(join(tmpdir(), 'dock-bridge-navigation-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const platform = { darwin: 'macos', win32: 'windows', linux: 'linux' }[process.platform];
  const catalogRelease = `2026.11.16-rest-save-${platform}-candidate`;
  const manifest = readFileSync(new URL(`${catalogRelease}/manifest.json`, BUNDLED_CATALOG_RELEASES), 'utf8');
  const { compatibility } = JSON.parse(manifest);
  const graph = nestedWorkspacePage({ entryOnSelection: true });
  const documentId = graph.preparation.id;
  const browser = new Server({ name: 'test-browser', version: '1' }, { capabilities: { tools: {} } });
  browser.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [{ name: 'browser_run_code_unsafe', inputSchema: { type: 'object' } }],
  }));
  browser.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    assert.equal(params.name, 'browser_run_code_unsafe');
    const { code } = params.arguments;
    let result;
    if (code.includes('async function prepareWorkspace(')) {
      // The page fixture starts with the parent workflow already bound.
      result = { status: 'READY', target: compatibility, authenticated: true, created_draft: true,
        effect_possible: true, document_id: documentId, loginom_account: 'worker', target_verified: true,
        package_ref: { path: null, persisted: false }, workflow_ref: graph.ref };
    } else if (code.includes('async function observeGeometry(')) {
      result = { version: 1, source: 'prepare_same_browser_page', observed: { document_id: documentId } };
    } else {
      result = await graph.execute(code);
    }
    return { content: [{ type: 'text', text: JSON.stringify(result) }] };
  });
  const [browserTransport, browserServerTransport] = InMemoryTransport.createLinkedPair();
  const [agentTransport, bridgeTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-agent', version: '1' });
  let bridge;
  try {
    await browser.connect(browserServerTransport);
    bridge = await createBridge({
      resources, stateDir: directory, loginomUrl: 'https://app.loginom.ai/app/?testable=true',
      mode: 'executor-replay', resultProfile: 'user-v1', bundledCatalog: true,
      actionManifestUri: `${ACTION_CATALOG_ROOT}/releases/${catalogRelease}/manifest.json`,
      actionManifestSha256: createHash('sha256').update(manifest).digest('hex'),
    }, {
      directory, metadata: { client: 'unit-test', clientRevision: 'd'.repeat(64), sessionId: 'navigation-replay' },
      artifactStore: await createArtifactStore({ directory: join(directory, 'input') }), async save() {},
    }, { browserTransport });
    await Promise.all([bridge.server.connect(bridgeTransport), client.connect(agentTransport)]);
    const prepare = async args => {
      const reply = await client.callTool({ name: 'dock_prepare', arguments: args });
      assert.notEqual(reply.isError, true, reply.content[0].text);
      return JSON.parse(reply.content[0].text).workspace;
    };

    const draft = await prepare({ intent: 'new_draft' });
    assert.equal(draft.status, 'READY', draft.reason);
    const workflow_ref = { ...draft.workflow_ref, document_id: draft.document_id };
    const request = { intent: 'existing_workflow', operation_id: 'enter', workflow_ref,
      graph_navigation: { direction: 'enter', node_ref: {
        document_id: draft.document_id, workflow_id: workflow_ref.workflow_id, node_id: 'supernode',
      } } };
    const entered = await prepare(request);
    assert.equal(entered.status, 'READY', entered.reason);
    assert.notEqual(entered.workflow_ref.workflow_id, workflow_ref.workflow_id);

    const replayed = await prepare({ ...request, graph_navigation: { node_ref: {
      node_id: 'supernode', workflow_id: workflow_ref.workflow_id, document_id: draft.document_id,
    }, direction: 'enter' } });
    assert.equal(replayed.status, 'READY', replayed.reason);
    assert.equal(replayed.replayed, true);
    assert.deepEqual(replayed.workflow_ref, entered.workflow_ref);
    assert.equal(graph.clicks(), 1);
  } finally {
    await client.close();
    await bridge?.close();
    await browser.close();
  }
});

test('bridge opens a «Моя папка» package path (/user/…) in the account folder', async t => {
  const { resources } = await createBundledSkillFixture(t);
  const directory = await mkdtemp(join(tmpdir(), 'dock-bridge-user-folder-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const platform = { darwin: 'macos', win32: 'windows', linux: 'linux' }[process.platform];
  const catalogRelease = `2026.11.16-rest-save-${platform}-candidate`;
  const manifest = readFileSync(new URL(`${catalogRelease}/manifest.json`, BUNDLED_CATALOG_RELEASES), 'utf8');
  const { compatibility } = JSON.parse(manifest);
  const graph = nestedWorkspacePage({ entryOnSelection: true });
  const documentId = graph.preparation.id;
  const prepared = [];
  const browser = new Server({ name: 'test-browser', version: '1' }, { capabilities: { tools: {} } });
  browser.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [{ name: 'browser_run_code_unsafe', inputSchema: { type: 'object' } }],
  }));
  browser.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const { code } = params.arguments;
    let result;
    if (code.includes('async function prepareWorkspace(')) {
      prepared.push(code);
      result = { status: 'READY', target: compatibility, authenticated: true, created_draft: false,
        effect_possible: false, document_id: documentId, loginom_account: 'worker', target_verified: true,
        package_ref: { path: '/worker/live-review-demo/Sales.lgp', persisted: true }, workflow_ref: graph.ref };
    } else if (code.includes('async function observeGeometry(')) {
      result = { version: 1, source: 'prepare_same_browser_page', observed: { document_id: documentId } };
    } else {
      result = await graph.execute(code);
    }
    return { content: [{ type: 'text', text: JSON.stringify(result) }] };
  });
  const [browserTransport, browserServerTransport] = InMemoryTransport.createLinkedPair();
  const [agentTransport, bridgeTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-agent', version: '1' });
  let bridge;
  try {
    await browser.connect(browserServerTransport);
    bridge = await createBridge({
      resources, stateDir: directory, loginomUrl: 'https://app.loginom.ai/app/?testable=true',
      mode: 'executor-replay', resultProfile: 'user-v1', bundledCatalog: true,
      actionManifestUri: `${ACTION_CATALOG_ROOT}/releases/${catalogRelease}/manifest.json`,
      actionManifestSha256: createHash('sha256').update(manifest).digest('hex'),
      storageDirectories: { packages: '/worker', inputs: '/worker', exports: '/worker' },
      userFolder: '/worker',
    }, {
      directory, metadata: { client: 'unit-test', clientRevision: 'd'.repeat(64), sessionId: 'user-folder' },
      artifactStore: await createArtifactStore({ directory: join(directory, 'input') }), async save() {},
    }, { browserTransport });
    await Promise.all([bridge.server.connect(bridgeTransport), client.connect(agentTransport)]);

    // The package picker addresses the account folder as /user; Loginom storage knows it as /<account>.
    const reply = await client.callTool({ name: 'dock_prepare',
      arguments: { intent: 'open_package', package_path: '/user/live-review-demo/Sales.lgp' } });
    assert.notEqual(reply.isError, true, reply.content[0].text);
    assert.equal(prepared.length, 1);
    assert.match(prepared[0], /\/worker\/live-review-demo\/Sales\.lgp/);
    assert.doesNotMatch(prepared[0], /\/user\/live-review-demo/);
    // Storage tools take the same /user name for the account folder (2.9: the agent gave up on /user).
    for (const path of ['/user', '/user/live-review-demo']) {
      const listed = await client.callTool({ name: 'dock_storage_list', arguments: { operation_id: 'list-' + path.length, path } });
      const body = JSON.parse(listed.content[0].text.split('\n\n')[0]);
      assert.notEqual(body.error?.message, 'Destination is outside the selected Loginom directory', path);
    }
  } finally {
    await client.close();
    await bridge?.close();
    await browser.close();
  }
});
