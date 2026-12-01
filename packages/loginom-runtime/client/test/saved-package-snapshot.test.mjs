import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {makeSavedPackageSnapshotCode, parseSavedPackageBytes} from '../lib/saved-package-snapshot.mjs';

test('reads a saved package for a step in another module and restores the active module tab', async () => {
  const bytes = await readFile(new URL('../../../loginom-host/test/fixtures/package-docs/deep.lgp', import.meta.url));
  const origin = 'https://loginom.test', tabTid = 'module-b-tab', document = {};
  const path = '/analyst/Package.lgp';
  let downloads = 0, modified = false, editWhileReading = false;
  class PackageTreeNode {
    PackageFileName = path;
    Package = {};
    HasRunningNodes() { return false; }
  }
  class FileStorageForm { FFileStorage = {}; }
  class BrowserBytes extends Uint8Array { toBase64() { return Buffer.from(this).toString('base64'); } }
  class FileDownloader {
    FullFilename = path;
    async GetFileSize() { downloads++; return bytes.length; }
    async GetFileStream() {
      let offset = 0;
      return { async ReadBuffer(buffer) {
        buffer.set(bytes.subarray(offset, offset += buffer.length));
        if (editWhileReading) modified = true;
      } };
    }
    async Dispose() { this.IsDisposed = true; }
    IsStreamReleased() { return this.IsDisposed; }
  }
  const pack = new PackageTreeNode();
  const moduleA = { Controller: { Node: { data: { node: { ParentNode: pack } } } } };
  const moduleB = { Controller: { Node: { data: { node: { ParentNode: pack } } } } };
  const files = { Controller: { FController: new FileStorageForm() } };
  let active = moduleB;
  const tab = { getAttribute: () => tabTid, classList: { contains: () => active === moduleB } };
  const tabA = { getAttribute: () => 'module-a-tab', classList: { contains: () => active === moduleA } };
  const nativeSession = { IsPackageModified: async () => modified };
  const connection = { Connected: true, UserName: 'analyst', Session: nativeSession };
  const form = { Items: { Workspace: { getActiveTab: () => active } }, FMapTree: {
    FServerConnection: connection, PackageNodes: { Count: 1, Items: () => pack },
  }};
  const owner = { packageNode: pack, request: JSON.stringify({session:'chat'}), tab };
  const departed = { ...owner, phase: 'superseded', workflowId: 'module-a',
    tab: tabA, openConnection: connection, openServerSession: nativeSession };
  const receipts = new Map([
    ['older', departed],
    ['current', { ...owner, phase: 'verified', workflowId: 'module-b', stepSession: { connection, nativeSession } }],
  ]);
  const globals = { Uint8Array: BrowserBytes, document, location: {origin}, __loginomDockPreparationV1: { document, id: 'doc', receipts },
    bg: { app: { Version:'7.4.2', PackageTreeNode, Application:{FInstance:{FMainForm:form}} },
      TBGFileOpenMode: {fomRead:0}, filestorage: {FileDownloader} },
  };
  const evaluate = (fn, ...args) => runInNewContext(`(${fn})(...args)`, {...globals, args, setTimeout, clearTimeout});
  const handle = value => ({ value, evaluate: (fn, other) => evaluate(fn, value, other?.value), async dispose() {} });
  const page = {
    evaluateHandle: (fn, input) => handle(evaluate(fn, input)),
    locator: selector => ({
      count: async () => Number(selector.includes('data-tid')),
      evaluate: (fn, input) => evaluate(fn, selector.includes('module-a-tab') ? tabA : tab,
        input.owner ? {owner: input.owner.value, files: input.files?.value} : input.value),
      click: async () => { active = selector.includes('btnFilestorage') ? files
        : selector.includes('module-a-tab') ? moduleA : moduleB; },
    }),
    waitForFunction: (fn, owner) => handle(evaluate(fn, owner.value)),
    evaluate: (fn, {owner, files, target}) => evaluate(fn, {owner:owner.value, files:files.value,target}),
  };
  const read = runInNewContext(makeSavedPackageSnapshotCode({ origin, build:'7.4.2', documentId:'doc',
    sessionId:'chat', account:'analyst', path, target:{preparationId:'current', workflowId:'module-a'} }));
  modified = true;
  assert.equal((await read(page)).saveRequired, true);
  assert.equal(downloads, 0);
  assert.equal(active, moduleB);

  modified = false;
  const result = await read(page);
  assert.equal(result.base64, bytes.toString('base64'));
  assert.equal(active, moduleB);
  editWhileReading = true;
  const changed = await read(page);
  assert.equal(changed.saveRequired, true);
  assert.equal(changed.base64, undefined);
  assert.throws(() => parseSavedPackageBytes({ content: [{ type: 'text', text: JSON.stringify(changed) }] }), {
    code: 'PACKAGE_SCHEMA_SAVE_REQUIRED',
  });
  assert.equal(active, moduleB);

  editWhileReading = false;
  modified = false;
  active = moduleA;
  assert.equal((await read(page)).base64, bytes.toString('base64'));
  assert.equal(active, moduleA);
  active = moduleB;

  departed.openServerSession = {};
  await assert.rejects(read(page), /Saved package owner changed/);
  departed.openServerSession = nativeSession;

  departed.packageNode = new PackageTreeNode();
  await assert.rejects(read(page), /Saved package owner changed/);
  assert.equal(downloads, 3);
});
