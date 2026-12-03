import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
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
  const document = {};
  const connection = {Connected: true, UserName: 'user', FRemoteSession: {}, Session: {get_FileStorage: () => storage}};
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
  const binding = {origin: 'https://loginom.invalid', loginom_build: '7.4.2', document_id: 'doc', loginom_account: 'user',
    directories: {inputs: '/user', packages: '/user', exports: '/user'}};
  const page = {evaluate: (fn, input) => runInNewContext(`(${fn})(input)`, {
    input, document, __loginomDockPreparationV1: {id: 'doc', document}, location: {origin: binding.origin},
    bg: {app: {Version: '7.4.2', Application: {FInstance: {FMainForm: {FReconnecting: false, FMapTree: {FServerConnection: connection}}}}},
      TBGFileOpenMode: {fomRead: 0}, TBGShareFileMode: {sfmShareDenyWrite: 2}},
    ReleaseObject: value => streams.delete(value),
  })};
  const runtime = createActionRuntime({pinned: {actions: new Map(), selectors: new Map()}, getStorageBinding: () => binding,
    execute: async code => {
      const reply = await runInNewContext(code)(page);
      if (lostReply && !code.includes('"receipt_read":true')) throw Error('Browser response was lost');
      return reply;
    }});
  return {runtime, files, contents, calls, streams};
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
