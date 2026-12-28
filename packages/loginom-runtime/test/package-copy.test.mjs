import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createHash, randomUUID } from 'node:crypto';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { createPackageCopy, PackageCopyError } from '../client/lib/package-copy.mjs';
import { child, items, withSavedPackage } from '../client/lib/saved-package-reader.mjs';
import { replacementFingerprint } from '../src/package-copy-source.mjs';
import { packageCopyStorage } from '../src/package-copy-storage.mjs';
import { readPackageCopyStatus } from '../src/package-copy-source.mjs';

const original = '/user/Продажи.lgp';
const backupPath = '/user/Продажи — до правки.lgp';
const firstVersion = '/user/Продажи — v2.lgp';
const edited = 'edited binary package';
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50);
const fixtureBytes = value => typeof value === 'string' ? Buffer.concat([Buffer.from(value), end]) : value;
const fixturePayload = value => {
  if (!Buffer.isBuffer(value)) return value;
  const marker = value.indexOf(end.subarray(0, 4));
  return marker >= 0 ? value.subarray(0, marker).toString() : value;
};

class FixtureFiles extends Map {
  get(path) { return fixturePayload(super.get(path)); }
  raw(path) { return super.get(path); }
  bytes(path) { return fixtureBytes(super.get(path)); }
}

async function fixture(t, {originalBytes = 'original package', copyBytes = edited, start = true} = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'package-copy-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const files = new FixtureFiles([[original, originalBytes]]);
  const folders = new Set(['/user']);
  const events = [];
  const native = {
    DirectoryExists: path => folders.has(path),
    CreateDirectory: path => Boolean(folders.add(path)),
    FileInfoList: {
      GetFileInfoItemsEx: path => [...files.keys()].filter(file => file.startsWith(path))
        .map(file => file.slice(path.length)).filter(name => !name.includes('/') && name.endsWith('.lgp'))
        .map(FileName => ({FileName})),
    },
    FileExists: path => files.has(path),
    GetFileInfo: path => files.has(path) ? {Size:files.bytes(path).length, Attributes:0, Time:new Date('2026-11-27T15:00:00Z')} : null,
    OpenFile(path) {
      const stored = files.bytes(path);
      let cursor = 0;
      return {ReadBuffer(buffer) {
        buffer.set(stored.subarray(cursor, cursor + buffer.length));
        cursor += buffer.length;
      }};
    },
    CreateFile(path) {
      files.set(path, Buffer.alloc(0));
      return {WriteBuffer(buffer) { files.set(path, Buffer.concat([files.raw(path), buffer])); }};
    },
    CopyFile(source, target, overwrite, recursive) {
      assert.equal(overwrite, false);
      assert.equal(recursive, false);
      if (files.has(target)) return false;
      files.set(target, files.raw(source));
      return true;
    },
    MoveFile(part, target, overwrite) {
      assert.equal(overwrite, false);
      if (files.has(target)) throw Error('System error, (OS Code 17): File exists');
      files.set(target, files.raw(part));
      return files.delete(part);
    },
    DeleteFile: path => files.delete(path),
  };
  const form = {FReconnecting:false, FMapTree:{
    FServerConnection:{Connected:true, UserName:'user', Session:{get_FileStorage:() => native}},
    PackageNodes:{Count:0},
  }};
  const browser = {
    origin:'http://localhost', pathname:'/',
  };
  function evaluate(callback, argument, extra) {
    const body = extra === undefined ? '(callback)(argument)' : '(callback)(argument, extra)';
    return runInNewContext(body.replace('(callback)', '(' + callback.toString() + ')'), {
      argument, extra, location:browser, btoa, atob, Date,
      ReleaseObject: value => value.release?.(),
      bg:{
        app:{Version:'7.4.2', Application:{FInstance:{FMainForm:form}}},
        TBGFileInfoAttributes:{fiaNormalFilesOnly:1,fiaReadOnly:1,fiaHidden:2},
        TBGFileOpenMode:{fomRead:0},
        TBGShareFileMode:{sfmShareDenyWrite:1},
        selectAllAsync: items => cb => cb(items),
        forEach: (items, cb) => items.forEach(cb),
      },
    });
  }
  const storage = packageCopyStorage({
    evaluate,
    async evaluateHandle(callback, argument) {
      const value = await evaluate(callback, argument);
      return {evaluate:(fn, extra) => evaluate(fn, value, extra), dispose:async () => {}};
    },
  }, {url:'http://localhost/', account:'user'});
  if (typeof originalBytes === 'string') storage.checkReplacementIdentity = async () => {};
  const save = {
    checkpoint: async () => {},
    prepareSave: async (source, sourceHash, path, previous) => {
      assert.equal(await storage.digest(source), sourceHash);
      assert.equal(await storage.digest(path), previous);
      return async () => {
        assert.ok(files.has(backupPath));
        files.set(path.slice(0,-4) + '.~lgp', files.get(path));
        files.set(path, files.get(source));
        return storage.digest(path);
      };
    },
  };
  const originalWorkspace = storage.workspace;
  const journal = join(directory, 'receipts.json');
  let openCopy;
  let modified = false;
  const runtime = () => createPackageCopy({
    file:journal, root:'/user', storage,
    record: async event => events.push(event),
    checkpoint: (...args) => save.checkpoint(...args),
    prepareSave: (...args) => save.prepareSave(...args),
  });
  const server = runtime();
  if (!start) return {files, events, runtime, server, storage, journal};
  const {path:copy, revision} = await server.execute('begin', {originalPath:original});
  assert.equal(copy, '/user/Продажи — правка агента.lgp');
  assert.equal(files.get(copy), files.get(original));
  files.set(copy, copyBytes);
  return {files, native, events, runtime, server, copy, revision, storage, save, journal,
    status: revision => readPackageCopyStatus(journal, {copyPath:copy, revision}), review(dirty = false) {
    openCopy = copy;
    modified = dirty;
    storage.workspace = path => path === openCopy ? Promise.resolve({modified}) : originalWorkspace(path);
    return server.execute('review', {path:copy});
  }};
}

const stageDFixtures = new URL('../../../docs/testing/loginom-ai-agent/stage-d/fixtures/', import.meta.url);

async function changePackageMember(bytes, member, change) {
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(bytes)), {useWebWorkers:false});
  const writer = new ZipWriter(new Uint8ArrayWriter(), {useWebWorkers:false});
  for (const entry of await reader.getEntries()) {
    if (entry.directory) continue;
    let data = await entry.getData(new Uint8ArrayWriter());
    if (entry.filename === member) data = change(data);
    await writer.add(entry.filename, new Uint8ArrayReader(data));
  }
  await reader.close();
  return Buffer.from(await writer.close());
}

function changePackageInfo(bytes, from, to) {
  return changePackageMember(bytes, 'PackageInfo.xml', data => {
    const xml = new TextDecoder().decode(data);
    assert.ok(xml.includes(from));
    return new TextEncoder().encode(xml.replace(from, to));
  });
}

async function packageIdentities(bytes) {
  return withSavedPackage(bytes, 1024 * 1024, async ({xml, units}) => ({
    guid:(await xml('PackageInfo.xml')).getAttribute('Guid'),
    modules:await Promise.all((await units()).map(async unit => {
      const model = await xml(unit + '/Unit.xml');
      return {id:(await xml(unit + '/Info.xml')).getAttribute('Guid'), nodes:items(child(child(model, 'WorkFlow'), 'Nodes'))
        .map(node => node.getAttribute('Guid'))};
    })),
  }));
}

for (const action of ['replace-original', 'restore-previous']) {
  test(`Stage D ${action} keeps the original package, module and node GUIDs and verifies exact bytes`, async t => {
    const originalBytes = await readFile(new URL('Продажи.lgp', stageDFixtures));
    const copyBytes = await changePackageInfo(originalBytes, 'Name="Продажи"', 'Name="Продажи_правка"');
    const {files, save, server, review, status} = await fixture(t, {originalBytes, copyBytes});
    const originalIDs = await packageIdentities(originalBytes);
    const dependent = await readFile(new URL('Города — неделя.lgp', stageDFixtures));
    const reference = await withSavedPackage(dependent, 1024 * 1024, async ({xml}) =>
      child(items(await xml('References.xml'))[0], 'Name').getAttribute('Guid'));
    assert.equal(reference, originalIDs.guid);
    assert.ok(originalIDs.modules.every(module => module.id && module.nodes.every(Boolean)));
    const {revision} = await review();
    const version = await server.execute('save-version', {revision});
    const replacement = {confirmed:true, sourcePath:version.path, fingerprint:version.fingerprint, recordID:version.recordID};
    const saveAs = save.prepareSave;
    save.prepareSave = async (...args) => {
      const nativeWrite = await saveAs(...args);
      return async () => {
        const [source] = args;
        await nativeWrite();
        if (action === 'replace-original' || source === backupPath) {
          files.set(original, await changePackageInfo(files.raw(source), originalIDs.guid, randomUUID()));
          if (action === 'restore-previous') throw Error('Native Save As lost its active tab after writing');
          return createHash('sha256').update(files.raw(original)).digest('hex');
        }
        files.set(original, files.raw(source));
        return createHash('sha256').update(files.raw(original)).digest('hex');
      };
    };
    const replaced = await server.execute('replace-original', replacement);
    assert.equal(await status(revision).then(result => result.kind), 'replaced');
    assert.deepEqual(await packageIdentities(files.raw(original)), originalIDs);
    assert.equal(await packageIdentities(files.raw(original)).then(result => result.guid), reference);
    assert.deepEqual(files.raw(original), files.raw(version.path));
    assert.deepEqual(files.raw(backupPath), originalBytes);
    if (action === 'restore-previous') {
      assert.deepEqual(await server.execute('restore-previous', {backupPath, recordID:replaced.recordID}), {path:original});
      assert.deepEqual(await status(revision), {kind:'restored', path:original});
      assert.deepEqual(await packageIdentities(files.raw(original)), originalIDs);
      assert.deepEqual(files.raw(original), files.raw(backupPath));
    }
  });
}

test('package, module and node GUIDs stay the same before replacement, after replacement and after restore', async t => {
  const originalBytes = await readFile(new URL('Продажи.lgp', stageDFixtures));
  const copyBytes = await changePackageInfo(originalBytes, 'Name="Продажи"', 'Name="Продажи_правка"');
  const {files, server, review} = await fixture(t, {originalBytes, copyBytes});
  const before = await packageIdentities(files.raw(original));
  const {revision} = await review();
  const version = await server.execute('save-version', {revision});
  const replaced = await server.execute('replace-original', {
    confirmed:true, sourcePath:version.path, fingerprint:version.fingerprint, recordID:version.recordID,
  });
  assert.deepEqual(await packageIdentities(files.raw(original)), before);
  await server.execute('restore-previous', {backupPath:replaced.backupPath, recordID:replaced.recordID});
  assert.deepEqual(await packageIdentities(files.raw(original)), before);
});

for (const binaryOnly of [false, true]) test(`rejects a saved version with a different ${binaryOnly ? 'binary' : 'XML'} GUID before writing`, async t => {
  const originalBytes = await readFile(new URL('Продажи.lgp', stageDFixtures));
  const {guid} = await packageIdentities(originalBytes);
  const copyBytes = binaryOnly
    ? await changePackageMember(originalBytes, 'PackageInfo.bin', data => {
      const expected = Buffer.from('09750dc7f4a2404a9be3f8904d99a881', 'hex');
      const offset = Buffer.from(data).indexOf(expected);
      assert.equal(offset, 29);
      data.set(Buffer.from('403792042a93544f8c85554dbb773a5c', 'hex'), offset);
      return data;
    })
    : await changePackageInfo(originalBytes, guid, randomUUID());
  if (binaryOnly) assert.equal((await packageIdentities(copyBytes)).guid, guid);
  const {files, server, review, status} = await fixture(t, {originalBytes, copyBytes});
  const {revision} = await review();
  const version = await server.execute('save-version', {revision});
  await assert.rejects(server.execute('replace-original', {
    confirmed:true, sourcePath:version.path, fingerprint:version.fingerprint, recordID:version.recordID,
  }), {code:'package_identity_mismatch'});
  assert.deepEqual(files.raw(original), originalBytes);
  assert.equal(files.has(backupPath), false);
  assert.deepEqual(await status(revision), {kind:'saved', ...version});
});

for (const nextAction of ['retry', 'open', 'backup', 'lost recovery reply', 'host recovery']) test(`recovers the original after a lost capture reply on ${nextAction}`, async t => {
  const {copy, files, native, review, runtime, server, status} = await fixture(t);
  const {revision} = await review();
  const selection = {confirmed:true, sourcePath:copy, fingerprint:revision};
  const {MoveFile} = native;
  let displaced;
  native.MoveFile = (from, target, overwrite) => {
    if (from !== original) return MoveFile(from, target, overwrite);
    if (nextAction !== 'backup') files.set(original, 'fresh competing revision');
    MoveFile(from, target, overwrite);
    displaced = target;
    throw Error('capture reply lost');
  };
  await assert.rejects(server.execute('replace-original', selection), {code:'state_check_required'});
  assert.equal(files.has(original), false);
  assert.equal(files.get(backupPath), 'original package');
  if (nextAction === 'backup') files.delete(displaced);
  else assert.equal(files.get(displaced), 'fresh competing revision');
  native.MoveFile = MoveFile;

  if (nextAction === 'host recovery') {
    const action = 'replace-original';
    const retryKey = createHash('sha256').update(JSON.stringify(['packageCopy', {action,...selection}])).digest('hex');
    const check = {id:randomUUID(), action, retryKey};
    assert.equal(await runtime().rollback({...check, retryKey:'f'.repeat(64)}), 'not_applicable');
    assert.equal(files.has(original), false);
    assert.equal(await runtime().rollback(check), 'rolled_back');
    assert.equal(await runtime().rollback(check), 'rolled_back');
  }

  if (nextAction === 'lost recovery reply') {
    native.MoveFile = (from, target, overwrite) => {
      const moved = MoveFile(from, target, overwrite);
      if (from === displaced && target === original) throw Error('recovery reply lost');
      return moved;
    };
    await assert.rejects(runtime().execute('replace-original', selection), {code:'state_check_required'});
    assert.equal(files.get(original), 'fresh competing revision');
    native.MoveFile = MoveFile;
  }
  const reopened = runtime();
  if (nextAction === 'retry' || nextAction === 'lost recovery reply') {
    await assert.rejects(reopened.execute('replace-original', selection), {code:'original_recovered'});
    await assert.rejects(runtime().execute('replace-original', selection), {code:'original_recovered'});
  } else assert.deepEqual(await reopened.execute('open', {path:original}), {path:original});
  assert.equal(files.get(original), nextAction === 'backup' ? 'original package' : 'fresh competing revision');
  assert.equal(files.get(backupPath), 'original package');
  assert.deepEqual(await status(revision), nextAction === 'backup' ? {kind:'draft', recovered:{path:original}} : {kind:'recovered', path:original});
  assert.equal([...files.keys()].some(path => path.endsWith('.part')), false);
});

test('a restore with a missing capture uses the verified backup and keeps its receipt', async t => {
  const {copy, files, native, review, runtime, server, status} = await fixture(t);
  const {revision} = await review();
  const {recordID} = await server.execute('replace-original', {confirmed:true, sourcePath:copy, fingerprint:revision});
  const {MoveFile} = native;
  native.MoveFile = (from, target, overwrite) => {
    const moved = MoveFile(from, target, overwrite);
    if (from === original) {
      files.delete(target);
      throw Error('capture reply lost');
    }
    return moved;
  };
  await assert.rejects(server.execute('restore-previous', {backupPath, recordID}), {code:'state_check_required'});
  native.MoveFile = MoveFile;
  const action = 'restore-previous';
  const input = {backupPath, recordID};
  const retryKey = createHash('sha256').update(JSON.stringify(['packageCopy', {action,...input}])).digest('hex');
  assert.equal(await runtime().rollback({id:randomUUID(), action, retryKey}), 'applied');
  assert.deepEqual(await runtime().execute(action, input), {path:original});
  assert.equal(files.get(original), 'original package');
  assert.deepEqual(await status(revision), {kind:'restored', path:original});
});

test('a late competing save is checked after the capture lock guard and before MoveFile', async t => {
  const {copy, files, native, review, server, status} = await fixture(t);
  const {revision} = await review();
  const {FileExists, MoveFile} = native;
  let competed = false;
  native.FileExists = path => {
    if (!competed && path === '/user/.Продажи.lgp.lck' && files.has(backupPath)) {
      competed = true;
      files.set(original, 'fresh competing revision');
    }
    return FileExists(path);
  };
  let captures = 0;
  native.MoveFile = (from, ...args) => {
    if (from === original) captures++;
    return MoveFile(from, ...args);
  };
  await assert.rejects(server.execute('replace-original', {confirmed:true, sourcePath:copy, fingerprint:revision}), {code:'copy_changed'});
  assert.equal(competed, true);
  assert.equal(captures, 0);
  assert.equal(files.get(original), 'fresh competing revision');
  assert.equal((await status(revision)).kind, 'draft');
});

for (const competingSave of [false, true]) {
  test(`replacement preserves the old bytes when capture ${competingSave ? 'races a competing save' : 'loses its reply'}`, async t => {
    const {copy, files, native, review, runtime, server, status} = await fixture(t);
    const {revision} = await review();
    const selection = {confirmed:true, sourcePath:copy, fingerprint:revision};
    const {MoveFile} = native;
    native.MoveFile = (from, to, overwrite) => {
      if (from !== original) return MoveFile(from, to, overwrite);
      if (competingSave) files.set(original, 'external save');
      const moved = MoveFile(from, to, overwrite);
      if (!competingSave) throw Error('capture reply lost');
      return moved;
    };
    await assert.rejects(server.execute('replace-original', selection), {code:competingSave ? 'copy_changed' : 'state_check_required'});
    native.MoveFile = MoveFile;
    assert.equal(files.get(backupPath), 'original package');
    if (competingSave) {
      assert.equal(files.get(original), 'external save');
      await assert.rejects(runtime().execute('replace-original', selection), {code:'copy_changed'});
      assert.equal(files.get(original), 'external save');
    } else {
      assert.equal(files.has(original), false);
      const receipt = await runtime().execute('replace-original', selection);
      assert.equal(files.get(original), edited);
      assert.deepEqual(await status(revision), {kind:'replaced', ...receipt});
    }
    assert.equal([...files.keys()].some(path => path.endsWith('.part')), false);
  });
}

test('a checked source must still match before creating or reusing its draft', async t => {
  const {files, events, runtime, server, storage} = await fixture(t, {start:false});
  const checkedSHA256 = await storage.digest(original);
  const input = {originalPath:original, checkedSHA256};
  const changed = {code:'checked_source_changed', data:{packagePath:original}};
  const originalBytes = files.raw(original);
  files.set(original, 'replacement package');
  await assert.rejects(server.execute('begin', input), changed);
  assert.deepEqual([...files.keys()], [original]);
  assert.deepEqual(events, []);

  files.set(original, originalBytes);
  const created = await server.execute('begin', input);
  assert.equal(files.get(created.path), files.get(original));
  assert.deepEqual(await runtime().execute('begin', input), created);

  files.set(original, 'replacement package');
  await assert.rejects(runtime().execute('begin', input), changed);
  await assert.rejects(runtime().reusePrepared(created, undefined, checkedSHA256), changed);
  const replacementHash = await storage.digest(original);
  await assert.rejects(runtime().execute('begin', {...input, checkedSHA256:replacementHash}), changed);
  assert.equal(files.get(created.path), originalBytes);
  assert.equal(files.get(original), 'replacement package');
});

test('ownership reads a stable file version under deny-write sharing', async t => {
  const {storage,native,files}=await fixture(t);
  const open=native.OpenFile;
  native.OpenFile=(path,mode,share)=>{
    assert.equal(mode,0);
    assert.equal(share,1);
    return open(path);
  };
  assert.deepEqual(await storage.verifiedVersion(original),{
    size:files.bytes(original).length,mtime:'2026-11-27T15:00:00.000Z',
    hash:createHash('sha256').update(files.bytes(original)).digest('hex'),
  });
  native.OpenFile=(path)=>{
    const stream=open(path);
    files.set(path,'different file size');
    return stream;
  };
  await assert.rejects(storage.verifiedVersion(original),{code:'state_check_required'});
});

test('ownership refuses unrecognized native file attributes and changes while reading', async t => {
  const {storage,native,files}=await fixture(t);
  const info=native.GetFileInfo;
  native.GetFileInfo=path=>({...info(path),Attributes:64});
  await assert.rejects(storage.verifiedVersion(original),{code:'state_check_required'});
  native.GetFileInfo=info;
  const open=native.OpenFile;
  native.OpenFile=path=>{
    const stream=open(path);
    return {ReadBuffer(buffer){
      stream.ReadBuffer(buffer);
      files.set(path,'size changed while streaming');
    }};
  };
  await assert.rejects(storage.verifiedVersion(original),/File version changed while reading/);
});

test('comparing the same saved files keeps the previous card usable', async t => {
  const {copy, review, server, status} = await fixture(t);
  const previous = await review();
  const repeated = await server.execute('review', {path:copy, deadlineAt:Date.now()+10_000});
  assert.equal(repeated.revision, previous.revision);
  assert.deepEqual(await status(previous.revision), {kind:'draft'});
  const saved = await server.execute('save-version', {revision:previous.revision});
  assert.deepEqual(await status(previous.revision), {kind:'saved', ...saved});
});

test('after undo, comparing unchanged files leaves the same card able to publish again', async t => {
  const {copy, review, server, status} = await fixture(t);
  const previous = await review();
  const first = await server.execute('save-version', {revision:previous.revision});
  await server.execute('undo-save', {path:first.path, recordID:first.recordID});

  assert.deepEqual(await server.execute('review', {path:copy, deadlineAt:Date.now()+10_000}), {cardKept:true});
  assert.deepEqual(await status(previous.revision), {kind:'draft'});
  const published = await server.execute('save-version', {revision:previous.revision});
  assert.equal(published.path, first.path);
  assert.notEqual(published.recordID, first.recordID);
  await assert.rejects(server.execute('undo-save', {path:first.path, recordID:first.recordID}), {code:'copy_changed'});
  assert.deepEqual(await status(previous.revision), {kind:'saved', ...published});
});

for (const [cause, skipped, arrange] of [
  ['the original changed', 'original_changed', ({files}) => { files.set(original, 'concurrent original'); }],
  ['an old record kept no snapshot of the original', 'original_changed', ({edit}) => edit(state => { delete state.copy.baseline; })],
  ['the original is gone', 'original_missing', ({files}) => { files.delete(original); }],
  ['the copy is gone', 'copy_missing', ({files, copy}) => { files.delete(copy); }],
  ['both files are equal', 'unchanged', ({files, copy}) => { files.set(copy, files.get(original)); }],
  ['both files are equal, but the open copy has unsaved changes', 'copy_unsaved', ({files, copy}) => { files.set(copy, files.get(original)); }],
  ['a write is not settled', 'busy', ({edit}) => edit(state => { state.pending = {action:'save-version', paths:[]}; })],
  ['the save into the next copy is not settled', 'busy', async ({server, copy}) => server.nextCopy(await server.nextCopy(copy))],
  ['the copy was discarded', 'closed', async ({server, revision}) => { await server.execute('discard', {revision}); }],
  ['the copy replaced the original', 'closed', async ({server, copy}) => {
    await server.execute('replace-original', {confirmed:true, sourcePath:copy});
  }],
]) test('a comparison that is not made names its reason: ' + cause, async t => {
  const state = await fixture(t);
  const {server, copy, storage, journal} = state;
  const path = await arrange({...state, async edit(change) {
    const saved = JSON.parse(await readFile(journal, 'utf8'));
    change(saved);
    await writeFile(journal, JSON.stringify(saved));
  }}) ?? copy;
  storage.workspace = async () => ({modified:skipped === 'copy_unsaved'});
  assert.deepEqual(await server.execute('review', {path, deadlineAt:Date.now()+10_000}), {skipped});
});

test('a comparison without time or without the open copy names no reason for the files', async t => {
  const {server, copy, storage} = await fixture(t);
  await assert.rejects(server.execute('review', {path:copy, deadlineAt:Date.now()}), {code:'deadline'});
  storage.workspace = async () => null;
  await assert.rejects(server.execute('review', {path:copy, deadlineAt:Date.now()+10_000}), {code:'state_check_required'});
});

test('the confirmed revision refuses another client’s save or dirty edit without writing the original', async t => {
  const {files, copy, server, runtime, events, review} = await fixture(t);
  const report = await review();
  assert.equal(fixturePayload(Buffer.from(report.copy, 'base64')), edited);
  assert.equal(fixturePayload(Buffer.from(report.original, 'base64')), 'original package');
  assert.equal(report.copyPath, copy);
  assert.match(report.revision, /^[a-f0-9]{64}$/);
  const confirmed = {confirmed:true, sourcePath:copy, fingerprint:report.revision};

  files.set(copy, 'new revision from the other client');
  await assert.rejects(runtime().execute('replace-original', confirmed), {code:'copy_changed'});
  await assert.rejects(runtime().execute('save-version', {revision:report.revision}), {code:'copy_changed'});
  await assert.rejects(runtime().execute('discard', {revision:report.revision}), {code:'copy_changed'});
  files.set(copy, edited);
  assert.deepEqual(await review(true), {skipped:'copy_unsaved'});
  await assert.rejects(runtime().execute('replace-original', confirmed), {code:'copy_changed'});
  await review();
  files.set(original, 'concurrent original');
  assert.deepEqual(await review(), {skipped:'original_changed'});
  await assert.rejects(runtime().execute('replace-original', confirmed), {code:'copy_changed'});
  assert.equal(files.get(original), 'concurrent original');
  assert.equal(files.has(backupPath), false);
  assert.equal(events.some(event => event.action === 'replace-original'), false);
});

test('the card rehydrates actual save, replacement, and restore outcomes from the journal', async t => {
  const {server, review, status, files, copy, storage} = await fixture(t);
  const {revision} = await review();
  storage.workspace = async () => null;
  assert.deepEqual(await status(revision), {kind:'draft'});
  const version = await server.execute('save-version', {revision});
  assert.deepEqual(await status(revision), {kind:'saved', ...version});
  assert.deepEqual(await server.execute('open', {path:version.path}), {path:version.path});
  const selection = {confirmed:true,sourcePath:version.path,fingerprint:version.fingerprint,recordID:version.recordID};
  const published = files.raw(version.path);
  files.set(version.path, 'edited published version');
  await assert.rejects(server.execute('replace-original', selection), {code:'copy_changed'});
  assert.equal(files.get(original), 'original package');
  assert.equal(files.has(backupPath), false);
  files.set(version.path, published);
  files.set(copy, 'edited between Save and confirmation');
  await assert.rejects(server.execute('replace-original', {confirmed:true,sourcePath:copy,fingerprint:revision}), {code:'copy_changed'});
  const replaced = await server.execute('replace-original', {
    confirmed:true, sourcePath:version.path, fingerprint:version.fingerprint, recordID:version.recordID,
  });
  assert.deepEqual(await status(revision), {kind:'replaced', ...replaced});
  assert.equal(files.get(original), edited);
  await server.execute('restore-previous', {backupPath:replaced.backupPath, recordID:replaced.recordID});
  assert.deepEqual(await status(revision), {kind:'restored',path:original});
  assert.equal(files.get(original), 'original package');
});

test('a manual Save requires the new fingerprint while publication stays attached to the original card', async t => {
  const {server, review, status, files, copy, storage, journal} = await fixture(t);
  const {revision} = await review();
  storage.workspace = async () => null;
  files.set(copy, 'manual Save');
  const {copy: {reviewID}} = JSON.parse(await readFile(journal, 'utf8'));
  const fingerprint = replacementFingerprint({
    originalPath:original, copyPath:copy, originalHash:await storage.digest(original),
    copyHash:await storage.digest(copy), reviewID,
  });
  await assert.rejects(server.execute('save-version', {revision}), {code:'copy_changed'});
  files.set(copy, 'a later manual Save');
  await assert.rejects(server.execute('save-version', {revision, fingerprint}), {code:'copy_changed'});
  files.set(copy, 'manual Save');
  const saved = await server.execute('save-version', {revision, fingerprint});
  assert.equal(files.get(saved.path), 'manual Save');
  assert.deepEqual(await status(revision), {kind:'saved', ...saved});
});

test('viewing can resolve the reviewed version and draft but is limited to this conversation', async t => {
  const {server, review, copy, files} = await fixture(t);
  const {revision} = await review();
  assert.equal((await server.execute('save-version', {revision})).path, firstVersion);
  assert.equal(files.get(firstVersion), edited);
  for (const path of [firstVersion, copy]) assert.deepEqual(await server.execute('open', {path}), {path});
  await assert.rejects(server.execute('open', {path:'/foreign/Plan.lgp'}), {code:'copy_missing'});
});

for (const bytes of ['new edit in the second tab', edited]) {
  test(`a stale tab cannot undo or replace a new publication at the same path (${bytes})`, async t => {
    const {files, copy, review, runtime, server, status} = await fixture(t);
    const first = await review();
    await server.execute('save-version', {revision:first.revision});
    const tabA = await status(first.revision);
    const tabB = await status(first.revision);
    await server.execute('undo-save', {path:tabB.path, recordID:tabB.recordID});

    files.set(copy, bytes);
    const revision = (await review())?.revision ?? first.revision;
    assert.equal(revision === first.revision, bytes === edited);
    const version = await server.execute('save-version', {revision});
    assert.equal(version.path, tabA.path);

    const reopened = runtime();
    const staleUndo = {path:tabA.path, recordID:tabA.recordID};
    for (let attempt = 0; attempt < 2; attempt++)
      await assert.rejects(reopened.execute('undo-save', staleUndo), {code:'copy_changed'});
    await assert.rejects(reopened.execute('replace-original', {
      confirmed:true, sourcePath:tabA.path, fingerprint:tabA.fingerprint, recordID:tabA.recordID,
    }), {code:'copy_changed'});
    assert.equal(files.get(version.path), bytes);
    assert.equal(files.get(original), 'original package');
    assert.equal(files.has(backupPath), false);
    assert.deepEqual(await status(revision), {kind:'saved', ...version});
    await reopened.execute('undo-save', {path:version.path, recordID:version.recordID});
    assert.equal(files.has(version.path), false);
  });
}

test('save-version chooses v3, deduplicates calls and can undo only the owned version', async t => {
  const {files, server, runtime, copy} = await fixture(t);
  files.set('/user/Продажи — v1.lgp', 'v1');
  files.set(firstVersion, 'previous v2');
  const [result, repeated] = await Promise.all([server.execute('save-version'), server.execute('save-version')]);
  assert.equal(result.path, '/user/Продажи — v3.lgp');
  assert.equal(result.name, 'Продажи — v3.lgp');
  assert.match(result.recordID, /^[a-f0-9]{64}$/);
  assert.deepEqual(repeated, result);
  assert.deepEqual(await runtime().execute('save-version'), result);
  assert.equal(files.get(result.path), edited);
  assert.equal(files.get(firstVersion), 'previous v2');
  assert.equal(files.get(original), 'original package');
  assert.equal(files.size, 5);
  await assert.rejects(server.execute('undo-save', {path:firstVersion, recordID:result.recordID}), {code:'copy_missing'});
  assert.deepEqual(await server.execute('undo-save', result), {});
  assert.deepEqual(await runtime().execute('undo-save', result), {});
  assert.equal(files.has(result.path), false);
  assert.equal(files.get(copy), edited);
});

test('a saved card from a journal without IDs still addresses its own legacy version', async t => {
  const {files, journal, review, runtime, server, status} = await fixture(t);
  const {revision} = await review();
  const saved = await server.execute('save-version', {revision});
  const previous = JSON.parse(await readFile(journal, 'utf8'));
  delete previous.versions[saved.path].recordID;
  await writeFile(journal, JSON.stringify(previous));

  const version = await status(revision);
  assert.match(version.recordID, /^[a-f0-9]{64}$/);
  assert.deepEqual(await runtime().execute('check-save', {revision, copyPath:previous.copy.path}), version);
  await assert.rejects(runtime().execute('undo-save', {path:saved.path}), {code:'copy_changed'});
  assert.equal(files.get(saved.path), edited);
  await runtime().execute('undo-save', {path:version.path, recordID:version.recordID});
  assert.equal(files.has(saved.path), false);
});

test('a legacy unmarked version is preserved when its bytes cannot prove publication ownership', async t => {
  const {files, journal, review, runtime, server, status, storage, copy} = await fixture(t);
  const {revision} = await review();
  const saved = await server.execute('save-version', {revision});
  const previous = JSON.parse(await readFile(journal, 'utf8'));
  previous.versions[saved.path].hash = await storage.digest(copy);
  delete previous.versions[saved.path].sourceHash;
  await writeFile(journal, JSON.stringify(previous));
  files.set(saved.path, files.raw(copy));

  assert.deepEqual(await status(revision), {kind:'unavailable'});
  await assert.rejects(runtime().execute('undo-save', {path:saved.path, recordID:saved.recordID}), {code:'copy_changed'});
  assert.equal(files.get(saved.path), edited);
});

test('save-version skips a Cyrillic case variant on case-insensitive storage', async t => {
  const {files, native, server} = await fixture(t);
  const existing = '/user/ПРОДАЖИ — v2.lgp';
  files.set(existing, 'another owner’s version');
  const lookup = path => [...files.keys()].find(file => file.toLowerCase() === path.toLowerCase());
  native.FileExists = path => Boolean(lookup(path));
  native.GetFileInfo = path => lookup(path) ? {Size:files.bytes(lookup(path)).length} : null;
  const open = native.OpenFile;
  native.OpenFile = path => open(lookup(path));
  const move = native.MoveFile;
  native.MoveFile = (part, target, overwrite) => move(part, lookup(target) ?? target, overwrite);
  const path = '/user/Продажи — v3.lgp';
  const saved = await server.execute('save-version');
  assert.equal(saved.path, path);
  assert.equal(saved.name, 'Продажи — v3.lgp');
  assert.equal(files.get(existing), 'another owner’s version');
  assert.equal(files.get(path), edited);
  assert.equal(files.has(firstVersion), false);
});

test('replace requires confirmation and a separate backup, then restores its exact revision', async t => {
  const {copy, files, runtime, server} = await fixture(t);
  await assert.rejects(server.execute('replace-original', {confirmed:false}), {code:'access_denied'});
  assert.equal(files.has(backupPath), false);
  const changed = [];
  const reportChange = path => changed.push(path);
  const selection = {confirmed:true, sourcePath:copy};
  const result = await server.execute('replace-original', selection, undefined, undefined, reportChange);
  assert.equal(result.path, original);
  assert.equal(result.backupPath, backupPath);
  assert.deepEqual(await runtime().execute('replace-original', selection, undefined, undefined, reportChange), result);
  assert.deepEqual(changed, [original]);
  assert.equal(files.get(original), edited);
  assert.equal(files.get(backupPath), 'original package');
  await assert.rejects(server.execute('restore-previous', {backupPath:original}), {code:'copy_missing'});
  const restore = {backupPath, recordID:result.recordID};
  assert.deepEqual(await runtime().execute('restore-previous', restore, undefined, undefined, reportChange), {path:original});
  assert.deepEqual(await runtime().execute('restore-previous', restore, undefined, undefined, reportChange), {path:original});
  assert.equal(files.get(original), 'original package');
  assert.deepEqual(changed, [original, original]);
});

test('discard removes only the copy and repeated discard stays settled', async t => {
  const {files, copy, server, runtime, revision} = await fixture(t);
  const sidecar = copy.slice(0,-4) + '.~lgp';
  files.set(sidecar, 'previous copy');
  assert.deepEqual(await server.execute('discard', {revision}), {});
  assert.deepEqual(await runtime().execute('discard', {revision}), {});
  assert.equal(files.has(sidecar), false);
  assert.equal(files.has(copy), false);
  assert.equal(files.get(original), 'original package');
  await assert.rejects(server.execute('save-version'), {code:'copy_missing'});
});

test('a busy original reports the lock and still permits an independent version', async t => {
  const {copy, files, server} = await fixture(t);
  files.set('/user/.Продажи.lgp.lck', 'existing lock');
  await assert.rejects(server.execute('replace-original', {confirmed:true, sourcePath:copy}), {
    code:'package_busy', data:{packagePath:original, kind:'other_loginom_session'},
  });
  assert.equal(files.get(original), 'original package');
  assert.equal(files.has(backupPath), false);
  assert.equal((await server.execute('save-version')).path, firstVersion);
});

test('a copy of a second package names the copy this conversation already works on', async t => {
  const {files, copy, server} = await fixture(t);
  files.set('/user/Склад.lgp', 'another package');
  const before = [...files.keys()];
  await assert.rejects(server.execute('begin', {originalPath:'/user/Склад.lgp'}), error => {
    assert.equal(error.code, 'not_applied');
    assert.ok(error.message.includes(copy) && error.message.includes('dock_prepare(intent:"open_package"'), error.message);
    return true;
  });
  assert.deepEqual([...files.keys()], before);
});

test('an original locked by another session still gets a new agent copy', async t => {
  const {files, server} = await fixture(t, {start:false});
  files.set('/user/.Продажи.lgp.lck', 'existing lock');
  const {path} = await server.execute('begin', {originalPath:original});
  assert.equal(files.get(path), 'original package');
});

test('an interrupted reviewed discard resumes only the remaining sidecar after restart', async t => {
  const {files, native, runtime, server, copy, review, status, storage} = await fixture(t);
  const {revision} = await review();
  storage.workspace = async () => null;
  const sidecar = copy.slice(0,-4) + '.~lgp';
  files.set(sidecar, 'owned previous copy');
  const move = native.MoveFile.bind(native);
  native.MoveFile = (source, target, overwrite) => {
    if (source === sidecar) throw Error('System error, (OS Code 13): Permission denied');
    return move(source, target, overwrite);
  };
  await assert.rejects(server.execute('discard', {revision}), {code:'state_check_required'});
  assert.equal(files.has(copy), false);
  assert.equal(files.get(sidecar), 'owned previous copy');
  native.MoveFile = move;
  const reopened = runtime();
  assert.deepEqual(await status(revision), {kind:'pending',action:'discard'});
  await assert.rejects(reopened.execute('discard', {revision:'3'.repeat(64)}), {code:'state_check_required'});
  assert.deepEqual(await reopened.execute('discard', {revision}), {});
  assert.deepEqual(await status(revision), {kind:'discarded'});
  assert.equal(files.has(sidecar), false);
  assert.equal(await reopened.guard(original), undefined);
  const replacement = await reopened.execute('begin', {originalPath:original});
  assert.equal(files.get(replacement.path), 'original package');
});

test('a resumed discard removes its staged sidecar and preserves a changed public file', async t => {
  const {files, native, runtime, server, copy, revision} = await fixture(t);
  const sidecar = copy.slice(0,-4) + '.~lgp';
  files.set(sidecar, 'owned previous copy');
  const remove = native.DeleteFile.bind(native);
  let staged;
  native.DeleteFile = path => {
    if (files.get(path) === 'owned previous copy') {
      staged = path;
      throw Error('System error, (OS Code 13): Permission denied');
    }
    return remove(path);
  };
  await assert.rejects(server.execute('discard', {revision}), {code:'state_check_required'});
  assert.equal(files.get(staged), 'owned previous copy');
  assert.equal(files.has(copy), false);
  assert.equal(files.has(sidecar), false);
  native.DeleteFile = remove;
  const reopened = runtime();
  files.set(sidecar, 'another occupant');
  await assert.rejects(reopened.execute('discard', {revision}), {code:'state_check_required'});
  assert.equal(files.get(sidecar), 'another occupant');
  assert.equal(files.get(staged), 'owned previous copy');
  files.delete(sidecar);
  assert.deepEqual(await reopened.execute('discard', {revision}), {});
  assert.equal(files.has(staged), false);
});

test('abort during the checkpoint prevents publication and leaves the version available for retry', async t => {
  const {files, server, save, runtime} = await fixture(t);
  const controller = new AbortController();
  save.checkpoint = async () => controller.abort();
  await assert.rejects(server.execute('save-version', {}, controller.signal), {code:'not_applied'});
  assert.equal(files.has(firstVersion), false);
  assert.equal((await runtime().execute('save-version')).path, firstVersion);
});

test('abort after staging prevents moving the copy to its public version path', async t => {
  const {files, native, server, runtime} = await fixture(t);
  const controller = new AbortController();
  const create = native.CreateFile.bind(native);
  native.CreateFile = path => {
    const stream = create(path);
    return {WriteBuffer(bytes) {
      stream.WriteBuffer(bytes);
      controller.abort();
    }};
  };
  await assert.rejects(server.execute('save-version', {}, controller.signal), {code:'not_applied'});
  assert.equal(files.has(firstVersion), false);
  assert.equal([...files.keys()].some(path => path.endsWith('.part')), false);
  assert.equal((await runtime().execute('save-version')).path, firstVersion);
});

test('collision during publish preserves the competitor and allows another free name', async t => {
  const {native, files, server} = await fixture(t);
  const move = native.MoveFile.bind(native);
  native.MoveFile = (from, to, overwrite) => {
    if (to === firstVersion) files.set(to, 'competitor');
    return move(from, to, overwrite);
  };
  await assert.rejects(server.execute('save-version'), {code:'path_exists', data:{path:firstVersion}});
  assert.equal([...files.keys()].some(path => path.endsWith('.part')), false);
  assert.equal(files.get(firstVersion), 'competitor');
  assert.equal((await server.execute('save-version')).path, '/user/Продажи — v3.lgp');
});

test('lost response after publish is reconciled from storage and never dispatches twice', async t => {
  const {files, native, runtime, server, events} = await fixture(t);
  const move = native.MoveFile.bind(native);
  native.MoveFile = (...args) => {
    move(...args);
    throw Error('lost reply');
  };
  assert.equal((await server.execute('save-version')).path, firstVersion);
  assert.equal(files.get(firstVersion), edited);
  assert.equal((await runtime().execute('save-version')).path, firstVersion);
  assert.equal(files.size, 3);
  assert.equal(events.filter(event => event.action === 'save-version' && event.phase === 'package_copy_admitted').length, 1);
});

for (const manual of [false, true]) test(`checking an interrupted reviewed save confirms the existing version without publishing again: ${manual ? 'manual Save' : 'original review'}`, async t => {
  const [originalBytes, copyBytes] = await Promise.all([
    'observed-purchase-cohort-retention-business',
    'retail-customer-readiness-business',
  ].map(task => readFile(new URL(`../../../evals/tasks/analytic-business/${task}/reference.lgp`, import.meta.url))));
  const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
  const originalHash = sha256(originalBytes);
  const {files, native, runtime, server, events, review, status, storage, copy, journal} = await fixture(t, {originalBytes, copyBytes});
  const {revision} = await review();
  const content = manual ? 'manual Save before publication' : copyBytes;
  const copyHash = sha256(content);
  files.set(copy, content);
  const {copy: {reviewID}} = JSON.parse(await readFile(journal, 'utf8'));
  const fingerprint = manual ? replacementFingerprint({
    originalPath:original, copyPath:copy, originalHash:await storage.digest(original),
    copyHash:await storage.digest(copy), reviewID,
  }) : undefined;
  const selection = {revision, ...(fingerprint && {fingerprint})};
  const move = native.MoveFile.bind(native);
  const digest = storage.digest;
  native.MoveFile = (source, target, ...options) => {
    const result = move(source, target, ...options);
    if (target === firstVersion) {
      storage.digest = async () => { throw Error('lost connection after publication'); };
      throw Error('lost MoveFile reply');
    }
    return result;
  };
  await assert.rejects(server.execute('save-version', selection), {code:'state_check_required'});
  const published = files.raw(firstVersion);
  assert.ok(published);
  if (manual) {
    assert.equal(files.get(firstVersion), content);
  } else {
    const endSignature = end.subarray(0, 4);
    assert.equal(published.lastIndexOf(endSignature), copyBytes.lastIndexOf(endSignature));
    const commentLengthOffset = copyBytes.lastIndexOf(endSignature) + 20;
    assert.deepEqual(published.subarray(0, commentLengthOffset), copyBytes.subarray(0, commentLengthOffset));
    assert.notDeepEqual(published.subarray(commentLengthOffset), copyBytes.subarray(commentLengthOffset));
    assert.equal(published.readUInt16LE(commentLengthOffset), published.length - commentLengthOffset - 2);
    t.diagnostic(`SHA-256 original ${originalHash}, copy ${copyHash}, publication ${sha256(published)}`);
  }
  assert.deepEqual(await status(revision), {kind:'pending',action:'save-version', ...(fingerprint && {fingerprint})});

  storage.digest = digest;
  const reopened = runtime();
  const input = {...selection, copyPath:copy};
  await assert.rejects(reopened.execute('check-save', {...input, revision:'3'.repeat(64)}), {code:'copy_changed'});
  if (manual) await assert.rejects(reopened.execute('check-save', {revision, copyPath:copy}), {code:'copy_changed'});
  const saved = await reopened.execute('check-save', input);
  assert.equal(saved.kind, 'saved');
  assert.equal(saved.path, firstVersion);
  assert.match(saved.fingerprint, /^[a-f0-9]{64}$/);
  assert.deepEqual(await status(revision), saved);
  assert.deepEqual(await reopened.execute('check-save', input), saved);
  if (manual) await assert.rejects(reopened.execute('check-save', {revision, copyPath:copy}), {code:'copy_changed'});
  assert.equal(events.filter(event => event.action === 'save-version' && event.phase === 'package_copy_admitted').length, 1);
  assert.deepEqual([...files.keys()].filter(path => / — v\d+\.lgp$/.test(path)), [firstVersion]);
  assert.deepEqual(files.raw(firstVersion), published);
  await reopened.execute('undo-save', {path:saved.path, recordID:saved.recordID});
  assert.deepEqual([...files.keys()], [original, copy]);
  assert.equal(sha256(files.raw(original)), originalHash);
  assert.equal(sha256(files.raw(copy)), copyHash);
});

test('checking an interrupted save clears its staged file and creates no public version', async t => {
  const {files, native, runtime, server, review, status, copy} = await fixture(t);
  const {revision} = await review();
  const move = native.MoveFile.bind(native);
  native.MoveFile = (source, target, ...options) => {
    if (target === firstVersion) throw Error('lost connection before publication');
    return move(source, target, ...options);
  };
  await assert.rejects(server.execute('save-version', {revision}), {code:'state_check_required'});
  assert.deepEqual(await status(revision), {kind:'pending',action:'save-version'});
  assert.equal([...files.keys()].filter(path => path.endsWith('.part')).length, 1);

  assert.deepEqual(await runtime().execute('check-save', {revision, copyPath:copy}), {kind:'draft'});
  assert.deepEqual(await status(revision), {kind:'draft'});
  assert.equal(files.has(firstVersion), false);
  assert.equal(files.size, 2);
});

test('a known storage denial has no effect and a later authorized save can proceed', async t => {
  const {files, native, runtime, server} = await fixture(t);
  const create = native.CreateFile.bind(native);
  native.CreateFile = () => { throw Error('System error, (OS Code 13): Permission denied'); };
  await assert.rejects(server.execute('save-version'), {code:'access_denied', data:{path:firstVersion}});
  assert.equal(files.has(firstVersion), false);
  native.CreateFile = create;
  assert.equal((await runtime().execute('save-version')).path, firstVersion);
});

test('restore refuses to overwrite a later external save', async t => {
  const {copy, files, server} = await fixture(t);
  const {recordID} = await server.execute('replace-original', {confirmed:true, sourcePath:copy});
  files.set(original, 'later manual changes');
  await assert.rejects(server.execute('restore-previous', {backupPath, recordID}), {code:'not_applied'});
  assert.equal(files.get(original), 'later manual changes');
  assert.equal(files.get(backupPath), 'original package');
});

test('an earlier restoration card cannot act on a newer replacement that reused its backup path', async t => {
  const {copy, files, runtime, server} = await fixture(t);
  const first = await server.execute('replace-original', {confirmed:true, sourcePath:copy});
  files.delete(first.backupPath);
  const draft = await server.execute('begin', {originalPath:original});
  files.set(draft.path, 'new replacement');
  const second = await server.execute('replace-original', {confirmed:true, sourcePath:draft.path});
  assert.equal(second.backupPath, first.backupPath);

  await assert.rejects(runtime().execute('restore-previous', {backupPath:first.backupPath, recordID:first.recordID}), {code:'copy_changed'});
  assert.equal(files.get(original), 'new replacement');
  assert.equal(files.get(second.backupPath), edited);
  await runtime().execute('restore-previous', {backupPath:second.backupPath, recordID:second.recordID});
  assert.equal(files.get(original), edited);
});

test('a restore with a lost reply confirms the same backup without another write', async t => {
  const {copy, files, native, review, runtime, server, status} = await fixture(t);
  const {revision} = await review();
  const {recordID} = await server.execute('replace-original', {confirmed:true, sourcePath:copy, fingerprint:revision});
  const {MoveFile, FileExists} = native;
  let writes = 0;
  native.MoveFile = (from, to, overwrite) => {
    const result = MoveFile(from, to, overwrite);
    if (to !== original) return result;
    writes++;
    native.FileExists = () => { throw Error('connection lost during confirmation'); };
    throw Error('Move reply lost');
  };
  await assert.rejects(server.execute('restore-previous', {backupPath, recordID}), {code:'state_check_required'});
  native.FileExists = FileExists;
  assert.equal(files.get(original), 'original package');
  assert.equal(writes, 1);

  const expected = {kind:'pending', action:'restore-previous', backupPath, recordID};
  assert.deepEqual(await status(revision), expected);
  assert.deepEqual(await status('0'.repeat(64)), {kind:'stale'});
  const restarted = runtime();
  await assert.rejects(restarted.execute('restore-previous', {backupPath:original, recordID}), {code:'state_check_required'});
  await assert.rejects(restarted.execute('restore-previous', {backupPath, recordID:'0'.repeat(64)}), {code:'state_check_required'});
  const pending = await status(revision);
  assert.deepEqual(pending, expected);
  assert.deepEqual(await restarted.execute('restore-previous', {
    backupPath:pending.backupPath, recordID:pending.recordID,
  }), {path:original});
  assert.deepEqual(await status(revision), {kind:'restored', path:original});
  assert.deepEqual(await restarted.execute('restore-previous', {backupPath, recordID}), {path:original});
  assert.equal(files.get(backupPath), 'original package');
  assert.equal(writes, 1);
});

test('undo preserves a competing update made just before the server moves the version', async t => {
  const {files, native, server} = await fixture(t);
  const version = await server.execute('save-version');
  const move = native.MoveFile.bind(native);
  native.MoveFile = (source, target, overwrite) => {
    if (source === version.path) files.set(source, 'another operator saved here');
    return move(source, target, overwrite);
  };
  await assert.rejects(server.execute('undo-save', version), {code:'state_check_required'});
  assert.equal(files.get(version.path), 'another operator saved here');
  assert.equal([...files.keys()].some(path => path.endsWith('.part')), false);
});


test('a refused checkpoint or close keeps the draft usable without retrying a write', async t => {
  const {copy, files, server, storage, save, revision} = await fixture(t);
  save.checkpoint = async () => { throw new PackageCopyError('not_applied'); };
  await assert.rejects(server.execute('save-version'), {code:'not_applied'});
  assert.equal(await server.guard(copy), copy);
  assert.equal(files.has(firstVersion), false);
  const close = storage.close;
  const workspace = storage.workspace;
  storage.workspace = async () => ({modified:true});
  storage.close = async () => { throw Object.assign(new PackageCopyError('not_applied'), {noEffect:true}); };
  await assert.rejects(server.execute('discard', {revision}), {code:'not_applied'});
  assert.equal(await server.guard(copy), copy);
  storage.close = close;
  storage.workspace = workspace;
  await server.execute('discard', {revision});
  assert.equal(files.has(copy), false);
});

test('a lock acquired during discard preflight leaves the copy usable once released', async t => {
  const {copy, files, server, storage, revision} = await fixture(t);
  const busy = storage.busy;
  storage.busy = async path => path === copy;
  await assert.rejects(server.execute('discard', {revision}), {code:'package_busy'});
  assert.equal(await server.guard(copy), copy);
  assert.equal(files.get(copy), edited);
  storage.busy = busy;
  await server.execute('discard', {revision});
  assert.equal(files.has(copy), false);
});

test('replacement uses the published card even when working bytes change later', async t => {
  const {copy, files, server, save} = await fixture(t);
  assert.equal((await server.execute('save-version')).path, firstVersion);
  assert.equal(await server.guard(copy), copy);
  save.checkpoint = async path => files.set(path, 'second edit');
  const second = await server.execute('save-version');
  assert.equal(second.path, '/user/Продажи — v3.lgp');
  assert.equal(files.get(firstVersion), edited);
  assert.equal(files.get(second.path), 'second edit');
  files.set(copy, 'third edit');
  await assert.rejects(server.execute('replace-original', {confirmed:true, sourcePath:copy}), {code:'not_applied'});
  await server.execute('replace-original', {confirmed:true, sourcePath:second.path, recordID:second.recordID});
  assert.equal(files.get(original), 'second edit');
  assert.equal(files.get(copy), 'third edit');
  assert.equal(files.get(second.path), 'second edit');
});

test('a second replacement closes the clean local original and creates a numbered backup', async t => {
  const {copy, files, runtime, server, storage} = await fixture(t);
  await server.execute('replace-original', {confirmed:true, sourcePath:copy});
  let open = true;
  const busy = storage.busy;
  storage.busy = async path => path === original && open || busy(path);
  storage.close = async (path, discard) => {
    assert.equal(path, original);
    assert.equal(discard, false);
    open = false;
  };
  const reopened = runtime();
  const fresh = await reopened.execute('begin', {originalPath:original});
  files.set(fresh.path, 'next round');
  const second = await reopened.execute('replace-original', {confirmed:true, sourcePath:fresh.path});
  assert.equal(second.backupPath, '/user/Продажи — до правки 2.lgp');
  assert.equal(files.get(second.backupPath), edited);
  assert.equal(files.get(backupPath), 'original package');
  assert.equal(files.get(original), 'next round');
});

test('reconciliation after restart only reads Loginom before allowing edits', async t => {
  const {copy, files, native, runtime, server} = await fixture(t);
  const exists = native.FileExists;
  const move = native.MoveFile.bind(native);
  native.MoveFile = (...args) => {
    move(...args);
    native.FileExists = () => { throw Error('browser disconnected during observation'); };
    throw Error('reply lost');
  };
  await assert.rejects(server.execute('save-version'), {code:'state_check_required'});
  native.FileExists = exists;
  native.MoveFile = () => assert.fail('reconciliation triggered a file write');
  const restored = runtime();
  assert.equal(await restored.guard(copy), copy);
  assert.equal((await restored.execute('save-version')).path, firstVersion);
  assert.equal(files.get(firstVersion), edited);
});

for (const reconciledByGuard of [false, true]) {
  test(`save-version returns the same publication after ${reconciledByGuard ? 'guard reconciles a lost reply' : 'the completed reply is lost'}`, async t => {
    const {copy, files, native, runtime, server} = await fixture(t);
    const input = {operationId:randomUUID()};
    if (reconciledByGuard) {
      const {FileExists, MoveFile} = native;
      native.MoveFile = (...args) => {
        MoveFile(...args);
        native.FileExists = () => { throw Error('browser disconnected during observation'); };
        throw Error('reply lost');
      };
      await assert.rejects(server.execute('save-version', input), {code:'state_check_required'});
      native.FileExists = FileExists;
      native.MoveFile = MoveFile;
      assert.equal(await runtime().guard(copy), copy);
    } else {
      await server.execute('save-version', input);
    }

    files.set(copy, 'manual save after the first publication');
    const result = await runtime().execute('save-version', input);
    assert.match(result.recordID, /^[0-9a-f]{64}$/);
    assert.deepEqual(result, {path:firstVersion, name:'Продажи — v2.lgp', recordID:result.recordID});
    assert.deepEqual([...files.keys()].filter(path => / — v\d+\.lgp$/.test(path)), [firstVersion]);
    assert.equal(files.get(firstVersion), edited);

    const nextVersion = '/user/Продажи — v3.lgp';
    const next = {operationId:randomUUID()};
    assert.equal((await runtime().execute('save-version', next)).path, nextVersion);
    assert.equal(files.get(nextVersion), files.get(copy));
    assert.deepEqual(await runtime().execute('save-version', input), result);
    assert.deepEqual([...files.keys()].filter(path => / — v\d+\.lgp$/.test(path)), [firstVersion, nextVersion]);
  });
}

test('binary hashes are exact across chunks and oversized packages skip review or fail before publication', async t => {
  const {copy, files, native, review, server, storage} = await fixture(t);
  const payload = Buffer.alloc(2 * 1024 * 1024 + 37);
  for (let i = 0; i < payload.length; i++) payload[i] = i % 251;
  files.set(copy, payload);
  assert.equal(await storage.digest(copy), createHash('sha256').update(payload).digest('hex'));
  await assert.rejects(review(), {code:'package_too_large'});
  native.GetFileInfo = () => ({Size:32 * 1024 * 1024 + 1});
  await assert.rejects(server.execute('save-version'), {code:'package_too_large'});
  assert.equal(files.has(firstVersion), false);
  assert.equal(await server.guard(copy), copy);
});

test('a competing file at the chosen backup path leaves the next replacement available', async t => {
  const {copy, native, files, server, runtime} = await fixture(t);
  const move = native.MoveFile.bind(native);
  let contested = false;
  native.MoveFile = (from, to, overwrite) => {
    if (!contested && to === backupPath) {
      contested = true;
      files.set(to, 'other backup');
    }
    return move(from, to, overwrite);
  };
  await assert.rejects(server.execute('replace-original', {confirmed:true, sourcePath:copy}), {code:'path_exists', data:{path:backupPath}});
  assert.equal(files.get(original), 'original package');
  const replacement = await runtime().execute('replace-original', {confirmed:true, sourcePath:copy});
  assert.equal(replacement.backupPath, '/user/Продажи — до правки 2.lgp');
  assert.equal(files.get(backupPath), 'other backup');
  assert.equal(files.get(replacement.backupPath), 'original package');
  assert.equal(files.get(original), edited);
});


test('an undo interrupted after moving the version can finish after restart', async t => {
  const {files, native, runtime, server, copy, review, status} = await fixture(t);
  const {revision} = await review();
  const version = await server.execute('save-version', {revision});
  const remove = native.DeleteFile.bind(native);
  native.DeleteFile = () => { throw Error('Permission denied'); };
  await assert.rejects(server.execute('undo-save', version), {code:'state_check_required'});
  native.DeleteFile = remove;
  const restarted = runtime();
  assert.equal([...files.keys()].some(path => path.endsWith('.part')), true);
  const pending = await status(revision);
  assert.deepEqual(pending, {kind:'pending', action:'undo-save', path:version.path, recordID:version.recordID});
  assert.deepEqual(await status('0'.repeat(64)), {kind:'stale'});
  await assert.rejects(restarted.execute('undo-save', {path:'/user/Другой пакет.lgp'}), {code:'state_check_required'});
  await assert.rejects(restarted.execute('undo-save', {path:version.path, recordID:'0'.repeat(64)}), {code:'state_check_required'});
  assert.equal([...files.keys()].filter(path => path.endsWith('.part')).length, 1);
  assert.deepEqual(await restarted.execute('undo-save', {path:pending.path, recordID:pending.recordID}), {});
  assert.deepEqual(await status(revision), {kind:'draft'});
  assert.equal(await restarted.guard(copy), copy);
  assert.equal(files.has(version.path), false);
  assert.equal([...files.keys()].some(path => path.endsWith('.part')), false);
});

test('a different save after staged publication takes a fresh checkpoint without an extra version', async t => {
  const {copy, files, native, runtime, server, save} = await fixture(t);
  const input = {operationId:randomUUID()};
  const move = native.MoveFile.bind(native);
  native.MoveFile = () => { throw Error('transport disconnected before publication'); };
  await assert.rejects(server.execute('save-version', input), {code:'state_check_required'});
  assert.equal(files.has(firstVersion), false);
  assert.equal([...files.keys()].some(path => path.endsWith('.part')), true);
  native.MoveFile = move;
  files.set(copy, 'manual save after transport loss');
  save.checkpoint = async path => files.set(path, 'latest checkpoint');
  const restored = runtime();
  const next = {operationId:randomUUID()};
  const saved = await restored.execute('save-version', next);
  assert.equal(saved.path, firstVersion);
  assert.deepEqual(await restored.execute('save-version', next), saved);
  assert.equal(files.get(firstVersion), 'latest checkpoint');
  assert.equal([...files.keys()].some(path => path.endsWith('.part')), false);
});

test('an exact retry returns the version published before the reply was lost, even after a manual save', async t => {
  const {copy, files, native, runtime, server} = await fixture(t);
  const move = native.MoveFile.bind(native);
  const exists = native.FileExists;
  native.MoveFile = (part, target, overwrite) => {
    const moved = move(part, target, overwrite);
    native.FileExists = () => { throw Error('transport disconnected after publication'); };
    return moved;
  };
  await assert.rejects(server.execute('save-version'), {code:'state_check_required'});
  native.MoveFile = move;
  native.FileExists = exists;
  assert.equal(files.get(firstVersion), edited);
  files.set(copy, 'manual save after transport loss');
  const result = await runtime().execute('save-version');
  assert.equal(result.path, firstVersion);
  assert.equal(result.name, 'Продажи — v2.lgp');
  assert.match(result.recordID, /^[a-f0-9]{64}$/);
  assert.deepEqual([...files.keys()].filter(path => / — v\d+\.lgp$/.test(path)), [firstVersion]);
  assert.equal(files.get(firstVersion), edited);
  assert.equal(files.get(copy), 'manual save after transport loss');
});

test('discard completes when cancelled during the authorized dirty close', async t => {
  const {files, storage, server, copy, events, revision} = await fixture(t);
  const controller = new AbortController();
  storage.workspace = async () => ({modified:true});
  storage.close = async () => {
    assert.ok(events.some(e => e.action === 'discard' && e.phase === 'package_copy_admitted'));
    controller.abort();
  };
  assert.deepEqual(await server.execute('discard', {revision}, controller.signal), {});
  assert.equal(files.has(copy), false);
  assert.equal(files.get(original), 'original package');
});

test('a lost dirty-close reply leaves discard recoverable even with unchanged disk bytes', async t => {
  const {files, storage, server, runtime, copy, revision} = await fixture(t);
  storage.workspace = async () => ({modified:true});
  storage.close = async () => { throw Error('reply lost after discarding unsaved changes'); };
  await assert.rejects(server.execute('discard', {revision}), {code:'state_check_required'});
  assert.equal(files.get(copy), edited);
  storage.workspace = async () => null;
  storage.close = async () => {};
  assert.deepEqual(await runtime().execute('discard', {revision}), {});
  assert.equal(files.has(copy), false);
});

test('replacement refuses a fingerprint invalidated by checkpoint or original changes', async t => {
  const {files, storage, server, save, copy, journal} = await fixture(t);
  const {copy:{reviewID}} = JSON.parse(await readFile(journal, 'utf8'));
  const fingerprint = async () => replacementFingerprint({originalPath:original, copyPath:copy,
    originalHash:await storage.digest(original), copyHash:await storage.digest(copy), reviewID});
  const selection = {sourcePath:copy, confirmed:true, fingerprint:await fingerprint()};
  save.checkpoint = async path => files.set(path, 'new checkpoint');
  await assert.rejects(server.execute('replace-original', selection), {code:'copy_changed'});
  selection.fingerprint = await fingerprint();
  files.set(original, 'external save');
  await assert.rejects(server.execute('replace-original', selection), {code:'copy_changed'});
  assert.equal(files.get(original), 'external save');
  assert.equal(files.has(backupPath), false);
  const current = {...selection, fingerprint:await fingerprint()};
  const replaced = await server.execute('replace-original', current);
  assert.deepEqual(await server.execute('replace-original', current), replaced);
  assert.equal(files.get(original), 'new checkpoint');
});

test('after saving, begin allocates a fresh draft and preserves the published file', async t => {
  const {files, server, copy} = await fixture(t);
  assert.equal((await server.execute('begin', {originalPath:original})).path, copy);
  const version = await server.execute('save-version');
  const fresh = await server.execute('begin', {originalPath:original});
  assert.notEqual(fresh.path, copy);
  assert.equal(files.get(fresh.path), 'original package');
  assert.equal(files.get(version.path), edited);
  assert.equal((await server.execute('begin', {originalPath:original})).path, fresh.path);
});

// Owner decision copy-next-to-original: a copy beside its original keeps the package's relative file paths valid.
test('an own package is copied beside its original', async t => {
  const {files, server, revision} = await fixture(t);
  await server.execute('discard', {revision});
  const source = '/user/live-review-demo/Продажи.lgp';
  files.set(source, 'nested original');
  const result = await server.execute('begin', {originalPath:source});
  assert.equal(result.path, '/user/live-review-demo/Продажи — правка агента.lgp');
  assert.equal(files.get(result.path), 'nested original');
});

// Run p2b: an attached package lies in Loginom as <sha256>-<number>-<name>. The copy repeated the prefix, and the person did not
// recognise the corrected file in Loginom. The original keeps its technical name: it is addressed by it.
const uploaded = (digit, name) => '/user/' + digit.repeat(64) + '-0-' + name + '.lgp';
test('the copy and the version of an uploaded package have the name the person knows', async t => {
  const {files, server, journal, storage} = await fixture(t, {start:false});
  const source = uploaded('d', 'Закупки');
  files.set(source, 'uploaded package');
  const copy = await server.execute('begin', {originalPath:source});
  assert.deepEqual([copy.originalPath, copy.path], [source, '/user/Закупки — правка агента.lgp']);
  assert.equal(files.get(copy.path), 'uploaded package');
  // Another conversation, another upload of the same name: its own copy, and nothing already there is touched.
  const other = uploaded('e', 'Закупки');
  files.set(other, 'another package');
  const second = await createPackageCopy({file:journal + '.other', root:'/user', storage, record:async () => {}, checkpoint:async () => {}})
    .execute('begin', {originalPath:other});
  assert.deepEqual([second.originalPath, second.path], [other, '/user/Закупки — правка агента 2.lgp']);
  assert.deepEqual([source, copy.path, other, second.path].map(path => files.get(path)),
    ['uploaded package', 'uploaded package', 'another package', 'another package']);
  assert.equal((await server.execute('begin', {originalPath:source})).path, copy.path);
  assert.equal((await server.execute('save-version')).path, '/user/Закупки — v2.lgp');
});
test('a copy an earlier build made under the long name is still the copy of its conversation', async t => {
  const {files, runtime, journal, storage} = await fixture(t, {start:false});
  const source = uploaded('d', 'Закупки'), long = uploaded('d', 'Закупки — правка агента');
  files.set(source, 'uploaded package');
  files.set(long, 'edited by the earlier build');
  const revision = 'c'.repeat(64);
  await writeFile(journal, JSON.stringify({versions:{}, backups:{},
    copy:{original:source, path:long, revision, baseline:await storage.digest(source), reviewID:'b'.repeat(64)}}));
  const before = [...files.keys()].sort();
  for (const originalPath of [source, long])
    assert.deepEqual(await runtime().execute('begin', {originalPath}), {originalPath:source, path:long, revision});
  assert.deepEqual([...files.keys()].sort(), before);
  // A new conversation goes on from that file under the readable name.
  const next = await createPackageCopy({file:journal + '.next', root:'/user', storage, record:async () => {}, checkpoint:async () => {}})
    .execute('begin', {originalPath:long});
  assert.deepEqual([next.originalPath, next.path], [long, '/user/Закупки — правка агента.lgp']);
  assert.equal(files.get(next.path), 'edited by the earlier build');
});

test('a readable common source is copied into the private drafts directory', async t => {
  const {files, server, revision} = await fixture(t);
  await server.execute('discard', {revision});
  const source = '/common/Team/Shared.lgp';
  files.set(source, 'shared original');
  const result = await server.execute('begin', {originalPath:source});
  assert.equal(result.originalPath, source);
  assert.match(result.path, /^\/user\/Копии агента\//);
  assert.equal(files.get(result.path), 'shared original');
  assert.equal(files.get(source), 'shared original');
});


test('a staged backup is recovered and a refused replacement reuses its published backup', async t => {
  const {copy, files, native, runtime, server} = await fixture(t);
  const move = native.MoveFile.bind(native);
  native.MoveFile = (part, to, overwrite) => {
    if (to === backupPath) throw Error('disconnected before publishing backup');
    return move(part, to, overwrite);
  };
  const confirmation = {confirmed:true, sourcePath:copy};
  await assert.rejects(server.execute('replace-original', confirmation), {code:'state_check_required'});
  assert.equal(files.get(original), 'original package');
  assert.equal(files.has(backupPath), false);
  assert.equal([...files.keys()].filter(path => path.endsWith('.part')).length, 1);
  native.MoveFile = (from, to, overwrite) => {
    if (from === original) throw Error('System error, (OS Code 13): Permission denied');
    return move(from, to, overwrite);
  };
  for (let attempt = 0; attempt < 2; attempt++)
    await assert.rejects(runtime().execute('replace-original', confirmation), {code:'access_denied'});
  assert.deepEqual([...files.keys()].filter(path => path.includes('до правки')), [backupPath]);
  assert.equal([...files.keys()].some(path => path.endsWith('.part')), false);
  assert.equal(files.get(backupPath), 'original package');
  native.MoveFile = move;
  assert.equal((await runtime().execute('replace-original', confirmation)).backupPath, backupPath);
  assert.equal(files.get(original), edited);
});

for (const published of [false, true]) {
  test(`an interrupted replacement of a ${published ? 'saved version' : 'draft'} can finish after restart`, async t => {
    const {copy, files, journal, native, review, runtime, server, status} = await fixture(t);
    const {revision} = await review();
    const version = published ? await server.execute('save-version', {revision}) : undefined;
    const selection = {sourcePath:version?.path ?? copy, fingerprint:version?.fingerprint ?? revision,
      ...(version && {recordID:version.recordID})};
    const confirmation = {...selection, confirmed:true};
    const move = native.MoveFile.bind(native);
    native.MoveFile = (part, to, overwrite) => {
      if (to === backupPath) throw Error('disconnected before publishing backup');
      return move(part, to, overwrite);
    };
    await assert.rejects(server.execute('replace-original', confirmation), {code:'state_check_required'});
    native.MoveFile = move;

    const expected = {kind:'pending', action:'replace-original', ...selection};
    assert.deepEqual(await status(revision), expected);
    if (published) {
      // Exercise a replacement already in flight before this change.
      const previous = JSON.parse(await readFile(journal, 'utf8'));
      delete previous.pending.replacement;
      await writeFile(journal, JSON.stringify(previous));
    }
    const restarted = runtime();
    const pending = await status(revision);
    assert.deepEqual(pending, expected);
    assert.deepEqual(await status('0'.repeat(64)), {kind:'stale'});
    await assert.rejects(restarted.execute('begin', {originalPath:original}), {code:'state_check_required'});
    for (const wrong of [{sourcePath:'/user/Другой пакет.lgp'}, {fingerprint:'0'.repeat(64)}, {recordID:'0'.repeat(64)}]) {
      await assert.rejects(restarted.execute('replace-original', {...confirmation, ...wrong}), {code:'state_check_required'});
      assert.equal([...files.keys()].filter(path => path.endsWith('.part')).length, 1);
      assert.equal(files.get(original), 'original package');
      assert.equal(files.has(backupPath), false);
    }

    const result = await restarted.execute('replace-original', {
      confirmed:true, sourcePath:pending.sourcePath, fingerprint:pending.fingerprint, recordID:pending.recordID,
    });
    assert.equal(result.path, original);
    assert.equal(result.backupPath, backupPath);
    assert.deepEqual(await status(revision), {kind:'replaced', ...result});
    assert.deepEqual(await restarted.execute('replace-original', confirmation), result);
    assert.deepEqual([...files.keys()].filter(path => path.includes('до правки')), [backupPath]);
    assert.equal([...files.keys()].some(path => path.endsWith('.part')), false);
    assert.equal(files.get(backupPath), 'original package');
    assert.equal(files.get(original), edited);
  });
}

test('a published card keeps its original and version after a new draft starts', async t => {
  const {copy, files, storage, runtime, server} = await fixture(t);
  const version = await server.execute('save-version');
  const restarted = runtime();
  const active = await restarted.execute('begin', {originalPath:original});
  assert.notEqual(active.path, copy);
  files.set(active.path, 'new draft contents');
  const fingerprint = replacementFingerprint({originalPath:original, copyPath:version.path,
    originalHash:await storage.digest(original),copyHash:await storage.digest(version.path)});
  const selection = {sourcePath:version.path, confirmed:true, fingerprint, recordID:version.recordID};
  const replaced = await restarted.execute('replace-original', selection);
  assert.equal(files.get(original), edited);
  assert.equal(files.get(active.path), 'new draft contents');
  assert.equal(await restarted.guard(active.path), active.path);
  assert.deepEqual(await runtime().execute('replace-original', selection), replaced);
});

test('a card retry with its path and fingerprint completes a replacement interrupted before the backup', async t => {
  const {copy, files, native, runtime, server, review} = await fixture(t);
  const {revision:fingerprint} = await review();
  const selection = {confirmed:true, sourcePath:copy, fingerprint};
  const move = native.MoveFile.bind(native);
  native.MoveFile = (part, to, overwrite) => {
    if (to === backupPath) throw Error('disconnected before publishing backup');
    return move(part, to, overwrite);
  };
  await assert.rejects(server.execute('replace-original', selection), {code:'state_check_required'});
  native.MoveFile = move;
  const restarted = runtime();
  const replaced = await restarted.execute('replace-original', selection);
  assert.equal(replaced.path, original);
  assert.equal(replaced.backupPath, backupPath);
  assert.deepEqual(await runtime().execute('replace-original', selection), replaced);
  assert.deepEqual([...files.keys()].filter(path => path.includes('до правки')), [backupPath]);
  assert.equal([...files.keys()].some(path => path.endsWith('.part')), false);
  assert.equal(files.get(backupPath), 'original package');
  assert.equal(files.get(original), edited);
  const next = await restarted.execute('begin', {originalPath:original});
  assert.notEqual(next.path, copy);
  assert.equal(files.get(next.path), edited);
});

test('reopening a card from an earlier discarded turn must preserve the newer publication', async t => {
  const {files, copy, review, runtime, server, status, storage} = await fixture(t);
  const oldCard = await review();
  const prior = await server.execute('save-version', {revision:oldCard.revision});
  await server.execute('undo-save', {path:prior.path, recordID:prior.recordID});
  storage.workspace = async () => null;
  await server.execute('discard', {revision:oldCard.revision});
  assert.equal(files.has(copy), false);

  const next = await runtime().execute('begin', {originalPath:original});
  assert.equal(next.path, oldCard.copyPath);
  files.set(next.path, edited);
  const newCard = await review();
  const published = await server.execute('save-version', {revision:newCard.revision});
  assert.notEqual(newCard.revision, oldCard.revision);
  assert.notEqual(prior.recordID, published.recordID);
  assert.equal(prior.path, published.path);
  assert.equal(files.get(published.path), edited);

  // The card runs this read on mount using metadata attached to its own turn.
  assert.deepEqual(await status(oldCard.revision), {kind:'stale'});
  assert.deepEqual(await status(newCard.revision), {kind:'saved', ...published});
  assert.equal(files.get(published.path), edited, 'newer publication must survive actions on old history');
});

test('an older review cannot acquire a later publication from the same draft', async t => {
  const {files, review, server, status} = await fixture(t);
  const earlier = await review();
  const prior = await server.execute('save-version', {revision:earlier.revision});
  await server.execute('undo-save', {path:prior.path, recordID:prior.recordID});
  files.set(earlier.copyPath, 'an intervening change to the draft');
  assert.notEqual((await review()).copyHash, earlier.copyHash);
  files.set(earlier.copyPath, edited);
  const later = await review();
  const published = await server.execute('save-version', {revision:later.revision});

  assert.equal(earlier.copyPath, later.copyPath);
  assert.equal(earlier.copyHash, later.copyHash);
  assert.equal(prior.path, published.path);
  assert.deepEqual(await status(earlier.revision), {kind:'stale'});
  assert.deepEqual(await status(later.revision), {kind:'saved', ...published});
  assert.equal(files.get(published.path), edited);
});

async function publishFromAnotherConversation({files, journal, storage, save}, payload) {
  const otherChat = createPackageCopy({file:journal + '.other-chat', root:'/user', storage,
    record: async () => {}, checkpoint:save.checkpoint, prepareSave:save.prepareSave});
  const {path:nextDraft} = await otherChat.execute('begin', {originalPath:original});
  files.set(nextDraft, payload);
  const previousWorkspace = storage.workspace;
  storage.workspace = path => path === nextDraft ? Promise.resolve({modified:false}) : previousWorkspace(path);
  const card = await otherChat.execute('review', {path:nextDraft});
  const published = await otherChat.execute('save-version', {revision:card.revision});
  return {otherChat, card, published};
}

test('a same-name publication from another conversation survives an old card', async t => {
  const state = await fixture(t);
  const {files, review, runtime, server} = state;
  const oldCard = await review();
  const prior = await server.execute('save-version', {revision:oldCard.revision});
  const priorBytes = files.bytes(prior.path);
  assert.equal(files.delete(prior.path), true, 'remove the first version in the Loginom file manager');

  const {otherChat, card:newCard, published} = await publishFromAnotherConversation(state, edited);
  assert.equal(prior.path, published.path);
  assert.notEqual(prior.recordID, published.recordID);
  assert.equal(oldCard.copyHash, newCard.copyHash);
  assert.equal(files.get(published.path), edited);

  const actual = files.bytes(published.path);
  assert.notDeepEqual(actual, priorBytes);
  await assert.rejects(runtime().execute('undo-save', {path:prior.path, recordID:prior.recordID}), {code:'copy_changed'});
  await assert.rejects(runtime().execute('replace-original', {
    confirmed:true, sourcePath:prior.path, fingerprint:prior.fingerprint, recordID:prior.recordID,
  }), {code:'copy_changed'});
  assert.deepEqual(files.bytes(published.path), actual);
  assert.equal(files.get(original), 'original package');
  await otherChat.execute('undo-save', {path:published.path, recordID:published.recordID});
  assert.equal(files.has(published.path), false);
});

async function interruptedUpload(t, interruptAt, written = 0, priorState) {
  const state = priorState ?? await fixture(t);
  const {files, native, server, review, status, copy} = state;
  const payload = 'x'.repeat(800_000);
  files.set(copy, payload);
  const {revision} = await review();
  const create = native.CreateFile.bind(native);
  let writes = 0;
  let part;
  native.CreateFile = path => {
    part = path;
    const stream = create(path);
    return {WriteBuffer(buffer) {
      if (++writes === interruptAt) {
        if (written) stream.WriteBuffer(buffer.subarray(0, written));
        throw Error('connection lost during publication stream');
      }
      stream.WriteBuffer(buffer);
    }};
  };
  await assert.rejects(server.execute('save-version', {revision}), {code:'state_check_required'});
  native.CreateFile = create;
  assert.equal(writes, interruptAt);
  assert.equal(files.bytes(part).length, (interruptAt - 1) * 524_288 + written);
  if (!priorState) assert.equal(files.has(firstVersion), false);
  assert.equal(files.get(copy), payload);
  assert.deepEqual(await status(revision), {kind:'pending', action:'save-version'});
  return {...state, part, payload, revision};
}

for (const action of ['guard', 'open']) test(`the next ${action} rolls back a staged version and preserves published files`, async t => {
  const state = await fixture(t);
  const {files, server, storage, copy, events, runtime, status} = state;
  const version = await server.execute('save-version');
  const originalHash = await storage.digest(original);
  const versionHash = await storage.digest(version.path);
  const foreignPart = '/user/.agent-copy-' + randomUUID() + '.part';
  files.set(foreignPart, 'another conversation’s staging file');
  const foreignHash = await storage.digest(foreignPart);
  const {part, revision} = await interruptedUpload(t, 2, 37, state);
  const copyHash = await storage.digest(copy);

  const restarted = runtime();
  if (action === 'open') assert.deepEqual(await restarted.execute('open', {path:copy}), {path:copy});
  else assert.equal(await restarted.guard(copy), copy);
  assert.equal(files.has(part), false);
  for (const [path, hash] of [[original, originalHash], [version.path, versionHash], [copy, copyHash], [foreignPart, foreignHash]])
    assert.equal(await storage.digest(path), hash);
  assert.equal(events.at(-1).phase, 'package_copy_not_applied');
  assert.equal(events.at(-1).operation_id, events.findLast(event => event.phase === 'package_copy_admitted').operation_id);
  assert.notEqual((await status(revision)).kind, 'pending');

  const saved = await restarted.execute('save-version', {revision});
  assert.notEqual(saved.path, version.path);
  assert.equal(files.get(saved.path), files.get(copy));
  assert.equal(await storage.digest(original), originalHash);
  assert.equal(await storage.digest(version.path), versionHash);
});

test('only a writing action retries unconfirmed staging cleanup after a failed deletion', async t => {
  const {files, native, runtime, status, copy, part, revision} = await interruptedUpload(t, 2);
  const reopened = runtime();
  const deleteFile = native.DeleteFile;
  const staged = files.bytes(part);
  let tombstone;
  native.DeleteFile = path => {
    tombstone = path;
    return false;
  };
  await assert.rejects(reopened.guard(copy), {code:'state_check_required'});
  assert.notEqual(tombstone, part);
  assert.equal(files.has(part), false);
  assert.deepEqual(files.bytes(tombstone), staged);
  assert.deepEqual(await status(revision), {kind:'pending', action:'save-version'});
  assert.equal(files.has(firstVersion), false);

  native.DeleteFile = deleteFile;
  assert.equal(await reopened.guard(copy, {readOnly:true}), copy);
  assert.deepEqual(files.bytes(tombstone), staged);
  assert.deepEqual(await status(revision), {kind:'pending', action:'save-version'});

  assert.equal(await reopened.editAccess(copy), 'draft');
  assert.equal(files.has(part), false);
  assert.equal(files.has(tombstone), false);
  assert.deepEqual(await status(revision), {kind:'draft'});
  assert.equal((await reopened.execute('save-version', {revision})).path, firstVersion);
});

test('rollback preserves a replacement written just after the staged hash was read', async t => {
  const {files, native, runtime, status, copy, part, revision} = await interruptedUpload(t, 2);
  const foreign = Buffer.from('foreign bytes written before cleanup');
  const open = native.OpenFile;
  let reads = 0;
  native.OpenFile = path => {
    const stream = open(path);
    if (path === part) stream.release = () => {
      if (++reads === 2) files.set(part, foreign);
    };
    return stream;
  };
  await assert.rejects(runtime().guard(copy), {code:'state_check_required'});
  assert.equal(reads, 2);
  assert.deepEqual(files.bytes(part), foreign);
  assert.deepEqual(await status(revision), {kind:'pending', action:'save-version'});
  assert.equal(files.has(firstVersion), false);
});

test('rollback preserves a new file at the original staging name after the move', async t => {
  const {files, native, runtime, status, copy, part, revision} = await interruptedUpload(t, 2);
  const foreign = Buffer.from('foreign bytes written during cleanup');
  const remove = native.DeleteFile;
  native.DeleteFile = path => {
    files.set(part, foreign);
    return remove(path);
  };
  await assert.rejects(runtime().guard(copy), {code:'state_check_required'});
  assert.deepEqual(files.bytes(part), foreign);
  assert.deepEqual(await status(revision), {kind:'pending', action:'save-version'});
});

test('rollback resumes after the move to the cleanup name succeeded without a reply', async t => {
  const {files, native, runtime, status, copy, part, revision} = await interruptedUpload(t, 2);
  const staged = files.bytes(part);
  const moveFile = native.MoveFile;
  let tombstone;
  native.MoveFile = (from, to, overwrite) => {
    assert.equal(from, part);
    assert.equal(moveFile(from, to, overwrite), true);
    tombstone = to;
    throw Error('connection lost after capturing the staging file');
  };
  await assert.rejects(runtime().guard(copy), {code:'state_check_required'});
  assert.equal(files.has(part), false);
  assert.deepEqual(files.bytes(tombstone), staged);
  assert.deepEqual(await status(revision), {kind:'pending', action:'save-version'});

  native.MoveFile = moveFile;
  assert.equal(await runtime().editAccess(copy), 'draft');
  assert.equal(files.has(tombstone), false);
  assert.deepEqual(await status(revision), {kind:'draft'});
});

for (const destination of ['free', 'occupied', 'occupied during restore', 'free with oversized capture', 'occupied by oversized file']) {
  test(`rollback after a lost capture reply preserves foreign bytes (${destination})`, async t => {
    const state = await fixture(t);
    const {files, native, runtime, server, status, storage, copy} = state;
    const published = await server.execute('save-version');
    const originalHash = await storage.digest(original);
    const publishedHash = await storage.digest(published.path);
    const {part, revision} = await interruptedUpload(t, 2, 0, state);
    const retryKey = createHash('sha256').update(JSON.stringify(['packageCopy', {action:'save-version', revision}])).digest('hex');
    const request = {id:randomUUID(), action:'save-version', retryKey};
    const oversized = 32 * 1024 * 1024 + 1;
    const foreign = destination === 'free with oversized capture'
      ? Buffer.alloc(oversized, 0x61) : Buffer.from('foreign bytes captured after the staging hash');
    const replacement = destination === 'occupied by oversized file'
      ? Buffer.alloc(oversized, 0x62) : Buffer.from('another client occupied the original path');
    const move = native.MoveFile;
    const remove = native.DeleteFile;
    let captured;
    let deletions = 0;
    native.DeleteFile = path => {
      deletions++;
      return remove(path);
    };
    native.MoveFile = (from, to, overwrite) => {
      assert.equal(from, part);
      files.set(from, foreign);
      assert.equal(move(from, to, overwrite), true);
      captured = to;
      throw Error('reply lost after MoveFile committed');
    };
    await assert.rejects(runtime().rollback(request), {code:'state_check_required'});
    assert.equal(files.has(part), false);
    assert.deepEqual(files.bytes(captured), foreign);
    native.MoveFile = move;
    const info = native.GetFileInfo;
    let inspectedOriginalStage = false;
    native.GetFileInfo = path => {
      if (path === part) inspectedOriginalStage = true;
      return info(path);
    };

    if (!destination.startsWith('free')) {
      if (destination !== 'occupied during restore') files.set(part, replacement);
      else native.MoveFile = (from, to, overwrite) => {
        assert.deepEqual([from, to, overwrite], [captured, part, false]);
        files.set(part, replacement);
        return false;
      };
      const retry = destination === 'occupied by oversized file' ? runtime().guard(copy) : runtime().rollback(request);
      await assert.rejects(retry, {code:'rollback_path_occupied', data:{path:part}});
      assert.deepEqual(files.bytes(part), replacement);
      assert.deepEqual(files.bytes(captured), foreign);
    } else {
      await assert.rejects(runtime().rollback(request), {code:'state_check_required'});
      assert.equal(files.has(captured), false);
      assert.deepEqual(files.bytes(part), foreign);
    }
    assert.equal(inspectedOriginalStage, false);
    assert.equal(deletions, 0);
    assert.equal(await storage.digest(original), originalHash);
    assert.equal(await storage.digest(published.path), publishedHash);
    assert.deepEqual(await status(revision), {kind:'pending', action:'save-version'});
  });
}

test('the host can read back the same confirmed rollback after losing the reply', async t => {
  const {files, runtime, part, revision, status} = await interruptedUpload(t, 2);
  const key = value => createHash('sha256').update(JSON.stringify(['packageCopy', {action:'save-version', revision:value}])).digest('hex');
  const hostWrite = {id:randomUUID(), action:'save-version', retryKey:key(revision)};
  assert.equal(await runtime().rollback({...hostWrite, retryKey:key('a'.repeat(64))}), 'not_applicable');
  assert.equal(files.has(part), true);

  assert.equal(await runtime().rollback(hostWrite), 'rolled_back');
  assert.equal(await runtime().rollback(hostWrite), 'rolled_back');
  assert.equal(await runtime().rollback({...hostWrite, id:randomUUID()}), 'not_applicable');
  assert.equal(files.has(part), false);
  assert.deepEqual(await status(revision), {kind:'draft'});
});

test('the next action rolls back an interrupted creation of the draft', async t => {
  const {files, native, server, storage, runtime, events} = await fixture(t);
  const version = await server.execute('save-version');
  const secondOriginal = '/user/Другой пакет.lgp';
  files.set(secondOriginal, 'another original');
  const originalHash = await storage.digest(secondOriginal);
  const versionHash = await storage.digest(version.path);
  const moveFile = native.MoveFile;
  native.MoveFile = () => { throw Error('connection lost before publishing the draft'); };
  await assert.rejects(server.execute('begin', {originalPath:secondOriginal}), {code:'state_check_required'});
  const part = [...files.keys()].find(path => path.endsWith('.part'));
  assert.equal(await storage.digest(part), originalHash);
  native.MoveFile = moveFile;

  const reopened = runtime();
  assert.equal(await reopened.editAccess(secondOriginal), 'unowned');
  assert.equal(files.has(part), false);
  assert.equal(events.at(-1).phase, 'package_copy_not_applied');
  const draft = await reopened.execute('begin', {originalPath:secondOriginal});
  assert.equal(await storage.digest(draft.path), originalHash);
  assert.equal(await storage.digest(secondOriginal), originalHash);
  assert.equal(await storage.digest(version.path), versionHash);
});

for (const {name, interruptAt, written} of [
  {name:'after one complete chunk', interruptAt:2, written:0},
  {name:'within the second chunk', interruptAt:2, written:37},
  {name:'with an empty staging file', interruptAt:1, written:0},
]) {
  test(`interrupted upload of new version recovers to draft ${name}`, async t => {
    const {files, runtime, status, copy, part, payload, revision} = await interruptedUpload(t, interruptAt, written);
    const reopened = runtime();
    assert.deepEqual(await reopened.execute('check-save', {revision, copyPath:copy}), {kind:'draft'});
    assert.deepEqual(await status(revision), {kind:'draft'});
    assert.equal(files.has(firstVersion), false);
    assert.equal(files.get(copy), payload);
    assert.equal(files.has(part), false);
    assert.equal((await reopened.execute('save-version', {revision})).path, firstVersion);
    assert.equal(files.get(firstVersion), payload);
    assert.equal(files.get(original), 'original package');
  });
}

test('interrupted upload of new version uses its recorded prefix after the draft changes', async t => {
  const {files, runtime, review, copy, part, revision} = await interruptedUpload(t, 2);
  const modified = 'edited while disconnected';
  files.set(copy, modified);
  const reopened = runtime();
  assert.deepEqual(await reopened.execute('check-save', {revision, copyPath:copy}), {kind:'draft'});
  assert.equal(files.has(firstVersion), false);
  assert.equal(files.has(part), false);
  assert.equal(files.get(copy), modified);
  await assert.rejects(reopened.execute('save-version', {revision}), {code:'copy_changed'});
  assert.equal((await reopened.execute('save-version', {revision:(await review()).revision})).path, firstVersion);
  assert.equal(files.get(firstVersion), modified);
});

test('interrupted upload of new version recorded before the fix still recovers', async t => {
  const {files, journal, runtime, copy, part, revision} = await interruptedUpload(t, 2);
  const previous = JSON.parse(await readFile(journal, 'utf8'));
  delete previous.pending.publicationPrefixes;
  await writeFile(journal, JSON.stringify(previous));

  assert.deepEqual(await runtime().execute('check-save', {revision, copyPath:copy}), {kind:'draft'});
  assert.equal(files.has(part), false);
  assert.equal(files.has(firstVersion), false);
});

test('interrupted upload of new version preserves a foreign file at its staging path', async t => {
  const {files, runtime, status, copy, part, payload, revision} = await interruptedUpload(t, 2);
  const foreign = Buffer.from(files.bytes(part));
  foreign[foreign.length - 1] ^= 0xff;
  files.set(part, foreign);
  await assert.rejects(runtime().guard(copy), {code:'state_check_required'});
  await assert.rejects(runtime().execute('check-save', {revision, copyPath:copy}), {code:'state_check_required'});
  assert.deepEqual(await status(revision), {kind:'pending', action:'save-version'});
  assert.deepEqual(files.bytes(part), foreign);
  assert.equal(files.has(firstVersion), false);
  assert.equal(files.get(copy), payload);
});


for (const lostCleanupReply of [false, true]) {
  const suffix = lostCleanupReply ? ' after a lost cleanup reply' : '';
  test('interrupted upload of new version recovers around another conversation’s publication' + suffix, async t => {
    const state = await interruptedUpload(t, 2);
    const {files, native, runtime, status, copy, part, payload, revision} = state;
    const {otherChat, card, published} = await publishFromAnotherConversation(state, payload);
    assert.equal(published.path, firstVersion);
    const otherBytes = files.bytes(firstVersion);
    const input = {revision, copyPath:copy};

    if (lostCleanupReply) {
      const remove = native.DeleteFile;
      const staged = files.bytes(part);
      native.DeleteFile = path => {
        assert.notEqual(path, part);
        assert.deepEqual(files.bytes(path), staged);
        assert.equal(remove(path), true);
        throw Error('connection lost after removing the staging file');
      };
      await assert.rejects(runtime().execute('check-save', input), {code:'state_check_required'});
      native.DeleteFile = remove;
      assert.equal(files.has(part), false);
    }

    assert.deepEqual(await runtime().execute('check-save', input), {kind:'draft'});
    assert.deepEqual(await status(revision), {kind:'draft'});
    assert.equal(files.has(part), false);
    assert.equal(files.get(copy), payload);
    assert.deepEqual(files.bytes(firstVersion), otherBytes);
    const retry = await runtime().execute('save-version', {revision});
    assert.equal(retry.path, '/user/Продажи — v3.lgp');
    assert.notEqual(retry.recordID, published.recordID);
    assert.equal(files.get(retry.path), payload);
    assert.deepEqual(await otherChat.execute('check-save', {revision:card.revision, copyPath:card.copyPath}),
      {kind:'saved', ...published});
    assert.deepEqual(files.bytes(firstVersion), otherBytes);
  });
}

test('interrupted upload of new version preserves an occupied path when there is no verified staging file', async t => {
  const state = await interruptedUpload(t, 2);
  const {files, runtime, status, copy, part, payload, revision} = state;
  await publishFromAnotherConversation(state, payload);
  const otherBytes = files.bytes(firstVersion);
  // A missing stage could have been moved into place before another writer replaced the result.
  files.delete(part);

  await assert.rejects(runtime().execute('check-save', {revision, copyPath:copy}), {code:'state_check_required'});
  assert.deepEqual(await status(revision), {kind:'pending', action:'save-version'});
  assert.deepEqual(files.bytes(firstVersion), otherBytes);
  assert.equal(files.get(copy), payload);
});

test('a saved legacy operation replays its original receipt without borrowing a current record ID', async t => {
  const {copy, files, journal, runtime, server} = await fixture(t);
  const oldOperation = {operationId:randomUUID()};
  const first = await server.execute('save-version', oldOperation);
  assert.deepEqual(await server.execute('undo-save', first), {});
  files.set(copy, 'new publication');
  const next = await server.execute('save-version', {operationId:randomUUID()});
  assert.equal(next.path, first.path);

  const state = JSON.parse(await readFile(journal, 'utf8'));
  const {path, name} = first;
  state.saveVersionResults[oldOperation.operationId] = {path, name};
  await writeFile(journal, JSON.stringify(state));
  const restarted = runtime();
  const oldReceipt = await restarted.execute('save-version', oldOperation);
  assert.deepEqual(oldReceipt, {path, name});
  await assert.rejects(restarted.execute('undo-save', oldReceipt), {code:'copy_changed'});
  assert.equal(files.get(next.path), 'new publication');
});

test('a producer receipt from before file tagging replays without deleting unproven bytes', async t => {
  const {files, journal, runtime} = await fixture(t);
  const input = {operationId:randomUUID()};
  const receipt = {path:firstVersion, name:'Продажи — v2.lgp', recordID:'a'.repeat(64)};
  files.set(firstVersion, edited);
  const visible = files.bytes(firstVersion);
  const state = JSON.parse(await readFile(journal, 'utf8'));
  state.versions[firstVersion] = {
    original, recordID:receipt.recordID, hash:createHash('sha256').update(visible).digest('hex'),
  };
  state.saveVersionResults = {[input.operationId]:receipt};
  await writeFile(journal, JSON.stringify(state));

  assert.deepEqual(await runtime().execute('save-version', input), receipt);
  await assert.rejects(runtime().execute('undo-save', receipt), {code:'copy_changed'});
  assert.deepEqual(files.bytes(firstVersion), visible);
});

for (const change of ['different', 'identical']) {
  test(`a late undo preserves a reused name with ${change} bytes`, async t => {
    const {copy, files, runtime, server} = await fixture(t);
    const firstOperation = {operationId:randomUUID()};
    const first = await server.execute('save-version', firstOperation);
    assert.deepEqual(await server.execute('undo-save', first), {});

    const contents = change === 'identical' ? edited : 'new revision of the package';
    files.set(copy, contents);
    const next = await server.execute('save-version', {operationId:randomUUID()});
    assert.equal(next.path, first.path);
    const restarted = runtime();
    await assert.rejects(restarted.execute('undo-save', first), {code:'copy_changed'});
    assert.equal(files.get(next.path), contents);
    assert.match(first.recordID, /^[0-9a-f]{64}$/);
    assert.notEqual(next.recordID, first.recordID);
    assert.deepEqual(await restarted.execute('save-version', firstOperation), first);
    assert.deepEqual(await restarted.execute('undo-save', next), {});
    assert.equal(files.has(next.path), false);
  });
}

test('a late discard targets its own draft even after another package is opened for editing', async t => {
  const {copy, files, runtime, server} = await fixture(t);
  const first = await server.execute('begin', {originalPath:original});
  assert.deepEqual(await server.execute('discard', {revision:first.revision}), {});
  assert.equal(files.has(copy), false);

  const other = '/user/План.lgp';
  files.set(other, 'second original package');
  const next = await server.execute('begin', {originalPath:other});
  assert.notEqual(next.path, first.path);
  files.set(next.path, 'new draft contents');
  const restarted = runtime();
  await assert.rejects(restarted.execute('discard', {revision:first.revision}), {code:'copy_changed'});
  assert.equal(files.get(next.path), 'new draft contents');
  assert.match(first.revision, /^[0-9a-f]{64}$/);
  assert.notEqual(next.revision, first.revision);
  assert.deepEqual(await restarted.execute('discard', {revision:next.revision}), {});
  assert.equal(files.has(next.path), false);
});

// D41 live B17 №2/№3: the files of earlier agent copies were removed, but their unknown write records still held the
// first two copy names. The new copy took the first free file name and every write to it was refused
// (LOGINOM_CALL_UNCERTAIN). A path held by an unresolved write counts as taken; other directories do not matter.
// The reserved list changes with other writes, so it stays out of the journal and of an exact retry.
test('D41 a new agent copy skips names held by unresolved write records', async t => {
  const {files, server, journal} = await fixture(t, {start:false});
  const reserved = ['/user/Продажи — правка агента.lgp', '/USER-OTHER/Продажи — правка агента 2.lgp', '/user/продажи — ПРАВКА агента 2.lgp', 42];
  const first = await server.execute('begin', {originalPath:original}, undefined, undefined, undefined, reserved);
  assert.equal(first.path, '/user/Продажи — правка агента 3.lgp');
  assert.equal(files.get(first.path), files.get(original));
  assert.equal(files.has('/user/Продажи — правка агента.lgp'), false);
  assert.doesNotMatch(await readFile(journal, 'utf8'), /USER-OTHER/);
  const retry = await server.execute('begin', {originalPath:original}, undefined, undefined, undefined, []);
  assert.deepEqual(retry, first);
});

// Seen live: a copy was deleted, and Loginom still held the lock of its earlier session. The new copy took the free
// name, opened for reading only, and every way out of it was refused.
test('a new agent copy skips a name that an earlier Loginom session still locks', async t => {
  const {server, storage} = await fixture(t, {start:false});
  const busy = storage.busy;
  storage.busy = async path => path === '/user/Продажи — правка агента.lgp' || busy(path);
  assert.equal((await server.execute('begin', {originalPath:original})).path, '/user/Продажи — правка агента 2.lgp');
});

// Seen live, and the same after a lost connection: the conversation's own copy opens for reading only, because an
// earlier Loginom session still holds it. Every way on was refused and the person had to close a package.
for (const [name, lock, from] of [
  ['its own path while it is open for reading only', 'open', copy => copy],
  ['its own path while another session locks it', 'file', copy => copy],
  ['the original path', 'open', () => original],
]) test('a locked agent copy goes on in the next copy, asked for by ' + name, async t => {
  const {files, server, copy, revision, storage, journal, status} = await fixture(t);
  const saved = files.get(copy);
  const {workspace, busy} = storage;
  storage.busy = async path => path === copy || busy(path);
  if (lock === 'open') storage.workspace = async path => path === copy ? {modified:false, running:false, readOnly:true} : workspace(path);
  const next = await server.execute('begin', {originalPath:from(copy), operationId:'next'});
  assert.equal(next.path, '/user/Продажи — правка агента 2.lgp');
  assert.equal(next.originalPath, original);
  assert.notEqual(next.revision, revision);
  assert.equal(files.get(next.path), saved);
  assert.equal(files.get(copy), saved);
  assert.equal(files.get(original), 'original package');
  // It is the conversation's copy now: edits go there, and the locked one points to it.
  assert.equal(await server.editAccess(next.path), 'draft');
  assert.equal(await server.guard(copy), next.path);
  assert.deepEqual(await server.execute('begin', {originalPath:next.path}), next);
  assert.deepEqual(await server.execute('begin', {originalPath:original}), next);
  // The changes card still compares with the original as the first copy took it, and both its buttons work.
  files.set(next.path, 'edited further');
  storage.workspace = async path => path === next.path ? {modified:false, running:false, readOnly:false} : workspace(path);
  const card = await server.execute('review', {path:next.path});
  assert.equal(card.originalPath, original);
  assert.equal(card.copyPath, next.path);
  assert.equal((await readPackageCopyStatus(journal, card)).kind, 'draft');
  assert.equal((await status(revision)).kind, 'stale');
  const version = await server.execute('save-version', {revision:card.revision, fingerprint:card.revision});
  assert.equal(version.path, firstVersion);
  assert.equal(files.get(firstVersion), 'edited further');
  storage.workspace = workspace;
  await server.execute('replace-original', {confirmed:true, sourcePath:version.path, fingerprint:version.fingerprint, recordID:version.recordID});
  assert.equal(files.get(original), 'edited further');
  assert.equal(files.get(backupPath), 'original package');
});

test('a copy that is open here for editing stays the conversation\'s copy', async t => {
  const {files, server, copy, revision, storage} = await fixture(t);
  const before = [...files.keys()];
  storage.busy = async path => path === copy;
  storage.workspace = async () => ({modified:true, running:false, readOnly:false});
  for (const originalPath of [original, copy])
    assert.deepEqual(await server.execute('begin', {originalPath}), {originalPath:original, path:copy, revision});
  assert.deepEqual([...files.keys()], before);
});

test('a next copy whose reply was lost is settled, not doubled', async t => {
  const {files, runtime, server, copy, storage} = await fixture(t);
  const {busy, copy:write} = storage;
  storage.busy = async path => path === copy || busy(path);
  storage.copy = async (...args) => { await write(...args); throw Error('connection lost'); };
  const input = {originalPath:copy, operationId:'next'};
  const next = await server.execute('begin', input);
  storage.copy = write;
  assert.deepEqual(await runtime().execute('begin', {originalPath:next.path}), next);
  assert.deepEqual([...files.keys()].sort(), [original, copy, next.path].sort());
});

// The person accepted the file of the first turn and asked for more. Loginom's own Save As writes the next copy, so the
// open scenario keeps its references; the journal follows it, also when the reply to that save was lost.
for (const [name, settle] of [
  ['a confirmed save', async ({server, next}) => { await server.nextCopySaved(next, true); return server; }],
  ['a save whose reply was lost with the window', async ({runtime}) => runtime()],
]) test('work after a result goes on in the next copy and the result stays: ' + name, async t => {
  const {files, server, runtime, copy, journal, status, storage, revision} = await fixture(t);
  const result = files.get(copy), next = '/user/Продажи — правка агента 2.lgp';
  assert.equal(await server.nextCopy(copy), next);
  assert.equal(await server.nextCopy(next), next);
  files.set(next, 'work of the second turn');
  const after = await settle({server, runtime, next});
  assert.equal(await after.editAccess(next), 'draft');
  assert.equal(files.get(copy), result);
  assert.equal(files.get(original), 'original package');
  // The result opens here to be looked at, and no button of a card can change or delete it.
  assert.equal(await after.guard(copy), undefined);
  assert.equal(await after.editAccess(copy), 'blocked');
  assert.equal((await after.namedSource(copy)).path, next);
  assert.equal((await status(revision)).kind, 'stale');
  const {recordID} = JSON.parse(await readFile(journal, 'utf8')).versions[copy];
  await assert.rejects(after.execute('undo-save', {path:copy, recordID}), {code:'copy_changed'});
  assert.equal(files.get(copy), result);
  // The card of the second turn compares with the original as the first copy took it.
  const {workspace} = storage;
  storage.workspace = async path => path === next ? {modified:false, running:false, readOnly:false} : workspace(path);
  const card = await after.execute('review', {path:next});
  assert.deepEqual([card.originalPath, card.copyPath], [original, next]);
  assert.equal(await after.nextCopy(next), '/user/Продажи — правка агента 3.lgp');
});

test('a next copy that Loginom did not write leaves the conversation in its copy, whoever takes the name', async t => {
  for (const settle of [server => server.nextCopySaved('/user/Продажи — правка агента 2.lgp', false), (_, runtime) => runtime().editAccess(original)]) {
    const {files, server, runtime, copy} = await fixture(t);
    const next = await server.nextCopy(copy);
    await server.nextCopy(next);
    await settle(server, runtime);
    files.set(next, 'someone else');
    const after = runtime();
    assert.equal(await after.editAccess(copy), 'draft');
    assert.equal(await after.editAccess(next), 'blocked');
    assert.equal(await after.nextCopy(copy), '/user/Продажи — правка агента 3.lgp');
  }
});

test('a copy of an earlier conversation\'s copy takes the next number', async t => {
  const {files, server} = await fixture(t, {start:false});
  const earlier = '/user/Продажи — правка агента.lgp';
  files.set(earlier, 'edited earlier');
  const next = await server.execute('begin', {originalPath:earlier});
  assert.deepEqual([next.originalPath, next.path], [earlier, '/user/Продажи — правка агента 2.lgp']);
});

// D17(в), owner decision 3 (A19 №2/№4, B19 №2): a save of the agent copy under a new name was refused («Save requires
// the owned agent copy»). The copy is saved under a free name in the user's folder or the original's folder; the
// original, the open copy and its card stay as they are, the journal records the file, and no existing name is replaced.
test('D17 the agent copy is saved under a new free name and nothing existing is replaced', async t => {
  const {files, server, copy, revision, status, journal, review} = await fixture(t);
  const card = await status(revision);
  const operationId = randomUUID(), path = '/user/Квартальный отчёт.lgp';
  const saved = await server.execute('save-version', {path, operationId});
  assert.equal(saved.path, path);
  assert.equal(files.get(path), files.get(copy));
  assert.equal(files.get(original), 'original package');
  const state = JSON.parse(await readFile(journal, 'utf8'));
  assert.equal(state.versions[path].named, true);
  assert.equal(state.versions[path].original, original);
  assert.equal(state.copy.version, undefined);
  assert.deepEqual(await status(revision), card);
  assert.deepEqual(await server.execute('save-version', {path, operationId}), saved);
  // The saved file may be reopened in this conversation to check it; the original stays closed to it.
  assert.equal(await server.guard(path, {readOnly:true}), undefined);
  assert.equal(await server.guard(original, {readOnly:true}), copy);
  assert.equal(await server.guard(copy), copy);
  // An open copy with unsaved changes is saved in place first; nothing is written under the new name until then.
  await review(true);
  await assert.rejects(server.execute('save-version', {path:'/user/Новое имя.lgp', operationId:randomUUID()}), {code:'save_required'});
  assert.equal(files.has('/user/Новое имя.lgp'), false);
  await review(false);
  assert.equal((await server.execute('save-version', {path:'/user/Новое имя.lgp', operationId:randomUUID()})).path, '/user/Новое имя.lgp');
  files.set('/user/Занято.lgp', 'someone else');
  for (const taken of ['/user/квартальный ОТЧЁТ.lgp', original, copy, '/user/Занято.lgp'])
    await assert.rejects(server.execute('save-version', {path:taken, operationId:randomUUID()}), {code:'destination_exists'});
  assert.equal(files.get('/user/Занято.lgp'), 'someone else');
  for (const outside of ['/other/Отчёт.lgp', '/user/sub/Отчёт.lgp', '/user/Отчёт.txt'])
    await assert.rejects(server.execute('save-version', {path:outside, operationId:randomUUID()}), {code:'access_denied'});
});
