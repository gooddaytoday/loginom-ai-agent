import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema, ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {createBridge} from '../lib/bridge.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

const copy = findStudioOp('dock_storage_copy');

const path = '/user/sales/sales.csv';
const destination = '/user/sales/sales — копия.csv';
const request = {path, operation_id: 'copy-sales'};

function fixture({occupied = false, racing = false, corrupt = false, lostReply = false} = {}) {
  const contents = Uint8Array.of(0, 100, 255);
  const files = new Map([[path, contents]]);
  if (occupied) files.set(destination, Uint8Array.of(42));
  const calls = [];
  const streams = new Set();
  const document = {createTreeWalker: () => ({nextNode: () => null})};
  const preparation = {id: 'doc', document};
  const connection = {Connected: true, UserName: 'user', FRemoteSession: {}, FSession: {}, Session: {get_FileStorage: () => storage}};
  const form = {FReconnecting: false, FMapTree: {FServerConnection: connection, PackageNodes: {Count: 0}}};
  const storage = {
    FileExists(path) { calls.push(['exists', path]); return files.has(path); },
    DirectoryExists() { return false; },
    GetFileInfo(path) {
      calls.push(['stat', path]);
      return {Size: files.get(path)?.length, Time: new Date(45678)};
    },
    OpenFile(path, mode, share) {
      assert.equal(mode, 0);
      assert.equal(share, 2);
      const content = files.get(path);
      let offset = 0;
      const handle = {
        ReadBuffer(bytes) { bytes.set(content.subarray(offset, offset + bytes.length)); offset += bytes.length; },
      };
      streams.add(handle);
      return handle;
    },
    CopyFile(source, target, overwrite) {
      calls.push(['copy', source, target, overwrite]);
      assert.equal(overwrite, false);
      if (racing) {
        files.set(target, Uint8Array.of(42));
        throw Error('System error, (OS Code 17): File exists');
      }
      files.set(target, corrupt ? Uint8Array.of(0, 100, 1) : files.get(source).slice());
      return true;
    },
  };
  const binding = {origin: 'https://loginom.invalid', loginom_build: '7.4.2', session_id: 'session', document_id: 'doc', loginom_account: 'user',
    directories: {inputs: '/user', packages: '/user', exports: '/user'}};
  const page = {url: () => binding.origin, evaluate: (fn, input) => runInNewContext(`(${fn})(input)`, {
    input, URL, document, __loginomDockPreparationV1: preparation, location: {origin: binding.origin},
    bg: {app: {Version: '7.4.2', Application: {FInstance: {FMainForm: form}}},
      TBGFileOpenMode: {fomRead: 0}, TBGShareFileMode: {sfmShareDenyWrite: 2}},
    ReleaseObject: value => streams.delete(value),
  }), locator: selector => ({waitFor: async () => {}, count: async () => 1, isVisible: async () => true,
    innerText: async () => selector.includes('p.h;p.t') ? 'Восстановление сессии'
      : selector.includes('tlb;yes') ? 'Восстановить' : 'Обнаружен разрыв связи. Восстановить сессию?',
    click: async () => { calls.push(['restore']); connection.Connected = true; form.FReconnecting = false; }}),
    waitForFunction: async fn => assert.equal(await page.evaluate(fn), true)};
  const runtime = createActionRuntime({pinned: {actions: new Map(), selectors: new Map()}, getStorageBinding: () => binding,
    execute: async code => {
      const reply = await runInNewContext(code)(page);
      if (lostReply && !code.includes('"receipt_read":true')) throw Error('Browser response was lost');
      return reply;
    }});
  return {runtime, files, contents, calls, streams, page, binding,
    disconnect: () => { connection.Connected = false; form.FReconnecting = true; }};
}

test('FILES-01 verifies the original bytes and the new file in the same folder', async () => {
  const {runtime, files, contents, calls, streams} = fixture();
  const result = await runtime.runStudioOp(copy, request);
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.destination, destination);
  assert.equal(result.output.bytes_verified, true);
  assert.equal(result.output.bytes, contents.length);
  assert.deepEqual([...files.keys()], [path, destination]);
  assert.deepEqual(files.get(path), contents);
  assert.deepEqual(files.get(destination), contents);
  const write = calls.findIndex(([method]) => method === 'copy');
  assert.ok(calls.slice(0, write).some(([method, value]) => method === 'stat' && value === path));
  assert.ok(calls.slice(write + 1).some(([method, value]) => method === 'stat' && value === destination));
  assert.equal(streams.size, 0);
  assert.deepEqual(await runtime.runStudioOp(copy, request), result);
  assert.equal(calls.filter(([method]) => method === 'copy').length, 1);
});

test('FILES-01 refuses foreign paths and leaves existing files intact even on a race', async () => {
  const foreign = fixture();
  await assert.rejects(() => foreign.runtime.runStudioOp(copy, {...request, path: '/another/sales.csv'}), /selected Loginom directory/);
  assert.deepEqual(foreign.calls, []);
  for (const options of [{occupied: true}, {racing: true}]) {
    const {runtime, files, contents, calls, streams} = fixture(options);
    const result = await runtime.runStudioOp(copy, request);
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, 'STORAGE_COPY_DESTINATION_EXISTS');
    assert.equal(result.effect_possible, false);
    assert.deepEqual(files.get(path), contents);
    assert.deepEqual(files.get(destination), Uint8Array.of(42));
    assert.equal(calls.filter(([method]) => method === 'copy').length, options.racing ? 1 : 0);
    assert.equal(streams.size, 0);
  }
});

test('FILES-01 inspects a lost reply using the original receipt without dispatching a second copy', async () => {
  const {runtime, calls} = fixture({lostReply: true});
  const result = await runtime.runStudioOp(copy, request);
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(runtime.hasUnsettledWork(), true);
  await assert.rejects(() => runtime.runStudioOp(copy, {...request, operation_id: 'second-copy'}), /pending/);
  const inspected = await runtime.inspect({operationId: request.operation_id});
  assert.equal(inspected.output.outcome.status, 'SUCCEEDED');
  assert.equal(inspected.output.outcome.output.destination, destination);
  assert.equal(runtime.hasUnsettledWork(), false);
  assert.equal(calls.filter(([method]) => method === 'copy').length, 1);
});

for (const observeFirst of [false, true]) test(`FILES-01 original-session restore after a lost copy reply (observe first: ${observeFirst})`, async t => {
  const f = fixture();
  const directory = await mkdtemp(join(tmpdir(), 'storage-copy-reconnect-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const release = JSON.parse(await readFile(new URL('../../../product/loginom-release.json', import.meta.url), 'utf8'));
  const browser = new Server({name: 'storage-fixture', version: '1'}, {capabilities: {tools: {}}});
  browser.setRequestHandler(ListToolsRequestSchema, async () => ({tools: [{name: 'browser_run_code_unsafe', inputSchema: {type: 'object'}}]}));
  browser.setRequestHandler(CallToolRequestSchema, async ({params}) => {
    const reply = await runInNewContext(params.arguments.code)(f.page);
    if (reply.action_key === 'storage.copy') {
      f.disconnect();
      throw Error('Copy reply was lost');
    }
    return {content: [{type: 'text', text: JSON.stringify(reply)}]};
  });
  const [browserTransport, browserServer] = InMemoryTransport.createLinkedPair();
  const client = new Client({name: 'storage-agent', version: '1'});
  let bridge;
  try {
    await browser.connect(browserServer);
    bridge = await createBridge({mode: 'executor-replay', resultProfile: 'user-v1', bundledCatalog: true,
      loginomUrl: f.binding.origin, storageDirectories: f.binding.directories, stateDir: directory,
      actionManifestUri: release.actionManifestUri, actionManifestSha256: release.actionManifestSha256},
    {directory, metadata: {client: 'test', clientRevision: 'd'.repeat(64), sessionId: f.binding.session_id,
      workspaceReady: true, skillRevision: 'a'.repeat(64), targetIdentity: {loginom_build: f.binding.loginom_build},
      storageBinding: f.binding}, artifactStore: await createArtifactStore({directory: join(directory, 'input')}), save: async () => {}}, {browserTransport});
    const [agentTransport, bridgeTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(agentTransport), bridge.server.connect(bridgeTransport)]);
    const call = (name, args) => client.callTool({name, arguments: args});
    const copied = await call(copy.tool.name, request);
    assert.equal(copied.structuredContent?.status, 'AMBIGUOUS');
    assert.equal(bridge.hasUnsettledWork(), true);
    if (observeFirst) {
      const observed = await call('dock_workspace_observe', {scope: 'bootstrap'});
      assert.equal(JSON.parse(observed.content[0].text).status, 'SUCCEEDED', observed.content[0].text);
    }
    const inspected = await call('dock_operation_inspect', {operation_id: request.operation_id});
    const outcome = JSON.parse(inspected.content[0].text).output?.outcome;
    assert.equal(outcome?.status, 'SUCCEEDED', inspected.content[0].text);
    assert.equal(outcome.output.destination, destination);
    assert.equal(bridge.hasUnsettledWork(), false);
    assert.equal(f.calls.filter(([method]) => method === 'restore').length, 1);
    assert.equal(f.calls.filter(([method]) => method === 'copy').length, 1);
  } finally { await client.close(); await bridge?.close(); await browser.close(); }
});

test('FILES-01 does not confirm a copy with different bytes', async () => {
  const {runtime, calls, streams} = fixture({corrupt: true});
  const result = await runtime.runStudioOp(copy, request);
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.output.bytes_verified, undefined);
  assert.equal(streams.size, 0);
  const inspected = await runtime.inspect({operationId: request.operation_id});
  assert.equal(inspected.output.outcome.status, 'AMBIGUOUS');
  assert.equal(calls.filter(([method]) => method === 'copy').length, 1);
});
