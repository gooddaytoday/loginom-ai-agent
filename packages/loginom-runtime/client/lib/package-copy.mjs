import { copyRecordID, copyRevision, legacyCopyTarget, packageCopySaveKey, pendingReplacement, readPackageCopyJournal, readPackageCopyStatus, replacementCard, replacementFingerprint } from '../../src/package-copy-source.mjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, open, rename } from 'node:fs/promises';
import { posix, dirname } from 'node:path';
import { awaitDeliveryStep } from './artifact-delivery-timeout.mjs';

export class PackageCopyError extends Error {
  constructor(code, data = {}) {
    super(code);
    this.code = code;
    this.data = data;
  }
}

const newCopyID = () => randomBytes(32).toString('hex');
const copyChanged = () => new PackageCopyError('copy_changed');
const draft = copy => ({originalPath:copy.original, path:copy.path, revision:copyRevision(copy)});
const activeDraft = copy => copy && !copy.discarded && !copy.replacement && !copy.version;
const missing = () => new PackageCopyError('copy_missing');
const uncertain = () => new PackageCopyError('state_check_required');
function rollbackFailure(error) {
  if (error instanceof PackageCopyError && error.code === 'rollback_path_occupied') throw error;
  throw uncertain();
}
const notApplied = () => new PackageCopyError('not_applied');
export const agentCopyAdvice = path => 'This conversation works on its agent copy '+path+'. Other packages, including the original, '
  +'are not opened here: continue in the copy with dock_prepare(intent:"open_package", package_path:"'+path
  +'"). The user saves the copy as a new version or replaces the original from the save card, or starts a new conversation.';
const abortBeforeDispatch = signal => {
  if (signal?.aborted) throw Object.assign(notApplied(), {noEffect:true});
};
const busy = path => new PackageCopyError('package_busy', {packagePath:path, kind:'other_loginom_session'});
const stage = path => posix.join(posix.dirname(path), '.agent-copy-' + randomUUID() + '.part');
const isStagedCopyWrite = action => action === 'begin' || action === 'save-version';
const isReplacement = action => action === 'replace-original' || action === 'restore-previous';
function replacementRetryKey(state, action, input) {
  const omitRecord = legacyCopyTarget(state, {action,...input});
  return createHash('sha256').update(JSON.stringify(['packageCopy', {action,...input}],
    (field, value) => omitRecord && field === 'recordID' ? undefined : value)).digest('hex');
}
function cleanupPath(part, id) {
  if (!/^package-copy-[a-f0-9-]{36}$/.test(id)) throw uncertain();
  // The journal's operation ID lets the next attempt find the same file after a lost reply.
  return posix.join(posix.dirname(part), '.' + id + '.rollback.part');
}
const revisionOf = (copy, originalHash, copyHash) =>
  replacementFingerprint({originalPath:copy.original, copyPath:copy.path, originalHash, copyHash, reviewID:copy.reviewID});
const versionSuffix = / — v\d+$/u;
const copySuffix = / — правка агента(?: \d+)?$/u;
// An attached package is stored as <sha256>-<number>-<name>. The person knows only the name and looks for it in Loginom.
const knownName = path => posix.basename(path).slice(0,-4).replace(/^[a-f0-9]{64}-\d+-(?=.)/, '');
const sidecar = path => path.slice(0,-4) + '.~lgp';
const snapshot = (...entries) => Object.fromEntries(entries);
const sameRecord = (path, record, recordID) => record && recordID === copyRecordID(path, record);
const isVerifiedFileVersion = version => typeof version?.hash === 'string' && typeof version.mtime === 'string'
  && Number.isSafeInteger(version.size) && version.size > 0;
const sameFileVersion = (expected, observed) => observed?.hash === expected.hash
  && observed.size === expected.size && observed.mtime === expected.mtime;
const sameBackup = (path, record, recordID) =>
  recordID === undefined ? record && !record.recordID : sameRecord(path, record, recordID);

export function packageCopyPath(path) {
  return typeof path === 'string' && path.length <= 1024 && /^\/(?:[^/\\\x00-\x1f]+\/)*[^/\\\x00-\x1f]+\.lgp$/i.test(path)
    && path.split('/').every(part => part !== '.' && part !== '..');
}

// D17(в), owner decision 3: the agent may save its own copy under a new name in the user's folder (the folder itself or
// the original's folder, which both exist). The name must be free: not a file, not the original, the copy or a recorded
// version or backup.
export function namedCopySavePath(path, root, original) {
  const folder = packageCopyPath(path) && posix.dirname(path);
  return !!folder && (folder === root || original !== undefined && folder === posix.dirname(original)) && path.startsWith(root + '/');
}

export function packageVersionPath(path) {
  return packageCopyPath(path) && versionSuffix.test(path.slice(0, -4));
}

export function createPackageCopy({ file, root, storage, checkpoint, record }) {
  let tail = Promise.resolve();
  function enqueue(run) {
    const result = tail.then(run);
    tail = result.catch(() => {});
    return result;
  }
  const read = () => readPackageCopyJournal(file);
  async function persist(state) {
    await mkdir(dirname(file), {recursive:true, mode:0o700});
    const temporary = file + '.' + randomUUID() + '.tmp';
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(JSON.stringify(state));
      await handle.sync();
    } finally { await handle.close(); }
    await rename(temporary, file);
    if (process.platform !== 'win32') {
      const directory = await open(dirname(file), 'r');
      try { await directory.sync(); } finally { await directory.close(); }
    }
  }
  async function exact(path, expected) {
    const hash = await storage.digest(path);
    if (!hash) throw missing();
    if (expected && expected !== hash) throw notApplied();
    return hash;
  }
  const changedCheckedSource = path => new PackageCopyError('checked_source_changed', {
    packagePath:path,
  });
  async function checkSource(path, expected) {
    if (expected !== undefined && await storage.digest(path) !== expected) throw changedCheckedSource(path);
  }
  async function unlocked(path) {
    if (!await storage.busy(path)) return;
    if (await storage.workspace(path)) throw new PackageCopyError('package_busy', {packagePath:path, kind:'read_only', lockMarker:'unknown'});
    throw busy(path);
  }
  // Another session holds the file: open here it is for reading only, not open here it is locked.
  async function heldElsewhere(path) {
    const open = await storage.workspace(path);
    return open ? open.readOnly === true : storage.busy(path);
  }
  async function nextPath(directory, makeName, start, reserved = []) {
    const nameKey = name => name.normalize('NFC').toLowerCase();
    // D41: a path that an unresolved write record still holds is taken even when its file is gone; a copy on such a
    // path had every write refused as uncertain.
    const names = new Set([...await storage.names(directory),
      ...reserved.filter(path => typeof path === 'string' && posix.dirname(path) === directory).map(path => posix.basename(path))].map(nameKey));
    // A free name can still be locked: Loginom keeps the lock of a deleted package's session for a while, and a new
    // file under that name would open for reading only.
    for (let n = start, locked = 0; n < start + names.size + locked + 1 && locked < 20; n++) {
      const path = posix.join(directory, makeName(n));
      if (!packageCopyPath(path)) throw new PackageCopyError('access_denied');
      if (names.has(nameKey(posix.basename(path)))) continue;
      if (!await storage.busy(path)) return path;
      locked++;
    }
    throw notApplied();
  }
  // Owner decision copy-next-to-original: a copy beside its original keeps the package's relative file paths valid.
  // A shared /common package cannot be written beside; its copy goes to the user's private drafts.
  const drafts = root + '/Копии агента';
  const copyDirectory = original => original.startsWith('/common/') ? drafts : posix.dirname(original);
  const nextCopyPath = (original, reserved) => nextPath(copyDirectory(original),
    n => knownName(original).replace(copySuffix, '') + ' — правка агента' + (n === 1 ? '' : ' ' + n) + '.lgp', 1, reserved);
  // The conversation's copy is the next file now. The one before stays as the result it holds: it opens here for reading.
  async function moveTo(path, state) {
    const {original, baseline, path:result} = state.copy;
    const next = {...state, copy:{original, path, revision:newCopyID(), baseline, reviewID:newCopyID()},
      versions:{...state.versions, [result]:{hash:await storage.digest(result), original, named:true, recordID:newCopyID()}}};
    await persist(next);
    return next;
  }
  const event = (pending, phase, details) => record({phase, operation_id:pending.id,
    action:pending.action, paths:pending.paths, ...details});
  async function rollbackStagedWrite(state, {writeID, requireStage = true} = {}) {
    const {pending, ...previous} = state;
    const [source, target, part] = pending.paths;
    const hash = pending.after[target];
    if (!pending.before[source] || !hash || pending.before[target] !== null || pending.before[part] !== null
        || pending.after[part] !== null || !packageCopyPath(target) || posix.dirname(part) !== posix.dirname(target)
        || !/^\.agent-copy-[a-f0-9-]{36}\.part$/.test(posix.basename(part))) throw uncertain();

    const tombstone = cleanupPath(part, pending.id);
    const verifiedPart = pending.unpublishedPartHash;
    // The capture may have committed even if MoveFile never replied.
    const movedHash = await storage.reconcileCapturedStage(part, verifiedPart ?? hash, tombstone);
    if (movedHash !== null && await storage.exists(part)) throw uncertain();
    const stagedHash = movedHash ?? await storage.digest(part);
    if (requireStage && stagedHash === null && !verifiedPart) return;
    const targetHash = await storage.digest(target);
    if (requireStage && stagedHash === null && targetHash === hash) return;
    const version = pending.action === 'save-version' && pending.next.versions?.[target];
    const marked = version?.recordID && version.hash === hash && version.sourceHash === pending.before[source];
    const canSettle = value => value === null || (marked && (stagedHash || verifiedPart) && value !== hash);
    if (!canSettle(targetHash)) throw uncertain();
    if (stagedHash !== null) {
      if (verifiedPart && stagedHash !== verifiedPart) throw uncertain();
      if (stagedHash !== hash && !verifiedPart) {
        if (!marked) throw uncertain();
        // A short write within a chunk can be proved from the original draft if it is still intact.
        if (!pending.publicationPrefixes?.includes(stagedHash) && !await storage.matchesPublicationPrefix({
          part, partHash:stagedHash, source, sourceHash:version.sourceHash, recordID:version.recordID, hash,
        }).catch(() => false)) throw uncertain();
      }
      // Retain the proof if removal succeeds but its reply or the next journal write is lost.
      if (!verifiedPart) await persist({...state, pending:{...pending, unpublishedPartHash:stagedHash}});
      await storage.removeStagedCopy(part, stagedHash, tombstone);
    }
    if (!canSettle(await storage.digest(target))) throw uncertain();
    await event(pending, 'package_copy_not_applied', stagedHash || verifiedPart ? {reason:'staging_rolled_back'} : undefined);
    const settled = writeID ? {...previous, lastRolledBackWrite:writeID} : previous;
    await persist(settled);
    return settled;
  }
  async function recoverReplacement(state, observed) {
    const {pending, ...previous} = state;
    const {fileReplacement, before, after, id, action} = pending;
    const {path, backupPath, displaced, tombstone} = fileReplacement;
    let recovery = pending.recovery;
    if (!recovery) {
      // The displaced path belongs to this admission. A different hash here is
      // the newer original captured by MoveFile, so it takes precedence over the backup.
      const from = observed[displaced] !== null ? displaced
        : observed[tombstone] === before[path] ? tombstone
        : observed[backupPath] === after[backupPath] ? backupPath : undefined;
      if (!from) throw uncertain();
      recovery = {from, hash:observed[from]};
      pending.recovery = recovery;
      // If the recovery move itself loses its reply, verify that same hash on retry.
      await persist({...previous, pending});
    }
    await storage.recoverReplacement(fileReplacement, recovery, after[path]);
    const backupVerified = await storage.digest(backupPath) === after[backupPath];
    const restored = action === 'restore-previous' && recovery.hash === after[path] && backupVerified;
    const settled = restored ? pending.next : previous;
    if (action === 'replace-original' && backupVerified && recovery.hash === before[path])
      settled.preparedBackups = {...previous.preparedBackups, [path]:{path:backupPath, hash:before[path]}};
    const receipt = {id, action, path, hash:recovery.hash, review:pending.review ?? previous.backups?.[backupPath]?.review,
      retryKey:replacementRetryKey(state, action, pending.input),
      outcome:restored ? 'applied' : 'rolled_back', conflict:!restored && recovery.hash !== before[path]};
    settled.lastReplacementRecovery = receipt;
    await event(pending, restored ? 'package_copy_reconciled' : 'package_copy_not_applied',
      {reason:'original_recovered', sha256:recovery.hash});
    await persist(settled);
    return settled;
  }
  async function reconcile(state, retry, signal, autoRollback = true) {
    const {pending, ...previous} = state;
    if (!pending) {
      const next = state.copy?.next;
      if (!next) return state;
      // The save into the next copy ended without a reply; the name was free before it, so the file tells how.
      if (await storage.digest(next) !== null) return moveTo(next, state);
      const settled = {...state, copy:{...state.copy, next:undefined}};
      await persist(settled);
      return settled;
    }
    if (!pending.before) throw uncertain();
    const fileReplacement = pending.fileReplacement;
    if (retry?.action === pending.action) {
      const {path, backupPath, sourcePath, fingerprint, recordID, confirmed} = retry.input;
      if (pending.action === 'undo-save' && (path !== pending.paths[0] || !previous.versions[path]?.sourceHash ||
          !sameRecord(path, previous.versions[path], recordID))) throw uncertain();
      if (pending.action === 'restore-previous' &&
          (backupPath !== (fileReplacement ?? pending.nativeSave)?.backupPath || !sameBackup(backupPath, previous.backups[backupPath], recordID)))
        throw uncertain();
      if (pending.action === 'replace-original') {
        const selection = pendingReplacement(state);
        if (!selection || (recordID && !previous.versions[sourcePath]?.sourceHash) ||
            confirmed !== true || sourcePath !== selection.sourcePath ||
            fingerprint !== selection.fingerprint || recordID !== selection.recordID) throw uncertain();
      }
    }
    // Recover the captured file before any snapshot can read a competing file at the original name.
    if (autoRollback && !signal?.aborted && isStagedCopyWrite(pending.action)) {
      const rolledBack = await rollbackStagedWrite(state).catch(rollbackFailure);
      if (rolledBack) return rolledBack;
    }
    if (fileReplacement && autoRollback && !signal?.aborted) {
      const {path, backupPath, displaced, tombstone} = fileReplacement;
      if (pending.recovery || !await storage.exists(path)) {
        // Repair the original even when the version being installed has changed or disappeared.
        const observed = {};
        if (!pending.recovery) for (const file of [displaced, tombstone, backupPath]) observed[file] = await storage.digest(file);
        return recoverReplacement(state, observed).catch(rollbackFailure);
      }
    }
    const backupStage = pending.nativeSave && !pending.nativeSave.restore && pending.backupOnly;
    const part = fileReplacement?.backupPart ?? (isStagedCopyWrite(pending.action) || backupStage ? pending.paths.at(-1) : undefined);
    const paths = Object.keys(pending.before);
    const tombstone = part && cleanupPath(part, pending.id);
    if (tombstone) paths.push(tombstone);
    let observed;
    try {
      observed = snapshot(...await Promise.all(paths.map(async path => [path, await storage.digest(path)])));
    } catch { throw uncertain(); }
    const matches = expected => expected && Object.entries(expected).every(([path, hash]) => observed[path] === hash);
    const stagingSettled = !tombstone || observed[tombstone] === null;
    // A surviving verified Save receipt binds the exact serialized target hash.
    // An unverified Save As can only be certified if both file hashes match.
    const verification = pending.nativeSave;
    const applied = stagingSettled && matches(pending.after) && (!verification || pending.verifiedHash
      || observed[verification.path] !== pending.before[verification.path]);
    // A competing save detected before capture can change only the original.
    // All staged paths must still be empty before clearing the admission.
    const currentOriginal = fileReplacement && observed[fileReplacement.path];
    const originalUncaptured = currentOriginal && {[fileReplacement.path]:currentOriginal};
    const before = stagingSettled && matches({...pending.before, ...originalUncaptured});
    const backupOnly = stagingSettled && pending.backupOnly && matches({...pending.backupOnly, ...originalUncaptured});
    if (!applied && (!before && !backupOnly || pending.closesDraft)) {
      if (retry?.action !== pending.action || signal?.aborted ||
          pending.review && ['discard', 'save-version'].includes(pending.action) && retry.input.revision !== pending.review ||
          pending.action === 'save-version' && pending.input?.operationId !== retry.input.operationId)
        throw uncertain();
      if (fileReplacement) {
        try { await writeReplacement(pending, signal, true); }
        catch (error) {
          const settled = await reconcile(state, undefined, signal, false).catch(rollbackFailure);
          if (settled === pending.next) return settled;
          throw error instanceof PackageCopyError && error.code !== 'state_check_required' ? error : notApplied();
        }
        return reconcile(state);
      }
      if (pending.action === 'discard' || pending.action === 'undo-save') {
        const path = pending.paths[0];
        const discarding = pending.action === 'discard';
        if (discarding) {
          if (previous.copy?.path !== path || retry.input.revision !== (pending.review ?? copyRevision(previous.copy))) throw copyChanged();
        } else {
          const version = previous.versions[path];
          if (retry.input.path !== path || !version || retry.input.recordID !== copyRecordID(path, version)) throw copyChanged();
        }
        const paths = discarding ? [path, sidecar(path)] : [path];
        const files = paths.filter(path => Object.hasOwn(pending.before, path)).map(path => {
          // The deletion journal pairs each owned path with its staging path.
          const part = pending.paths[pending.paths.indexOf(path) + 1];
          return {path, part, hash:pending.before[path]};
        });
        if (files.length * 2 !== pending.paths.length || !files.every(({path, part, hash}) =>
          hash && pending.before[part] === null && pending.after[path] === null && pending.after[part] === null
          && (observed[path] === null && [null, hash].includes(observed[part])
            || observed[path] === hash && observed[part] === null))) throw uncertain();
        if (pending.closesDraft) await closeDraft(previous.copy.path, !pending.review).catch(() => { throw uncertain(); });
        for (const {path, part, hash} of files) {
          if (observed[path] === null && observed[part] === null) continue;
          await storage.remove(path, hash, part, {resume:true}).catch(() => { throw uncertain(); });
        }
        return reconcile(state);
      }
      if (backupStage) {
        const hash = pending.before[pending.nativeSave.path];
        if (!hash || pending.before[part] !== null || (observed[part] ?? observed[tombstone]) !== hash
            || !matches({...pending.before, [part]:observed[part]})) throw uncertain();
        await storage.removeStagedCopy(part, hash, tombstone).catch(() => { throw uncertain(); });
        return reconcile(state);
      }
      if (!isStagedCopyWrite(pending.action)
          || pending.action === 'begin' && ![pending.next.copy.original, previous.copy?.path].includes(retry.input.originalPath)) throw uncertain();
      return rollbackStagedWrite(state, {requireStage:false}).catch(rollbackFailure);
    }
    const next = applied ? pending.next : previous;
    if (!applied && backupOnly) {
      const {path, backupPath} = fileReplacement ?? pending.nativeSave;
      next.preparedBackups = {...previous.preparedBackups, [path]:{path:backupPath, hash:pending.before[path]}};
    }
    await event(pending, applied ? 'package_copy_reconciled' : 'package_copy_not_applied');
    await persist(next);
    return next;
  }
  async function closeDraft(path, discard) {
    await storage.close(path, discard);
    try { await unlocked(path); }
    catch { throw uncertain(); }
  }
  async function writeReplacement(pending, signal, resume = false) {
    const {fileReplacement, before, after, id} = pending;
    const {path, source, backupPath, backupPart} = fileReplacement;
    if (backupPart && (!resume || await storage.digest(backupPath) === null)) {
      const tombstone = cleanupPath(backupPart, id);
      if (resume && (await storage.exists(backupPart) || await storage.exists(tombstone)))
        await storage.removeStagedCopy(backupPart, before[path], tombstone);
      await storage.copy(path, backupPath, before[path], backupPart, tombstone, signal);
    }
    try {
      await exact(backupPath, after[backupPath]);
      await storage.replaceFile(fileReplacement, before[source], before[path], signal);
      await exact(path, after[path]);
    } catch (error) {
      // Reconcile any published backup or captured original before settling a refusal.
      if (error instanceof PackageCopyError) error.noEffect = false;
      throw error;
    }
  }
  async function transaction(state, action, {before, after, next, backupOnly, fileReplacement, closesDraft, review, replacement, input, result, publicationPrefixes}, run, signal) {
    abortBeforeDispatch(signal);
    const pending = {id:'package-copy-' + randomUUID(), action, paths:Object.keys(before), before, after, next, backupOnly, fileReplacement, closesDraft, review, replacement,
      input, result, publicationPrefixes};
    await persist({...state, pending});
    try {
      await event(pending, 'package_copy_admitted');
      abortBeforeDispatch(signal);
      if (fileReplacement) await writeReplacement(pending, signal);
      else await run(pending.id);
      await event(pending, 'package_copy_verified');
      await persist(next);
    } catch (error) {
      if (error instanceof PackageCopyError && error.noEffect === true) {
        await event(pending, 'package_copy_not_applied', {code:error.code});
        await persist(state);
        throw error;
      }
      const settled = await reconcile({...state, pending}, undefined, signal, false).catch(() => { throw uncertain(); });
      if (settled === next) return;
      throw error instanceof PackageCopyError && error.code !== 'state_check_required' ? error : notApplied();
    }
  }
  // reservedPaths stays out of input: it changes with other writes and must not alter an exact retry or the journal.
  async function run(action, input = {}, signal, beginWriteID, onFileChanged, reservedPaths = [], attempt = 1) {
    abortBeforeDispatch(signal);
    let journal = await read();
    if (action === 'check-save') {
      if (journal.pending?.fileReplacement) journal = await reconcile(journal, undefined, signal);
      const {pending} = journal;
      if (pending && (pending.action !== 'save-version' || pending.review !== input.revision ||
          pending.input?.fingerprint !== input.fingerprint || journal.copy?.path !== input.copyPath)) throw copyChanged();
      const settled = await reconcile(journal, {action:'save-version', input}, signal);
      const status = await readPackageCopyStatus(file, input);
      if (status.kind === 'saved') {
        const version = settled.versions[status.path];
        if ((version?.saveFingerprint !== undefined && version.saveFingerprint !== input.fingerprint) ||
            await storage.digest(status.path) !== version?.hash) throw copyChanged();
        return status;
      }
      if (status.kind === 'draft') return status;
      throw copyChanged();
    }
    // The optional review on a Save reply has no budget to reconcile other writes.
    const state = action === 'review' && input.deadlineAt !== undefined ? journal : await reconcile(journal, {action, input}, signal);
    const recovery = state.lastReplacementRecovery;
    if (recovery?.conflict && recovery.action === action && recovery.retryKey === replacementRetryKey(state, action, input))
      throw new PackageCopyError('original_recovered');
    const operationId = action === 'save-version' ? input.operationId : undefined;
    if (operationId && state.saveVersionResults && Object.hasOwn(state.saveVersionResults, operationId))
      return state.saveVersionResults[operationId];
    // An exact retry of a write that reconciliation proved applied returns that write's own result,
    // even if the draft changed since.
    const settled = journal.pending;
    if (settled?.result && state === settled.next && settled.action === action) {
      if (settled.fileReplacement && settled.before[settled.result.path] !== settled.after[settled.result.path])
        onFileChanged?.(settled.result.path);
      if (action === 'replace-original') {
        const {backupPath} = settled.result;
        return {...settled.result, recordID:copyRecordID(backupPath, state.backups[backupPath])};
      }
      if (JSON.stringify(settled.input) === JSON.stringify(input)) {
        if (action === 'begin') await checkSource(input.originalPath, input.checkedSHA256);
        if (action === 'save-version' && settled.review) {
          const {path} = settled.result;
          return {...settled.result, recordID:copyRecordID(path, state.versions[path])};
        }
        if (action !== 'discard' && action !== 'undo-save') return settled.result;
      }
    }
    const copy = state.copy;
    if (action === 'discard' && copy?.discarded) {
      if (input.revision !== copy.discardedReview && input.revision !== copyRevision(copy)) throw copyChanged();
      return {};
    }
    abortBeforeDispatch(signal);
    if (action === 'begin') {
      const requested = input.originalPath;
      const own = activeDraft(copy) ? copy : undefined;
      if (requested !== own?.path && (!packageCopyPath(requested) || requested.startsWith(drafts + '/')
          || !(requested.startsWith(root + '/') || requested.startsWith('/common/'))))
        throw new PackageCopyError('access_denied');
      const expected = input.checkedSHA256;
      await checkSource(requested, expected);
      if (own) {
        if (![own.original, own.path].includes(requested)) throw Object.assign(notApplied(), {message:agentCopyAdvice(own.path)});
        if (expected !== undefined && own.baseline !== expected) throw changedCheckedSource(requested);
        await exact(own.path);
        if (!await heldElsewhere(own.path)) return draft(own);
      }
      // After a lost connection Loginom keeps the conversation's own copy for its earlier session. The next copy is
      // made from it, with everything saved there, and stays a copy of the same original.
      const original = own?.original ?? requested;
      const source = own?.path ?? original;
      const hash = own ? await exact(source) : expected ?? await exact(source);
      const path = await nextCopyPath(original, Array.isArray(reservedPaths) ? reservedPaths : []);
      const part = stage(path);
      const nextCopy = {original, path, revision:newCopyID(), baseline:own ? own.baseline : hash, reviewID:newCopyID(),
        ...(beginWriteID && {beginWriteID})};
      const result = draft(nextCopy);
      await storage.ensureDirectory(copyDirectory(original));
      try {
        await transaction(state, action, {
          before:snapshot([source, hash], [path, null], [part, null]), after:snapshot([path, hash], [part, null]),
          next:{...state, copy:nextCopy, versions:copy?.version && state.versions[copy.version]
            ? {...state.versions, [copy.version]:{...state.versions[copy.version], original:copy.original}}
            : state.versions},
          input, result,
        }, id => storage.copy(source, path, hash, part, cleanupPath(part, id), signal), signal);
      } catch (error) {
        // Another conversation took this name after the listing. Nothing was written: choose again, a few times.
        if (!(error instanceof PackageCopyError) || error.code !== 'path_exists' || attempt >= 6) throw error;
        return run(action, input, signal, beginWriteID, onFileChanged, reservedPaths, attempt + 1);
      }
      return result;
    }
    if (action === 'open') {
      const path = input.path;
      if (!copy || !(path === copy.original || (!copy.discarded && path === copy.path)
        || (Object.hasOwn(state.versions,path) && !state.versions[path].undone))) throw missing();
      await exact(path);
      return {path};
    }
    if (action === 'review') {
      // A lost journal write after a save into the next copy leaves that save unsettled too.
      if (state.pending || copy?.next === input.path) return {skipped:'busy'};
      if (copy?.path !== input.path || copy.discarded || copy.replacement) return {skipped:'closed'};
      const {deadlineAt} = input;
      const withinBudget = () => !signal?.aborted && Date.now() < (deadlineAt ?? Infinity);
      const readWithinBudget = async read => {
        if (withinBudget()) {
          const pending = Promise.resolve(read());
          if (await awaitDeliveryStep(pending, deadlineAt, Date.now) && withinBudget()) return pending;
        }
        throw new PackageCopyError('deadline');
      };
      const limit = 2 * 1024 * 1024;
      const original = await readWithinBudget(() => storage.read(copy.original, limit));
      if (!original) return {skipped:'original_missing'};
      if (original.hash !== copy.baseline) return {skipped:'original_changed'};
      const modified = await readWithinBudget(() => storage.read(copy.path, limit));
      if (!modified) return {skipped:'copy_missing'};
      const open = await readWithinBudget(() => storage.workspace(copy.path));
      if (!open) throw uncertain();
      // Checked before equality: unsaved changes are changes, though the files are still equal.
      if (open.modified !== false) return {skipped:'copy_unsaved'};
      if (original.hash === modified.hash) return {skipped:'unchanged'};
      let revision = revisionOf(copy, original.hash, modified.hash);
      // Undo returns the existing card to draft. It still owns the comparison
      // and the actions for these unchanged files.
      if (copy.review === revision && Object.values(state.versions).some(version => version.undone && version.review === revision))
        return {cardKept:true};
      if (copy.review !== revision) {
        const reviewed = {...copy, reviewID:newCopyID()};
        revision = revisionOf(reviewed, original.hash, modified.hash);
        await persist({...state, copy:{...reviewed, review:revision}});
      }
      return {
        originalPath:copy.original, copyPath:copy.path,
        revision, original:original.data, copy:modified.data,
        originalHash:original.hash, copyHash:modified.hash,
      };
    }
    if (action === 'undo-save') {
      const path = input.path;
      const version = Object.hasOwn(state.versions, path) && state.versions[path];
      if (!version) throw missing();
      if (!sameRecord(path, version, input.recordID)) throw copyChanged();
      if (version.undone) return {};
      if (!version.sourceHash || await exact(path) !== version.hash) throw copyChanged();
      await storage.close(path, false);
      await unlocked(path);
      const hash = await exact(path, version.hash);
      const part = stage(path);
      const next = structuredClone(state);
      next.versions[path].undone = true;
      if (copy?.version === path) delete next.copy.version;
      await transaction(state, action, {
        before:snapshot([path, hash], [part, null]), after:snapshot([path, null], [part, null]), next, input, result:{},
      }, () => storage.remove(path, hash, part), signal);
      onFileChanged?.(path);
      return {};
    }
    if (action === 'restore-previous') {
      const backupPath = input.backupPath;
      const backup = Object.hasOwn(state.backups, backupPath) && state.backups[backupPath];
      if (!backup) throw missing();
      if (!sameBackup(backupPath, backup, input.recordID)) throw copyChanged();
      const path = backup.original;
      if (backup.restored) return {path};
      const next = structuredClone(state);
      next.backups[backupPath].restored = true;
      await replace({path, source:backupPath, sourceHash:backup.hash, previous:backup.replacementHash, backupPath, next, restore:true,
        result:{path}});
      return {path};
    }
    if (!copy) throw missing();
    const discarding = action === 'discard';
    const bound = input.revision !== undefined && (action === 'save-version' || discarding && input.revision === copy.review);
    if (discarding && !bound && input.revision !== copyRevision(copy)) throw copyChanged();
    if ((discarding || action === 'save-version') && input.fingerprint && (!bound || input.revision !== copy.review))
      throw copyChanged();
    const reviewedHash = bound ? await exact(copy.path) : undefined;
    const originalHash = bound ? await exact(copy.original) : undefined;
    if (bound && (copy.discarded || copy.replacement || revisionOf(copy,originalHash,reviewedHash) !== (input.fingerprint ?? input.revision)
        || (await storage.workspace(copy.path))?.modified === true)) throw copyChanged();
    if (discarding) {
      const open = await storage.workspace(copy.path);
      if (open?.running) throw notApplied();
      if (!open) await unlocked(copy.path);
      const files = [[copy.path, await exact(copy.path, reviewedHash)], [sidecar(copy.path), await storage.digest(sidecar(copy.path))]]
        .filter(([,hash]) => hash !== null).map(([path, hash]) => ({path, hash, part:stage(path)}));
      await transaction(state, action, {
        before:snapshot(...files.flatMap(({path, hash, part}) => [[path, hash], [part, null]])),
        after:snapshot(...files.flatMap(({path, part}) => [[path, null], [part, null]])),
        next:{...state, copy:{...copy, discarded:true, discardedReview:bound ? input.revision : undefined}},
        closesDraft:!!open, review:bound ? input.revision : undefined, input, result:{},
      }, async () => {
        if (open) await closeDraft(copy.path, !bound);
        for (const {path, hash, part} of files) {
          try { await storage.remove(path, hash, part); }
          catch (error) { if (open || path !== copy.path) throw uncertain(); throw error; }
        }
      }, signal);
      if (files.some(file => file.path === copy.path)) onFileChanged?.(copy.path);
      return {};
    }
    if (action === 'save-version') {
      if (copy.discarded || copy.replacement) throw missing();
      const named = input.path !== undefined;
      if (named) {
        const key = path => path.normalize('NFC').toLowerCase();
        const taken = [copy.original, copy.path, ...Object.keys(state.versions), ...Object.keys(state.backups)].map(key);
        if (bound || !namedCopySavePath(input.path, root, copy.original)) throw new PackageCopyError('access_denied');
        if (taken.includes(key(input.path)) || await storage.digest(input.path) !== null)
          throw new PackageCopyError('destination_exists', {path:input.path});
        // The agent's own Save call is running, so it cannot save the open copy again here: the copy must be saved.
        const open = await storage.workspace(copy.path);
        if (open && open.modified !== false) throw new PackageCopyError('save_required', {path:copy.path});
      }
      await exact(copy.path);
      if (!bound && !named) await checkpoint(copy.path, signal);
      abortBeforeDispatch(signal);
      const sourceHash = await exact(copy.path, reviewedHash);
      const withResult = (next, result) => operationId
        ? {...next, saveVersionResults:{...next.saveVersionResults, [operationId]:result}}
        : next;
      const version = !named && copy.version && state.versions[copy.version];
      if (version && (!bound || version.review === input.revision) && version.sourceHash === sourceHash &&
          await storage.digest(copy.version) === version.hash) {
        const {fingerprint} = version;
        const result = {path:copy.version, name:posix.basename(copy.version), recordID:copyRecordID(copy.version, version),
          ...(fingerprint && {fingerprint})};
        if (operationId) await persist(withResult(state, result));
        return result;
      }
      const stem = knownName(copy.original).replace(versionSuffix, '');
      const path = named ? input.path : await nextPath(posix.dirname(copy.original), n => stem + ' — v' + n + '.lgp', 2);
      const part = stage(path);
      const recordID = newCopyID();
      const publication = await storage.preparePublication(copy.path, sourceHash, recordID);
      const {hash} = publication;
      const fingerprint = bound
        ? replacementFingerprint({originalPath:copy.original,copyPath:path,originalHash,copyHash:hash}) : undefined;
      const result = {path, name:posix.basename(path), recordID, ...(fingerprint && {fingerprint})};
      await transaction(state, action, {
        before:snapshot([copy.path, sourceHash], [path, null], [part, null]), after:snapshot([path, hash], [part, null]),
        // A named save keeps the copy and its card as they are; it only records the new file.
        next:withResult({...state, versions:{...state.versions, [path]:{hash,sourceHash,original:copy.original,
          fingerprint,review:input.revision,recordID,saveFingerprint:input.fingerprint,...(named && {named:true})}},
          copy:named ? copy : {...copy, version:path}}, result),
        review:input.revision, input, result, publicationPrefixes:publication.prefixHashes,
      }, id => publication.publish(path, part, cleanupPath(part, id), signal), signal);
      onFileChanged?.(path);
      return result;
    }
    if (action !== 'replace-original' || input.confirmed !== true) throw new PackageCopyError('access_denied');
    const card = replacementCard(state, input.sourcePath);
    if (!card || card.sourcePath !== input.sourcePath) throw input.fingerprint ? copyChanged() : notApplied();
    const {sourcePath:source, originalPath:path, version} = card;
    if ((version && !version.sourceHash) || input.recordID !== (version ? copyRecordID(source, version) : undefined))
      throw copyChanged();
    const activeCard = version ? copy.version === source : copy.path === source;
    const replaced = version?.replacement ?? (activeCard ? copy.replacement : undefined);
    const replacedFrom = version?.replacedFrom ?? (activeCard ? copy.replacedFrom : undefined);
    if (replaced) {
      const backup = state.backups[replaced.backupPath];
      const replacedHash = backup?.replacementHash;
      if (!replacedHash) throw uncertain();
      if (replaced.recordID !== backup.recordID) throw copyChanged();
      if (replacedFrom) {
        if (replacedFrom.path !== source
            || (input.fingerprint && input.fingerprint !== replacedFrom.fingerprint)) throw notApplied();
      } else if (input.fingerprint || await storage.digest(source) !== replacedHash) {
        throw notApplied();
      }
      await exact(path, replacedHash);
      return {...replaced, recordID:copyRecordID(replaced.backupPath, backup)};
    }
    if (!version) {
      await exact(source);
      if (input.fingerprint && (await storage.workspace(source))?.modified) throw copyChanged();
      await checkpoint(source, signal, Boolean(input.fingerprint));
    }
    const sourceHash = await exact(source);
    if (version && sourceHash !== version.hash) throw copyChanged();
    const previous = await exact(path);
    const fingerprint = version
      ? replacementFingerprint({originalPath:path, copyPath:source, originalHash:previous, copyHash:sourceHash})
      : revisionOf(copy, previous, sourceHash);
    if (input.fingerprint && input.fingerprint !== fingerprint) throw copyChanged();
    const stem = posix.basename(path).slice(0,-4) + ' — до правки';
    const prepared = state.preparedBackups?.[path];
    const reuseBackup = prepared?.hash === previous && await storage.digest(prepared.path) === previous;
    const backupPath = reuseBackup ? prepared.path
      : await nextPath(posix.dirname(path), n => stem + (n === 1 ? '' : ' ' + n) + '.lgp', 1);
    const recordID = newCopyID();
    const output = {path, backupPath, recordID};
    const review = version ? version.review : input.fingerprint && (copy.review ?? input.fingerprint);
    const confirmation = {replacement:output, replacedFrom:{path:source, fingerprint}};
    const next = {...state,
      backups:{...state.backups, [backupPath]:{original:path, hash:previous, replacementHash:sourceHash, review, recordID}},
      ...(version && {versions:{...state.versions,[source]:{...version,...confirmation}}}),
      ...(activeCard && {copy:{...copy,...confirmation}}),
      preparedBackups:{...state.preparedBackups},
    };
    delete next.preparedBackups[path];
    const replacement = {sourcePath:source, fingerprint:input.fingerprint, ...(input.recordID && {recordID:input.recordID})};
    await replace({path, source, sourceHash, previous, backupPath, next, review, reuseBackup, replacement, result:output});
    return output;

    async function replace({path, source, sourceHash, previous, backupPath, next, review, replacement,
      restore = false, reuseBackup = false, result}) {
      if (next.lastReplacementRecovery?.path === path) delete next.lastReplacementRecovery;
      if (next.createdPackages?.[path]) {
        next.createdPackages = {...next.createdPackages};
        delete next.createdPackages[path];
      }
      await exact(path, previous);
      await exact(source, sourceHash);
      abortBeforeDispatch(signal);
      await storage.close(path, false);
      await unlocked(path);
      const workspace = await storage.workspace(source);
      if (workspace?.modified || workspace?.running) throw notApplied();
      if (!restore) await storage.checkReplacementIdentity(source, sourceHash, path, previous);
      const needsBackup = !restore && !reuseBackup;
      const staged = stage(path), displaced = stage(path), tombstone = stage(path);
      const backupPart = needsBackup ? stage(backupPath) : undefined;
      const stages = snapshot([staged, null], [displaced, null], [tombstone, null]);
      if (backupPart) stages[backupPart] = null;
      const before = {...snapshot([source, sourceHash], [path, previous], [backupPath, restore ? sourceHash : reuseBackup ? previous : null]), ...stages};
      const backupOnly = needsBackup ? {...before, [backupPath]:previous} : undefined;
      const after = {...snapshot([path, sourceHash], [backupPath, restore ? sourceHash : previous]), ...stages};
      const fileReplacement = {path, source, backupPath, backupPart, staged, displaced, tombstone};
      await transaction(state, action, {before, after, next, backupOnly, review, replacement, fileReplacement, input, result}, undefined, signal);
      if (after[path] !== previous) onFileChanged?.(path);
    }
  }
  return {
    acceptPublication({id, writeID}, signal) {
      return enqueue(async () => {
        abortBeforeDispatch(signal);
        const {pending, copy} = await read();
        if (!pending) return copy?.beginWriteID === writeID && copy.publicationAccepted === true;
        if (pending.id !== id || pending.action !== 'begin' || pending.next?.copy?.beginWriteID !== writeID)
          return false;
        const [source, target, stage] = pending.paths;
        if (![pending.next.copy.original, copy?.path].includes(source) || pending.next.copy.path !== target) return false;
        if (await storage.exists(stage) !== false || await storage.exists(cleanupPath(stage, id)) !== false)
          return false;
        abortBeforeDispatch(signal);
        // Keep the accepted draft without claiming that the lost publication succeeded.
        await persist({...pending.next, copy:{...pending.next.copy, publicationAccepted:true}});
        return true;
      });
    },
    rollback({id, action, retryKey, operationId}, signal) {
      return enqueue(async () => {
        abortBeforeDispatch(signal);
        if (typeof id !== 'string' || (!isStagedCopyWrite(action) && !isReplacement(action))) return 'not_applicable';
        const state = await read();
        if (isReplacement(action)) {
          const {pending, lastReplacementRecovery} = state;
          if (!pending && lastReplacementRecovery?.retryKey === retryKey) return lastReplacementRecovery.outcome;
          if (pending?.action !== action || !pending.fileReplacement ||
              retryKey !== replacementRetryKey(state, action, pending.input) ||
              !pending.recovery && await storage.exists(pending.fileReplacement.path)) return 'not_applicable';
          const settled = await reconcile(state, undefined, signal);
          return settled.lastReplacementRecovery?.id === pending.id ? settled.lastReplacementRecovery.outcome : 'not_applicable';
        }
        if (state.lastRolledBackWrite === id) return 'rolled_back';
        const {pending} = state;
        if (pending?.action !== action) return 'not_applicable';
        // Older begin records stored the original path but no preparation operation ID.
        const identity = action === 'begin'
          ? ['prepareCopy', 'open_package', pending.input.originalPath,
            Object.hasOwn(pending.input, 'operationId') ? pending.input.operationId : operationId]
          : ['packageCopy', {action, ...pending.input}];
        const key = action === 'save-version' && pending.input.revision ? packageCopySaveKey(pending.input)
          : createHash('sha256').update(JSON.stringify(identity)).digest('hex');
        if (key !== retryKey) return 'not_applicable';
        return await rollbackStagedWrite(state, {writeID:id}) ? 'rolled_back' : 'not_applicable';
      });
    },
    reusePrepared(prepared, signal, checkedSHA256) {
      return enqueue(async () => {
        abortBeforeDispatch(signal);
        const {copy, pending} = await read();
        if (pending || !activeDraft(copy) || copy.path !== prepared.path || copy.original !== prepared.originalPath
            || copyRevision(copy) !== prepared.revision) return;
        await checkSource(copy.original, checkedSHA256);
        if (checkedSHA256 !== undefined && copy.baseline !== checkedSHA256) throw changedCheckedSource(copy.original);
        await exact(copy.path);
        return draft(copy);
      });
    },
    verifyCheckedDraft({path, sha256}, activePath, signal) {
      return enqueue(async () => {
        abortBeforeDispatch(signal);
        await checkSource(path, sha256);
        abortBeforeDispatch(signal);
        const {copy, pending} = await read();
        if (pending || !activeDraft(copy) || copy.path !== activePath || copy.original !== path || copy.baseline !== sha256)
          throw new PackageCopyError('checked_copy_required', {packagePath:path});
      });
    },
    async draftFor(path) {
      const {copy} = await read();
      return copy && copy.path === path && !copy.discarded ? draft(copy) : undefined;
    },
    rememberCreatedPackage(path, version) {
      return enqueue(async () => {
        const state = await read();
        if (state.pending || !isVerifiedFileVersion(version)
            || !sameFileVersion(version, await storage.verifiedVersion(path).catch(() => null))) return false;
        const previous = state.createdPackages?.[path];
        if (previous?.proof !== 'native_save' || !sameFileVersion(version, previous))
          await persist({...state, createdPackages:{...state.createdPackages, [path]:{...version, proof:'native_save'}}});
        return true;
      });
    },
    matchesCreatedPackageVersion(path) {
      return enqueue(async () => {
        const {createdPackages, pending} = await read();
        const expected = createdPackages?.[path];
        if (pending || expected?.proof !== 'native_save' || !isVerifiedFileVersion(expected)) return false;
        return sameFileVersion(expected, await storage.verifiedVersion(path));
      });
    },
    editAccess(path) {
      return enqueue(async () => {
        const {copy} = await reconcile(await read());
        if (activeDraft(copy))
          return copy.path === path ? 'draft' : 'blocked';
        return copy && copy.path === path ? 'blocked' : 'unowned';
      });
    },
    // The free name the open copy goes on under while its own file holds a result. Loginom's own save writes that file, so
    // the scenario stays open with its references; asked for by this very name, it is recorded before the save.
    nextCopy(path) {
      return enqueue(async () => {
        const state = await reconcile(await read());
        const next = await nextCopyPath(state.copy.original);
        if (path === next) await persist({...state, copy:{...state.copy, next}});
        return next;
      });
    },
    nextCopySaved(path, saved) {
      return enqueue(async () => {
        const state = await read();
        if (state.copy.path === path) return;
        if (saved) await moveTo(path, state);
        else await persist({...state, copy:{...state.copy, next:undefined}});
      });
    },
    // The agent copy that saved this file under a new name (D17(в)) and whether another session holds it, else undefined.
    namedSource(path) {
      return enqueue(async () => {
        const {copy, versions} = await read();
        const version = versions?.[path];
        return version?.named === true && copy && !copy.discarded && !copy.replacement
          && version.original === copy.original ? {path:copy.path, held:await heldElsewhere(copy.path)} : undefined;
      });
    },
    guard(path, {readOnly = false} = {}) {
      return enqueue(async () => {
        const journal = await read();
        const state = readOnly ? journal : await reconcile(journal);
        const {copy} = state;
        // D17(в): a file this conversation saved under a new name may be reopened here to check it.
        if (path !== undefined && state.versions?.[path]?.named === true) return undefined;
        if (copy && !copy.discarded && !copy.replacement && (!copy.version || path === copy.path)) return copy.path;
        return undefined;
      });
    },
    execute(action, input, signal, beginWriteID, onFileChanged, reservedPaths) {
      return enqueue(() => run(action, input, signal, beginWriteID, onFileChanged, reservedPaths));
    },
  };
}
