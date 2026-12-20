import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const parent = '/operator/inputs';
const request = {operation_id: 'mkdir-test', path: parent + '/Новый  каталог'};
const records = [
  {isModel: true, data: {Type: 2, FileName: '..'}},
  {isModel: true, data: {Type: 0, FileName: 'kept.csv', FilePath: parent + '/kept.csv', Size: 42, Time: '2026-01-01'}},
];

function fixture({lostReply = false, occupied = false, filtered = false, wrongParent = false,
  race = false, noServerResult = false, foreignDialog = false} = {}) {
  const f = createStudioFixture();
  const binding = {
    origin: f.globals.location.origin, loginom_build: '7.4.2', session_id: 'sess-1',
    document_id: 'doc-1', loginom_account: 'analyst',
    directories: {inputs: parent, packages: '/operator/packages', exports: '/operator/exports'},
  };
  const directories = new Set(occupied ? [parent, request.path] : [parent]);
  const files = new Set([parent + '/kept.csv']);
  const rows = [...records];
  const events = [];
  const root = f.addElement(f.document.body, 'div', {tid: 'MF;TF-1;FileStorageForm'});
  const render = () => ({...f.makeStore(rows, {filtered, visibleRows: filtered ? rows.slice(0, 1) : rows}),
    $className: 'bg.filedialog.FileStore'});
  f.addElement(root, 'div', {tid: 'MF;TF-1;FileStorageForm;pnlFileStorage;tbl',
    ext: {getStore: render}});
  class FileStorageForm {}
  class FileSenderManager {}
  f.controller.FController = Object.assign(new FileStorageForm(), {
    FView: {el: {dom: root}},
    FFileSenderManager: Object.assign(new FileSenderManager(), {CurrentDirectory: (wrongParent ? '/operator/other' : parent) + '/'}),
  });
  const create = f.addElement(root, 'button', {tid: 'MF;TF-1;FileStorageForm;btnCreateDirectory',
    text: 'Создать каталог', ext: {isDisabled: () => false}});
  create.click = () => {
    events.push('open');
    const prompt = f.addElement(f.document.body, 'div', {className: 'x-window x-message-box',
      ext: {$className: 'Ext.window.MessageBox', modal: true}});
    f.addElement(prompt, 'span', {tid: 'msgbox;p.h;p.t', text: 'Создание каталога'});
    const input = f.addElement(prompt, 'div', {tid: 'msgbox;cnt;cnt;txt',
      ext: {setValue: value => {field.value = value;}, isValid: () => true}});
    const field = f.addElement(input, 'input');
    field.value = '';
    f.addElement(prompt, 'button', {tid: 'msgbox;tlb;cancel', text: 'Отмена',
      ext: {isDisabled: () => false}}).click = () => {
      events.push('cancel');
      prompt.remove();
    };
    f.addElement(prompt, 'button', {tid: 'msgbox;tlb;ok', text: 'OK',
      ext: {isDisabled: () => false}}).click = () => {
      events.push('submit');
      const path = parent + '/' + field.value;
      if (!noServerResult) directories.add(path);
      rows.push({isModel: true, data: {Type: 1, FileName: field.value, FilePath: path}});
      prompt.remove();
    };
    if (race) files.add(request.path);
  };
  if (foreignDialog) f.showErrorDialog();
  const nativeSession = f.prepReceipt.stepSession.nativeSession;
  nativeSession.get_FileStorage = async () => ({
    FileExists: async path => files.has(path),
    DirectoryExists: async path => directories.has(path),
  });
  f.globals.setTimeout = setTimeout;
  const page = {...f.page, evaluate: async (fn, input) => {
    const expression = typeof fn === 'string' ? fn : `(${fn.toString()})(input)`;
    return structuredClone(await runInNewContext(expression, {...f.globals, input}));
  }};
  const op = findStudioOp('dock_storage_create_directory');
  const runtime = createActionRuntime({
    pinned: {actions: new Map(), selectors: new Map()},
    getStorageBinding: () => binding,
    ...f.workspaceContext,
    execute: async code => {
      const result = await runInNewContext(code)(page);
      if (lostReply && !code.includes('"receipt_read":true')) throw Error('Reply lost');
      return result;
    },
  });
  return {run: (args = request) => runtime.runStudioOp(op, args), runtime, events, directories, files};
}

test('STORAGE-66 creates exactly one directory in the bound Files folder', async () => {
  const f = fixture();
  const result = await f.run();
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output, {path: request.path, parent, created: true, package_saved: false});
  assert.deepEqual(f.events, ['open', 'submit']);
  assert.deepEqual([...f.directories], [parent, request.path]);
  assert.deepEqual(await f.run(), result);
  assert.deepEqual(f.events, ['open', 'submit']);
});

test('STORAGE-75 cancels the owned directory prompt and verifies the unchanged parent', async () => {
  const f = fixture();
  const result = await f.run({...request, mode: 'cancel'});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.created, false);
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(f.events, ['open', 'cancel']);
  assert.deepEqual([...f.directories], [parent]);
});

test('STORAGE-164 copies a regular file to another assigned folder without changing its name or bytes', async () => {
  const f = createStudioFixture();
  const source = parent + '/report.csv';
  const directory = parent + '/child';
  const destination = directory + '/report.csv';
  const original = Uint8Array.of(0, 7, 255);
  const files = new Map([[source, original]]);
  const writes = [];
  const binding = {
    origin: f.globals.location.origin, loginom_build: '7.4.2', session_id: 'sess-1',
    document_id: 'doc-1', loginom_account: 'analyst',
    directories: {inputs: parent, packages: '/operator/packages', exports: '/operator/exports'},
  };
  f.globals.bg.TBGFileOpenMode = {fomRead: 0};
  f.globals.bg.TBGShareFileMode = {sfmShareDenyWrite: 2};
  f.globals.ReleaseObject = () => {};
  f.prepReceipt.stepSession.nativeSession.get_FileStorage = async () => ({
    DirectoryExists: path => [parent, directory].includes(path),
    FileExists: path => files.has(path),
    GetFileInfo: path => ({Size: files.get(path)?.length, Time: new Date(7)}),
    OpenFile(path) {
      return {ReadBuffer: bytes => bytes.set(files.get(path))};
    },
    CopyFile(from, to, overwrite) {
      assert.equal(overwrite, false);
      writes.push([from, to]);
      files.set(to, files.get(from).slice());
      return true;
    },
  });
  const op = findStudioOp('dock_storage_copy_to');
  const runtime = createActionRuntime({
    pinned: {actions: new Map(), selectors: new Map()},
    getStorageBinding: () => binding,
    ...f.workspaceContext,
    execute: code => runInNewContext(code)({...f.page, evaluate: async (fn, input) =>
      structuredClone(await runInNewContext(typeof fn === 'string' ? fn : `(${fn.toString()})(input)`, {...f.globals, input}))}),
  });
  const args = {operation_id: 'storage-copy-to', path: source, directory};
  const result = await runtime.runStudioOp(op, args);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output, {source, destination, bytes: 3, bytes_verified: true});
  assert.equal(files.get(source), original);
  assert.deepEqual(files.get(destination), original);
  assert.deepEqual(writes, [[source, destination]]);
  const conflict = await runtime.runStudioOp(op, {...args, operation_id: 'storage-copy-to-conflict'});
  assert.equal(conflict.status, 'NOT_APPLIED');
  assert.equal(conflict.error.code, 'STORAGE_COPY_DESTINATION_EXISTS');
  assert.deepEqual(writes, [[source, destination]]);
});

test('STORAGE-71 preflights a conflict and cancels an owned prompt if a conflict appears during input', async () => {
  const occupied = fixture({occupied: true});
  assert.equal((await occupied.run()).status, 'NOT_APPLIED');
  assert.deepEqual(occupied.events, []);
  const race = fixture({race: true});
  const result = await race.run();
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, false);
  assert.deepEqual(race.events, ['open', 'cancel']);
  assert.ok(race.files.has(request.path));
  assert.equal(race.directories.has(request.path), false);
});

test('STORAGE-66 requires the exact parent and a complete model with no unrelated dialog', async () => {
  for (const options of [{wrongParent: true}, {filtered: true}, {foreignDialog: true}]) {
    const f = fixture(options);
    const result = await f.run();
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.effect_possible, false);
    assert.deepEqual(f.events, []);
  }
  const f = fixture();
  for (const path of ['/elsewhere/new', parent, parent + '/..', parent + '/bad:name', parent + '/.hidden']) {
    await assert.rejects(() => f.run({...request, path}));
  }
  assert.deepEqual(f.events, []);
});

test('STORAGE-66 stops on unconfirmed server readback and recovers a lost reply without another submission', async () => {
  const uncertain = fixture({noServerResult: true});
  const result = await uncertain.run();
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, false);
  await assert.rejects(() => uncertain.run({...request, operation_id: 'mkdir-new'}), /pending/);
  assert.deepEqual(await uncertain.run(), result);
  assert.deepEqual(uncertain.events, ['open', 'submit']);

  const lost = fixture({lostReply: true});
  assert.equal((await lost.run()).status, 'AMBIGUOUS');
  const inspected = await lost.runtime.inspect({operationId: request.operation_id});
  assert.equal(inspected.output.outcome.status, 'SUCCEEDED');
  assert.equal(inspected.output.outcome.output.path, request.path);
  assert.deepEqual(lost.events, ['open', 'submit']);
});
