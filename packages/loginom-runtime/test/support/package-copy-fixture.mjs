import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createPackageCopy } from '../../client/lib/package-copy.mjs';
import { readPackageCopyStatus } from '../../src/package-copy-source.mjs';
import { packageCopyStorage } from '../../src/package-copy-storage.mjs';

// The runtime's own copy actions over files in memory. The Host's tests use it too.

export const original = '/user/Продажи.lgp';
export const backupPath = '/user/Продажи — до правки.lgp';
export const firstVersion = '/user/Продажи — v2.lgp';
export const edited = 'edited binary package';
export const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50);
const fixtureBytes = value => typeof value === 'string' ? Buffer.concat([Buffer.from(value), end]) : value;
export const fixturePayload = value => {
  if (!Buffer.isBuffer(value)) return value;
  const marker = value.indexOf(end.subarray(0, 4));
  return marker >= 0 ? value.subarray(0, marker).toString() : value;
};

class FixtureFiles extends Map {
  get(path) { return fixturePayload(super.get(path)); }
  raw(path) { return super.get(path); }
  bytes(path) { return fixtureBytes(super.get(path)); }
}

export async function fixture(t, {originalBytes = 'original package', copyBytes = edited, start = true} = {}) {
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
