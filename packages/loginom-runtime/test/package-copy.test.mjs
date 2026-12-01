import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createHash, randomUUID } from 'node:crypto';
import { createPackageCopy, PackageCopyError } from '../client/lib/package-copy.mjs';
import { replacementFingerprint } from '../src/package-copy-source.mjs';
import { packageCopyStorage } from '../src/package-copy-storage.mjs';

const original = '/user/Продажи.lgp';
const backupPath = '/user/Продажи — до правки.lgp';
const firstVersion = '/user/Продажи — v2.lgp';
const edited = 'edited binary package';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'package-copy-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const files = new Map([[original, 'original package']]);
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
    GetFileInfo: path => files.has(path) ? {Size:Buffer.byteLength(files.get(path))} : null,
    OpenFile(path) {
      const stored = Buffer.from(files.get(path));
      let cursor = 0;
      return {ReadBuffer(buffer) {
        buffer.set(stored.subarray(cursor, cursor + buffer.length));
        cursor += buffer.length;
      }};
    },
    CopyFile(source, target, overwrite, recursive) {
      assert.equal(overwrite, false);
      assert.equal(recursive, false);
      if (files.has(target)) return false;
      files.set(target, files.get(source));
      return true;
    },
    MoveFile(part, target, overwrite) {
      assert.equal(overwrite, false);
      if (files.has(target)) throw Error('System error, (OS Code 17): File exists');
      files.set(target, files.get(part));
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
      argument, extra, location:browser, btoa,
      ReleaseObject: () => {},
      bg:{
        app:{Version:'7.4.2', Application:{FInstance:{FMainForm:form}}},
        TBGFileInfoAttributes:{fiaNormalFilesOnly:1},
        TBGFileOpenMode:{fomRead:0},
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
  const journal = join(directory, 'receipts.json');
  const runtime = () => createPackageCopy({
    file:journal, root:'/user', storage,
    record: async event => events.push(event),
    checkpoint: (...args) => save.checkpoint(...args),
    prepareSave: (...args) => save.prepareSave(...args),
  });
  const server = runtime();
  const {path:copy, revision} = await server.execute('begin', {originalPath:original});
  assert.equal(copy, '/user/Копии агента/Продажи — правка агента.lgp');
  assert.equal(files.get(copy), files.get(original));
  files.set(copy, edited);
  return {files, native, events, runtime, server, copy, revision, storage, save, journal};
}

test('save-version chooses v3, deduplicates calls and can undo only the owned version', async t => {
  const {files, server, runtime, copy} = await fixture(t);
  files.set('/user/Продажи — v1.lgp', 'v1');
  files.set(firstVersion, 'previous v2');
  const [result, duplicate] = await Promise.all([server.execute('save-version'), server.execute('save-version')]);
  assert.match(result.recordID, /^[0-9a-f]{64}$/);
  assert.deepEqual(result, {path:'/user/Продажи — v3.lgp', name:'Продажи — v3.lgp', recordID:result.recordID});
  assert.deepEqual(duplicate, result);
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

test('save-version skips a Cyrillic case variant on case-insensitive storage', async t => {
  const {files, native, server} = await fixture(t);
  const existing = '/user/ПРОДАЖИ — v2.lgp';
  files.set(existing, 'another owner’s version');
  const lookup = path => [...files.keys()].find(file => file.toLowerCase() === path.toLowerCase());
  native.FileExists = path => Boolean(lookup(path));
  native.GetFileInfo = path => lookup(path) ? {Size:Buffer.byteLength(files.get(lookup(path)))} : null;
  const open = native.OpenFile;
  native.OpenFile = path => open(lookup(path));
  const move = native.MoveFile;
  native.MoveFile = (part, target, overwrite) => move(part, lookup(target) ?? target, overwrite);
  const path = '/user/Продажи — v3.lgp';
  const version = await server.execute('save-version');
  assert.equal(version.path, path);
  assert.equal(version.name, 'Продажи — v3.lgp');
  assert.equal(files.get(existing), 'another owner’s version');
  assert.equal(files.get(path), edited);
  assert.equal(files.has(firstVersion), false);
});

test('replace requires confirmation and a separate backup, then restores its exact revision', async t => {
  const {copy, files, runtime, server} = await fixture(t);
  await assert.rejects(server.execute('replace-original', {confirmed:false}), {code:'access_denied'});
  assert.equal(files.has(backupPath), false);
  const result = {path:original, backupPath};
  assert.deepEqual(await server.execute('replace-original', {confirmed:true, sourcePath:copy}), result);
  assert.deepEqual(await runtime().execute('replace-original', {confirmed:true, sourcePath:copy}), result);
  assert.equal(files.get(original), edited);
  assert.equal(files.get(backupPath), 'original package');
  await assert.rejects(server.execute('restore-previous', {backupPath:original}), {code:'copy_missing'});
  assert.deepEqual(await runtime().execute('restore-previous', {backupPath}), {path:original});
  assert.equal(files.get(original), 'original package');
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

test('an interrupted discard resumes only the remaining sidecar after restart', async t => {
  const {files, native, runtime, server, copy, revision} = await fixture(t);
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
  await assert.rejects(reopened.execute('discard', {revision:'0'.repeat(64)}), {code:'copy_changed'});
  assert.equal(files.get(sidecar), 'owned previous copy');
  assert.deepEqual(await reopened.execute('discard', {revision}), {});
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
  const copy = native.CopyFile.bind(native);
  native.CopyFile = (...args) => {
    const copied = copy(...args);
    controller.abort();
    return copied;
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

test('a known storage denial has no effect and a later authorized save can proceed', async t => {
  const {files, native, runtime, server} = await fixture(t);
  const copy = native.CopyFile.bind(native);
  native.CopyFile = () => { throw Error('System error, (OS Code 13): Permission denied'); };
  await assert.rejects(server.execute('save-version'), {code:'access_denied'});
  assert.equal(files.has(firstVersion), false);
  native.CopyFile = copy;
  assert.equal((await runtime().execute('save-version')).path, firstVersion);
});

test('restore refuses to overwrite a later external save', async t => {
  const {copy, files, server} = await fixture(t);
  await server.execute('replace-original', {confirmed:true, sourcePath:copy});
  files.set(original, 'later manual changes');
  await assert.rejects(server.execute('restore-previous', {backupPath}), {code:'not_applied'});
  assert.equal(files.get(original), 'later manual changes');
  assert.equal(files.get(backupPath), 'original package');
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
  await server.execute('replace-original', {confirmed:true, sourcePath:second.path});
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

test('binary hashes are exact across chunks and oversized packages fail before publication', async t => {
  const {copy, files, native, server, storage} = await fixture(t);
  const payload = Buffer.alloc(2 * 1024 * 1024 + 37);
  for (let i = 0; i < payload.length; i++) payload[i] = i % 251;
  files.set(copy, payload);
  assert.equal(await storage.digest(copy), createHash('sha256').update(payload).digest('hex'));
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
  const {files, native, runtime, server, copy} = await fixture(t);
  const version = await server.execute('save-version');
  const remove = native.DeleteFile.bind(native);
  native.DeleteFile = () => { throw Error('Permission denied'); };
  await assert.rejects(server.execute('undo-save', version), {code:'state_check_required'});
  native.DeleteFile = remove;
  const restarted = runtime();
  await assert.rejects(restarted.execute('undo-save', {...version, recordID:'0'.repeat(64)}), {code:'copy_changed'});
  assert.equal([...files.keys()].filter(path => path.endsWith('.part')).length, 1);
  assert.deepEqual(await restarted.execute('undo-save', version), {});
  assert.equal(await restarted.guard(copy), copy);
  assert.equal(files.has(version.path), false);
  assert.equal([...files.keys()].some(path => path.endsWith('.part')), false);
});

test('retry after staged publication takes a fresh checkpoint without an extra version', async t => {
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
  await assert.rejects(restored.execute('save-version', {operationId:randomUUID()}), {code:'state_check_required'});
  assert.equal((await restored.execute('save-version', input)).path, firstVersion);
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
  assert.match(result.recordID, /^[0-9a-f]{64}$/);
  assert.deepEqual(result, {path:firstVersion, name:'Продажи — v2.lgp', recordID:result.recordID});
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
  const {files, storage, server, save, copy} = await fixture(t);
  const fingerprint = async () => replacementFingerprint({originalPath:original, copyPath:copy,
    originalHash:await storage.digest(original), copyHash:await storage.digest(copy)});
  const selection = {sourcePath:copy, confirmed:true, fingerprint:await fingerprint()};
  save.checkpoint = async path => files.set(path, 'new checkpoint');
  await assert.rejects(server.execute('replace-original', selection), {code:'not_applied'});
  selection.fingerprint = await fingerprint();
  files.set(original, 'external save');
  await assert.rejects(server.execute('replace-original', selection), {code:'not_applied'});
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


test('a staged backup is recovered and a rejected Save reuses its published backup', async t => {
  const {copy, files, native, runtime, server, save} = await fixture(t);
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
  native.MoveFile = move;
  const prepareSave = save.prepareSave;
  save.prepareSave = async () => async () => { throw Object.assign(new PackageCopyError('not_applied'), {noEffect:true}); };
  for (let attempt = 0; attempt < 2; attempt++)
    await assert.rejects(runtime().execute('replace-original', confirmation), {code:'not_applied'});
  assert.deepEqual([...files.keys()].filter(path => path.includes('до правки')), [backupPath]);
  assert.equal([...files.keys()].some(path => path.endsWith('.part')), false);
  assert.equal(files.get(backupPath), 'original package');
  save.prepareSave = prepareSave;
  assert.equal((await runtime().execute('replace-original', confirmation)).backupPath, backupPath);
  assert.equal(files.get(original), edited);
});

test('a published card keeps its original and version after a new draft starts', async t => {
  const {copy, files, storage, runtime, server} = await fixture(t);
  const version = await server.execute('save-version');
  const restarted = runtime();
  const active = await restarted.execute('begin', {originalPath:original});
  assert.notEqual(active.path, copy);
  files.set(active.path, 'new draft contents');
  const fingerprint = replacementFingerprint({originalPath:original, copyPath:version.path,
    originalHash:await storage.digest(original),copyHash:await storage.digest(version.path)});
  const selection = {sourcePath:version.path, confirmed:true, fingerprint};
  const replaced = await restarted.execute('replace-original', selection);
  assert.equal(files.get(original), edited);
  assert.equal(files.get(active.path), 'new draft contents');
  assert.equal(await restarted.guard(active.path), active.path);
  assert.deepEqual(await runtime().execute('replace-original', selection), replaced);
});

test('a card retry with its path and fingerprint completes a replacement interrupted before the backup', async t => {
  const {copy, files, native, runtime, server, storage} = await fixture(t);
  const fingerprint = replacementFingerprint({originalPath:original, copyPath:copy,
    originalHash:await storage.digest(original), copyHash:await storage.digest(copy)});
  const selection = {confirmed:true, sourcePath:copy, fingerprint};
  const move = native.MoveFile.bind(native);
  native.MoveFile = (part, to, overwrite) => {
    if (to === backupPath) throw Error('disconnected before publishing backup');
    return move(part, to, overwrite);
  };
  await assert.rejects(server.execute('replace-original', selection), {code:'state_check_required'});
  native.MoveFile = move;
  const restarted = runtime();
  const replaced = {path:original, backupPath};
  assert.deepEqual(await restarted.execute('replace-original', selection), replaced);
  assert.deepEqual(await runtime().execute('replace-original', selection), replaced);
  assert.deepEqual([...files.keys()].filter(path => path.includes('до правки')), [backupPath]);
  assert.equal([...files.keys()].some(path => path.endsWith('.part')), false);
  assert.equal(files.get(backupPath), 'original package');
  assert.equal(files.get(original), edited);
  const next = await restarted.execute('begin', {originalPath:original});
  assert.notEqual(next.path, copy);
  assert.equal(files.get(next.path), edited);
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
