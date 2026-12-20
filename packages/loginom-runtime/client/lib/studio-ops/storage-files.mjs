import {posix} from 'node:path';
import {requireStorageDestination} from '../storage-policy.mjs';
import {
  makeStudioBrowserCode, makeStudioReceipt, studioObjectSchema,
} from './shared-browser.mjs';
import {prepareStorageFiles, storageFilesSession} from './storage-files-session.mjs';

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
    createDirectoryInFiles, storageFilesSession, makeStudioReceipt, actionKey, uncertainCode, inspectInstruction),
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

async function runCreateDirectory(page, task, runtime, _poll, _evaluate, create, session, receipt, actionKey, uncertainCode, message) {
  const result = await page.evaluate(`(${create.toString()})(${JSON.stringify(task)},${runtime.toString()},${session.toString()})`);
  if (result.verified) {
    return receipt(task, {actionKey, status: 'SUCCEEDED', effectPossible: result.submitted,
      output: {path: task.path, parent: task.parent, created: result.submitted}});
  }
  return receipt(task, {actionKey, status: result.submitted ? 'AMBIGUOUS' : 'NOT_APPLIED',
    effectPossible: result.submitted, cleanupComplete: result.clean,
    code: result.submitted ? uncertainCode : result.clean ? 'STORAGE_CREATE_DIRECTORY_PREFLIGHT' : 'STORAGE_CREATE_DIRECTORY_CLEANUP',
    message: result.submitted ? message : result.reason});
}

async function createDirectoryInFiles(task, runtime, session) {
  const rt = runtime(task);
  const {parent, path, name} = task;
  const {need, one, all, inside, native, control, text, readCompleteStoreRows, classifyOverlays} = rt;
  const {guard: guardSession, prep, main, conn} = session(rt, task);
  const card = main?.Items?.Workspace?.getActiveTab?.();
  const form = card?.Controller?.FController;
  const root = form?.FView?.el?.dom;
  const prefix = root?.getAttribute?.('data-tid');
  const end = task.deadline - 1200;
  let before, storage, prompt, attempted = false, submitted = false, cancelAttempted = false;

  function guard() {
    guardSession();
    need(main.Items.Workspace.getActiveTab() === card && card.tab?.el?.dom?.classList.contains('x-tab-active')
      && card.Controller?.FController === form && form.constructor?.name === 'FileStorageForm'
      && form.FView?.el?.dom === root && rt.visible(root) && /^MF;TF(?:-\d+)?;FileStorageForm$/.test(prefix)
      && form.FFileSenderManager?.CurrentDirectory === parent + '/', 'Open the exact parent in the active Files tab');
  }

  function contents({waiting = false} = {}) {
    guard();
    const grid = inside(root, prefix + ';pnlFileStorage;tbl');
    const store = native(grid)?.getStore?.();
    need(store?.$className === 'bg.filedialog.FileStore', 'The Files table is unavailable');
    if (waiting && store.isLoading?.() === true) return null;
    const {complete, items} = readCompleteStoreRows(store, {maxItems: 10_000});
    need(complete && store.isLoading?.() === false && items.length === store.getTotalCount?.()
      && store.isFiltered?.() === false, 'The Files table is incomplete');
    const names = new Set();
    const rows = [];
    for (const record of items) {
      const row = record?.data;
      need(record?.isModel === true && typeof row?.FileName === 'string'
        && [0, 1, 2].includes(row.Type) && !names.has(row.FileName), 'An entry cannot be identified in the Files table');
      names.add(row.FileName);
      if (row.Type === 2) {
        need(row.FileName === '..', 'Unexpected parent entry');
        continue;
      }
      need(row.FileName && !/[\/\\]/.test(row.FileName)
        && row.FilePath === parent + '/' + row.FileName, 'A Files entry belongs to a different directory');
      rows.push([row.FileName, row.Type, row.Size, row.Time, row.ReadOnly]);
    }
    return rows;
  }

  function inventory(rows) {
    return JSON.stringify(rows.map(row => JSON.stringify(row)).sort());
  }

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
    before = contents();
    need(quiet(), 'Another Studio dialog, menu or loading mask is active');
    storage = await conn.Session.get_FileStorage();
    const existing = await serverPath();
    need(!existing.file && !existing.directory && !before.some(row => row[0] === name),
      'The requested name is already in use');
    need(quiet() && inventory(contents()) === inventory(before), 'The Files context changed before opening the prompt');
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

    const latest = await serverPath();
    confirmOwner();
    need(!latest.file && !latest.directory && inventory(contents()) === inventory(before),
      'The destination or Files inventory changed before confirmation');
    need(field.value === name && cmp.isValid?.() === true, 'Studio did not accept the exact directory name');
    if (task.mode === 'cancel') {
      cancelPrompt();
      await waitFor(() => {
        guard();
        return quiet();
      });
      const after = await serverPath();
      need(!after.file && !after.directory && quiet() && inventory(contents()) === inventory(before),
        'The unchanged server paths and parent inventory could not be confirmed after Cancel');
      return {verified: true, submitted: false};
    }
    const ok = control(prompt, 'msgbox;tlb;ok');
    need(/^(OK|ОК)$/.test(text(ok)) && native(ok).isDisabled?.() === false, 'The owned OK control is unavailable');

    submitted = true;
    ok.click();
    await waitFor(() => {
      const rows = contents({waiting: true});
      if (activePrompt() === prompt && quiet(prompt)) return null;
      if (!quiet()) {
        const {foreignDialogs, errorDialogs, menus} = classifyOverlays({prep});
        need(!errorDialogs.length && !menus.length
          && foreignDialogs.every(el => el.closest('.x-hidden-offsets')), 'Studio reported an unconfirmed creation');
        return null;
      }
      if (!rows || !rows.some(row => row[0] === name)) return null;
      need(rows.some(row => row[0] === name && row[1] === 1)
        && inventory(rows.filter(row => row[0] !== name)) === inventory(before),
        'The settled Files inventory differs from the requested addition');
      return true;
    });
    const after = await serverPath();
    const finalRows = contents();
    need(quiet() && after.directory && !after.file && finalRows.some(row => row[0] === name && row[1] === 1)
      && inventory(finalRows.filter(row => row[0] !== name)) === inventory(before),
      'The exact created directory and its parent inventory could not be confirmed');
    return {verified: true, submitted: true};
  } catch (error) {
    let clean = !attempted;
    if (attempted) {
      try {
        if (!submitted && !cancelAttempted && prompt && activePrompt() === prompt && quiet(prompt)) {
          cancelPrompt();
        }
        // Read back both paths even after an error. An absent path after a
        // submitted gesture is insufficient to rule out a delayed write.
        const after = await serverPath();
        const finalRows = contents();
        clean = quiet() && (!submitted || after.directory && !after.file
          && finalRows.some(row => row[0] === name && row[1] === 1));
      } catch {
        clean = false;
      }
    }
    return {submitted, clean, reason: String(error.message).slice(0, 240)};
  }
}
