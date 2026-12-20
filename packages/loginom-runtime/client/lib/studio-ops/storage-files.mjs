import {posix} from 'node:path';
import {requireStorageDestination} from '../storage-policy.mjs';
import {
  makeStudioBrowserCode, makeStudioReceipt, studioObjectSchema,
} from './shared-browser.mjs';
import {prepareStorageFiles, storageFilesSession} from './storage-files-session.mjs';
import {storageFilesReadback} from './storage-files-readback.mjs';
import {storageFilesTable} from './storage-files-table.mjs';

const actionKey = 'storage.create_directory';
const pathSchema = {type: 'string', minLength: 1, maxLength: 1024};
const uncertainCode = 'STORAGE_CREATE_DIRECTORY_UNCONFIRMED';
const inspectInstruction = 'Inspect the original operation_id and the exact parent and destination in Studio before taking further action.';

export const storageFilesCreateDirectoryOp = {
  tool: {
    name: 'dock_storage_create_directory',
    description: 'Create one directory at an exact absolute Loginom path. Open its parent in the Files tab of the prepared session first. Supply purpose for an assigned packages or exports directory (default: inputs). Use mode:"cancel" only to fill and cancel the directory prompt on explicit request. Existing names are preserved. See references/studio/storage-files.md.',
    inputSchema: studioObjectSchema({
      operation_id: {type: 'string', pattern: '^[A-Za-z0-9_.:-]{1,128}$'},
      path: pathSchema,
      purpose: {enum: ['inputs', 'packages', 'exports']},
      mode: {enum: ['create', 'cancel']},
    }, ['operation_id', 'path']),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false},
  },
  action: {
    action_key: actionKey, revision: '1', capability: actionKey, timeout_ms: 20_000,
    output_schema: studioObjectSchema({
      path: pathSchema, parent: pathSchema, created: {type: 'boolean'}, package_saved: {const: false},
    }),
  },
  enabled: ({userProfile, config}) => userProfile && Boolean(config.storageDirectories),
  connectionGuard: 'in-receipt',
  mutates_package: false,
  prepare(request, context) {
    const session = prepareStorageFiles(context);
    const {binding} = session;
    const purpose = request.purpose ?? 'inputs';
    const mode = request.mode ?? 'create';
    const path = requireStorageDestination(request.path, binding.directories, purpose, {directory: true});
    const parent = requireStorageDestination(posix.dirname(path), binding.directories, purpose, {directory: true});
    const name = posix.basename(path);
    if (/^\/(?:common|temp)(?:\/|$)/i.test(path)
      || name.startsWith('.') || /[:*"<>|]/.test(name) || Buffer.byteLength(name) > 255) {
      throw Error('Use an unambiguous directory name under an assigned personal parent');
    }
    return {
      parameters: {path, purpose, mode},
      checkpoint: {parent},
      browserTask: {...session, parent, path, name, mode},
    };
  },
  browserCode: task => makeStudioBrowserCode(runCreateDirectory, task,
    createDirectoryInFiles, storageFilesSession, storageFilesTable, storageFilesReadback, makeStudioReceipt, actionKey, uncertainCode, inspectInstruction),
  validateReceipt(operation, outcome) {
    const created = operation.parameters.mode === 'create';
    if (outcome.status === 'SUCCEEDED'
      && (outcome.output.created !== created || outcome.effect_possible !== created || outcome.output.path !== operation.parameters.path
        || outcome.output.parent !== operation.checkpoint.parent)) {
      throw Error('Directory creation receipt differs from the admitted paths');
    }
  },
  uncertainCode,
  inspectInstruction,
};

async function runCreateDirectory(page, task, runtime, _poll, _evaluate, create, session, table, readback, receipt, actionKey, uncertainCode, message) {
  const result = await page.evaluate(`(${create.toString()})(${JSON.stringify(task)},${runtime.toString()},${session.toString()},${table.toString()},${readback.toString()})`);
  if (result.verified) {
    return receipt(task, {actionKey, status: 'SUCCEEDED', effectPossible: result.submitted,
      output: {path: task.path, parent: task.parent, created: result.submitted}});
  }
  return receipt(task, {actionKey, status: result.submitted ? 'AMBIGUOUS' : 'NOT_APPLIED',
    effectPossible: result.submitted, cleanupComplete: result.clean,
    code: result.submitted ? uncertainCode : result.clean ? 'STORAGE_CREATE_DIRECTORY_PREFLIGHT' : 'STORAGE_CREATE_DIRECTORY_CLEANUP',
    message: result.submitted ? message : result.reason});
}

async function createDirectoryInFiles(task, runtime, session, table, readback) {
  const rt = runtime(task);
  const {parent, path, name} = task;
  const {need, one, all, inside, native, control, text, classifyOverlays} = rt;
  const {guard: guardSession, prep, main, conn} = session(rt, task);
  const files = table(rt, main, parent, guardSession);
  const {guard, root, prefix, store, contents} = files;
  const end = task.deadline - 1200;
  let before, storage, prompt, attempted = false, submitted = false, cancelAttempted = false, releaseError = false;
  const {refresh, snapshot, inventory, matches} = readback(rt, {
    files: () => files, storage: () => storage, parent: () => parent, until: waitFor,
    guard() {
      guard();
      need(quiet(!submitted && !cancelAttempted ? prompt : null), 'An unrelated Studio overlay appeared');
    },
    releaseFailed: () => { releaseError = true; },
  });

  async function serverPath() {
    guard();
    const [parentExists, file, directory] = await Promise.all([
      storage.DirectoryExists(parent), storage.FileExists(path), storage.DirectoryExists(path),
    ]);
    guard();
    need(parentExists === true && typeof file === 'boolean' && typeof directory === 'boolean',
      'The server paths could not be verified');
    return {file, directory};
  }

  function activePrompt() {
    const roots = all('[data-tid="msgbox;p.h;p.t"]').filter(title => !title.closest('.x-hidden-offsets'));
    const title = one(roots, 'file name prompt');
    const dialog = title?.closest('.x-message-box');
    if (!dialog || text(title) !== 'Создание каталога' || native(dialog)?.$className !== 'Ext.window.MessageBox') return null;
    return dialog;
  }

  function quiet(expectedModal = null) {
    const layers = classifyOverlays({prep, expectedModal});
    // MsgPrompt uses x-hidden-offsets, which can retain measured dimensions.
    return ![...layers.foreignDialogs, ...layers.menus, ...layers.blockingMasks]
      .some(element => !element.closest('.x-hidden-offsets'));
  }

  function confirmOwner() {
    guard();
    need(prompt && activePrompt() === prompt && quiet(prompt), 'The owned directory prompt changed');
  }

  function cancelPrompt() {
    confirmOwner();
    const cancel = control(prompt, 'msgbox;tlb;cancel', 'Отмена');
    need(native(cancel).isDisabled?.() === false, 'The owned Cancel control is unavailable');
    cancelAttempted = true;
    cancel.click();
  }

  async function waitFor(probe) {
    while (Date.now() < end) {
      const result = probe();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 70));
    }
    throw Error('Studio did not settle the Files operation');
  }

  try {
    guard();
    need(quiet(), 'Another Studio dialog, menu or loading mask is active');
    storage = await conn.Session.get_FileStorage();
    await refresh();
    before = await snapshot();
    const generation = store().loadCount;
    const existing = await serverPath();
    need(!existing.file && !existing.directory && !before.rows.has(path), 'The requested name is already in use');
    need(task.mode === 'cancel' || before.remainingEntries > 0, 'The expected parent exceeds the inventory limit');
    need(quiet() && inventory() === before.stamp, 'The Files context changed before opening the prompt');
    const create = control(root, prefix + ';btnCreateDirectory', 'Создать каталог');
    need(native(create).isDisabled?.() === false, 'Create Directory is unavailable');
    attempted = true;
    create.click();
    prompt = await waitFor(() => {
      guard();
      const dialog = activePrompt();
      need(quiet(dialog), 'An unrelated Studio overlay appeared');
      return dialog;
    });
    confirmOwner();
    const fieldHost = inside(prompt, 'msgbox;cnt;cnt;txt');
    const cmp = native(fieldHost);
    const field = fieldHost && one(all('input', fieldHost), 'directory name input');
    need(field && !field.disabled && !field.readOnly && field.value === ''
      && typeof cmp?.setValue === 'function', 'The directory name input is unavailable or contains a previous value');
    cmp.setValue(name);

    const current = await snapshot();
    const latest = await serverPath();
    confirmOwner();
    need(!latest.file && !latest.directory && inventory() === before.stamp && current.stamp === before.stamp
      && matches(before.rows, current.rows),
      'The destination or Files inventory changed before confirmation');
    need(field.value === name && cmp.isValid?.() === true, 'Studio did not accept the exact directory name');
    if (task.mode === 'cancel') {
      cancelPrompt();
      await waitFor(() => {
        guard();
        return quiet();
      });
      await refresh();
      const after = await snapshot();
      const target = await serverPath();
      need(!target.file && !target.directory && quiet() && inventory() === after.stamp && after.stamp === before.stamp
        && matches(before.rows, after.rows), 'The unchanged server paths and parent contents could not be confirmed after Cancel');
      return {verified: true, submitted: false};
    }
    const ok = control(prompt, 'msgbox;tlb;ok');
    need(/^(OK|ОК)$/.test(text(ok)) && native(ok).isDisabled?.() === false, 'The owned OK control is unavailable');

    submitted = true;
    ok.click();
    await waitFor(() => {
      if (activePrompt() === prompt && quiet(prompt)) return null;
      if (!quiet()) {
        const {foreignDialogs, errorDialogs, menus} = classifyOverlays({prep});
        need(!errorDialogs.length && !menus.length
          && foreignDialogs.every(el => el.closest('.x-hidden-offsets')), 'Studio reported an unconfirmed creation');
        return null;
      }
      return store().loadCount > generation
        && contents(true)?.some(({data}) => data.FilePath === path + '/' && data.Type === 1);
    });
    await refresh();
    const after = await snapshot();
    const target = await serverPath();
    const added = after.rows.get(path);
    after.rows.delete(path);
    need(quiet() && inventory() === after.stamp && target.directory && !target.file && added?.type === 1
      && matches(before.rows, after.rows), 'The exact created directory and its parent contents could not be confirmed');
    return {verified: true, submitted: true};
  } catch (error) {
    let clean = !attempted && !releaseError;
    if (attempted) {
      try {
        if (!submitted && !cancelAttempted && prompt && activePrompt() === prompt && quiet(prompt)) {
          cancelPrompt();
        }
        // Read back both paths even after an error. An absent path after a
        // submitted gesture is insufficient to rule out a delayed write.
        await waitFor(() => quiet());
        await refresh();
        const final = await snapshot();
        await serverPath();
        clean = !submitted && !releaseError && quiet() && inventory() === final.stamp
          && final.stamp === before.stamp && matches(before.rows, final.rows);
      } catch {
        clean = false;
      }
    }
    return {submitted, clean, reason: String(error.message).slice(0, 240)};
  }
}
