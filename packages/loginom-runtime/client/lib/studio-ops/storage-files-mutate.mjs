import {posix} from 'node:path';
import {requireStorageDestination} from '../storage-policy.mjs';
import {makeStudioBrowserCode, makeStudioReceipt, studioObjectSchema} from './shared-browser.mjs';
import {prepareStorageFiles, storageFilesSession} from './storage-files-session.mjs';
import {storageFilesReadback} from './storage-files-readback.mjs';
import {storageFilesTable} from './storage-files-table.mjs';

const pathSchema = {type: 'string', minLength: 1, maxLength: 1024};
const pathsSchema = {type: 'array', minItems: 1, maxItems: 10, uniqueItems: true, items: pathSchema};
const uncertainCode = 'STORAGE_FILE_CHANGE_UNCONFIRMED';
const inspectInstruction = 'Inspect the original operation_id and both paths in Studio before any further file mutation.';

function fileChangeOp(kind, properties, description) {
  const actionKey = 'storage.' + kind;
  const copy = kind === 'copy_to';
  const actionUncertain = copy ? 'STORAGE_COPY_UNCONFIRMED' : uncertainCode;
  const tabInstruction = copy || kind === 'move_file' ? '' : ' In the prepared Files tab, open the exact source folder first.';
  return {
    tool: {
      name: 'dock_storage_' + kind,
      description: description + tabInstruction + ' See references/studio/storage-files-mutate.md.',
      inputSchema: studioObjectSchema({
        operation_id: {type: 'string', pattern: '^[A-Za-z0-9_.:-]{1,128}$'}, ...properties,
      }, ['operation_id', ...Object.keys(properties).filter(key => key !== 'mode')]),
      annotations: {readOnlyHint: false, destructiveHint: !copy, idempotentHint: true, openWorldHint: false},
    },
    action: {
      action_key: actionKey, revision: '1', capability: actionKey, timeout_ms: 60_000,
      output_schema: studioObjectSchema(copy ? {
        source: pathSchema, destination: pathSchema, bytes: {type: 'integer', minimum: 0}, bytes_verified: {const: true},
      } : {
        paths: pathsSchema, destination: {type: ['string', 'null']},
        applied: {type: 'boolean'}, package_saved: {const: false},
      }),
    },
    enabled: ({userProfile, config}) => userProfile && Boolean(config.storageDirectories),
    connectionGuard: 'in-receipt',
    mutates_package: false,
    prepare(request, context) {
      const session = prepareStorageFiles(context);
      const exact = (path, directory = false) => {
        const admitted = requireStorageDestination(path, session.binding.directories, 'inputs', {directory});
        if (/^\/(?:common|temp)(?:\/|$)/i.test(admitted) || admitted.split('/').some(part => part.startsWith('.'))
          || /[:*"<>|]/.test(admitted)) throw Error('Use an unambiguous personal inputs path');
        return admitted;
      };
      const regular = path => {
        const value = exact(path);
        if ((!copy && !/\.(csv|tsv|txt|xlsx)$/i.test(value)) || /\.lgp(?:\.|$)/i.test(value)) throw Error('Use an exact CSV, TSV, TXT or XLSX file path');
        return value;
      };
      const paths = (request.paths ?? [request.path]).map(regular);
      const parent = posix.dirname(paths[0]);
      if (paths.some(path => posix.dirname(path) !== parent)) throw Error('All targets must belong to the same folder');
      let destination = null;
      if (kind === 'rename_file') {
        if (posix.basename(request.new_name) !== request.new_name || Buffer.byteLength(request.new_name) > 255) {
          throw Error('Supply a single new file name');
        }
        destination = regular(parent + '/' + request.new_name);
        if (posix.extname(destination).toLowerCase() !== posix.extname(paths[0]).toLowerCase()
          || destination.toLowerCase() === paths[0].toLowerCase()) throw Error('Keep the file extension and use a distinct name');
      }
      const directory = kind === 'move_file' || copy ? exact(request.directory, true) : parent;
      if (kind === 'move_file' || copy) {
        if (directory.toLowerCase() === parent.toLowerCase()) throw Error('Use a distinct destination folder');
        destination = regular(directory + '/' + posix.basename(paths[0]));
      }
      const parameters = {paths, destination, mode: request.mode ?? 'apply'};
      return {parameters, browserTask: {...session, ...parameters, parent, directory, copy}, checkpoint: {parent}};
    },
    browserCode: task => makeStudioBrowserCode(runFileChange, task, changeFilesInBrowser,
      storageFilesSession, storageFilesTable, storageFilesReadback, makeStudioReceipt, actionKey, actionUncertain, inspectInstruction),
    validateReceipt(operation, outcome) {
      if (outcome.status !== 'SUCCEEDED') return;
      const {paths, destination, mode} = operation.parameters;
      if (copy) {
        if (outcome.output.source !== paths[0] || outcome.output.destination !== destination || !outcome.effect_possible) {
          throw Error('Copy receipt differs from the admitted paths');
        }
        return;
      }
      if (JSON.stringify(outcome.output.paths) !== JSON.stringify(paths) || outcome.output.destination !== destination
        || outcome.output.applied !== (mode === 'apply') || outcome.effect_possible !== outcome.output.applied) {
        throw Error('File mutation receipt differs from the admitted paths');
      }
    },
    uncertainCode: actionUncertain,
    inspectInstruction,
  };
}

export const storageFilesRenameOp = fileChangeOp('rename_file', {path: pathSchema, new_name: pathSchema},
  'Rename one supported regular file without replacing an existing entry or changing the file extension.');

export const storageFilesCopyToOp = fileChangeOp('copy_to', {path: pathSchema, directory: pathSchema},
  'Copy one regular file without replacement. Open the exact source and destination in separate Files tabs. '
  + 'If the destination is inside the source folder, open it in the first tab before opening the source in the second. Either tab can be active.');

export const storageFilesMoveOp = fileChangeOp('move_file', {path: pathSchema, directory: pathSchema},
  'Move one supported regular file without replacement. Open the exact source and destination in separate Files tabs. '
  + 'If the destination is inside the source folder, open it in the first tab before opening the source in the second. Either tab can be active.');

export const storageFilesDeleteOp = fileChangeOp('delete_files', {paths: pathsSchema, mode: {enum: ['apply', 'cancel']}},
  'Select the exact regular files in Studio and use mode:"cancel" to answer No and verify no change. '
  + 'Apply and the default mode are temporarily refused with STORAGE_FILE_CHANGE_REFUSED until the server protects selected files against replacement.');

async function runFileChange(page, task, runtime, _poll, _evaluate, change, session, table, readback, receipt, actionKey, code, message) {
  if (!task.destination && task.mode !== 'cancel') {
    return receipt(task, {actionKey, status: 'NOT_APPLIED', effectPossible: false, cleanupComplete: true,
      code: 'STORAGE_FILE_CHANGE_REFUSED',
      message: 'Deletion requires server protection against replacing the selected files.'});
  }
  const result = await page.evaluate(`(${change.toString()})(${JSON.stringify(task)},${runtime.toString()},${session.toString()},${table.toString()},${readback.toString()})`);
  if (result.verified) {
    const response = receipt(task, {actionKey, status: 'SUCCEEDED', effectPossible: result.applied,
      output: {paths: task.paths, destination: task.destination, applied: result.applied}});
    if (task.copy) {
      response.output = {source: task.paths[0], destination: task.destination, bytes: result.bytes, bytes_verified: true};
    }
    return response;
  }
  return receipt(task, {actionKey, status: result.applied ? 'AMBIGUOUS' : 'NOT_APPLIED',
    effectPossible: result.applied, cleanupComplete: result.clean,
    code: result.applied ? code : result.code ?? 'STORAGE_FILE_CHANGE_REFUSED',
    message: result.applied ? message : result.reason});
}

async function changeFilesInBrowser(task, runtime, session, table, readback) {
  const rt = runtime(task);
  const {need, control, native, one, all, text} = rt;
  const {parent, directory, paths, destination, deadline, mode, copy} = task;
  const {guard: guardSession, prep, main, conn} = session(rt, task);
  const workspace = main?.Items?.Workspace;
  const crossFolder = directory !== parent;
  let activeParent = parent;
  let files, sourceCard, destinationCard, destinationBefore;
  let storage, before, prompt, attemptedPrompt = false, applied = false, clean = true;
  let navigationPending = false;
  let switched = false;
  const {refresh, snapshot, inventory, absent, matches} = readback(rt, {
    files: () => files, storage: () => storage, parent: () => activeParent,
    guard, until, releaseFailed: () => { clean = false; },
  });

  function guard(expectedModal = prompt, awaitingDeletePrompt = false) {
    files.guard();
    const layers = rt.classifyOverlays({prep, expectedModal, ownedWizard: expectedModal || awaitingDeletePrompt ? files.root : null});
    const masks = awaitingDeletePrompt ? layers.blockingMasks.filter(el =>
      !(el === files.root && el.matches?.('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'))) : layers.blockingMasks;
    need(![...layers.foreignDialogs, ...layers.menus, ...masks]
      .some(element => !element.closest('.x-hidden-offsets')), 'An unrelated Studio overlay appeared');
  }

  async function until(probe) {
    while (Date.now() < deadline - 1200) {
      files.guard();
      if (probe()) return;
      await new Promise(resolve => setTimeout(resolve, 70));
    }
    throw Error('The Files table did not settle');
  }

  async function activate(card, folder) {
    guard();
    const tab = card?.tab?.el?.dom;
    need(workspace.items?.items?.includes(card) && rt.visible(tab)
      && /^MF;cntMain;cntWorkspace;Workspace;t\.br;tb(?:-\d+)?$/.test(tab.getAttribute('data-tid'))
      && card.Controller?.FController?.FFileSenderManager?.CurrentDirectory === folder + '/',
      'The exact Files tab could not be activated');
    navigationPending = true;
    switched = true;
    tab.click();
    while (workspace.getActiveTab() !== card) {
      guardSession();
      need(Date.now() < deadline - 1200, 'The Files tab did not settle');
      await new Promise(resolve => setTimeout(resolve, 70));
    }
    files = table(rt, main, folder, guardSession);
    activeParent = folder;
    files.guard();
    navigationPending = false;
  }

  function deletePrompt() {
    const title = one(all('[data-tid="msgbox;p.h;p.t"]').filter(el => !el.closest('.x-hidden-offsets')), 'delete prompt');
    const dialog = title?.closest('.x-message-box');
    if (!dialog || text(title) !== 'Loginom 7.4.2' || native(dialog)?.$className !== 'Ext.window.MessageBox') return null;
    return all('*', dialog).some(el => text(el) === 'Вы действительно хотите удалить выделенное?') ? dialog : null;
  }

  function verifySelection() {
    const rows = files.contents();
    const selected = files.view()?.getSelectionModel?.()?.getSelection?.();
    need(Array.isArray(selected) && selected.length === paths.length
      && paths.every(path => selected.some(row => rows.includes(row) && row.data.FilePath === path))
      && rows.every(row => row.data.Checked !== true || selected.includes(row)),
      'The selected and checked rows do not match the requested paths');
  }

  async function settleDelete(owner) {
    await until(() => {
      guard(owner);
      return (!rt.visible(owner) || Boolean(owner.closest('.x-hidden-offsets')))
        && !files.root.classList.contains('bg-mask-message') && files.store().isLoading?.() !== true;
    });
    prompt = null;
    await refresh();
  }

  async function deleteSelection() {
    verifySelection();
    const button = control(files.root, files.prefix + ';btnDelete');
    need(native(button)?.isDisabled?.() === false, 'Delete Selection is unavailable');
    attemptedPrompt = true;
    button.click();
    await until(() => {
      prompt = deletePrompt();
      guard(prompt, !prompt);
      return prompt;
    });
    const current = await snapshot();
    need(prompt === deletePrompt() && current.stamp === before.stamp && matches(before.rows, current.rows),
      'The delete prompt or Files inventory changed');
    verifySelection();
    const isCancel = mode === 'cancel';
    const choice = control(prompt, 'msgbox;tlb;' + (isCancel ? 'no' : 'yes'), isCancel ? 'Нет' : 'Удалить');
    need(native(choice)?.isDisabled?.() === false, 'The owned deletion control is unavailable');
    applied = !isCancel;
    const owner = prompt;
    choice.click();
    await settleDelete(owner);
    const after = await snapshot();
    const expected = new Map(before.rows);
    if (isCancel) verifySelection();
    if (applied) {
      for (const path of paths) {
        expected.delete(path);
        need(await absent(path), 'A selected path still exists');
      }
    }
    need(matches(expected, after.rows), 'The settled inventory differs from the requested result');
    return {verified: true, applied};
  }

  async function readDestinationFolder() {
    await activate(destinationCard, directory);
    try {
      await refresh();
      return await snapshot();
    } finally { await activate(sourceCard, parent); }
  }

  try {
    const activeTab = workspace?.getActiveTab?.();
    if (crossFolder) {
      const tabs = workspace?.items?.items ?? [];
      const findFilesTab = (folder, label) => one(tabs.filter(card => {
        const form = card?.Controller?.FController;
        return form?.constructor?.name === 'FileStorageForm'
          && form.FFileSenderManager?.CurrentDirectory === folder + '/';
      }), label);
      sourceCard = findFilesTab(parent, 'source Files tab');
      destinationCard = findFilesTab(directory, 'destination Files tab');
      need(sourceCard && destinationCard && sourceCard !== destinationCard, 'Open the exact source and destination in separate Files tabs');
      need(activeTab === sourceCard || activeTab === destinationCard, 'Activate the source or destination Files tab');
      activeParent = activeTab === destinationCard ? directory : parent;
    }
    files = table(rt, main, activeParent, guardSession);
    guard();
    storage = await conn.Session.get_FileStorage();
    if (crossFolder) {
      if (activeTab === destinationCard) await activate(sourceCard, parent);
      destinationBefore = await readDestinationFolder();
    }
    await refresh();
    before = await snapshot();
    need(paths.every(path => before.rows.get(path)?.type === 0 && before.rows.get(path).readOnly === false),
      'An exact target is not a writable regular file');
    if (!destination) return await deleteSelection();

    const source = before.rows.get(paths[0]);
    const targetRows = destinationBefore?.rows ?? before.rows;
    if (targetRows.has(destination) || !await absent(destination)) {
      return {applied: false, clean, code: copy ? 'STORAGE_COPY_DESTINATION_EXISTS' : 'STORAGE_FILE_DESTINATION_EXISTS',
        reason: 'The destination name is already in use'};
    }
    need(!crossFolder || destinationBefore.remainingEntries > 0 && source.size <= destinationBefore.remainingBytes,
      'The expected destination exceeds the file verification budget');
    const current = await snapshot();
    const method = copy ? 'CopyFile' : 'MoveFile';
    need(current.stamp === before.stamp && matches(before.rows, current.rows),
      'The source changed before the file operation');
    if (crossFolder) {
      const currentDestination = await readDestinationFolder();
      need(currentDestination.remainingEntries > 0 && source.size <= currentDestination.remainingBytes,
        'The expected destination exceeds the file verification budget');
      need(currentDestination.stamp === destinationBefore.stamp && matches(targetRows, currentDestination.rows),
        'The destination changed before the file operation');
    }
    need(typeof storage[method] === 'function' && await storage.DirectoryExists(directory) === true
      && await absent(destination) && inventory() === before.stamp,
      'The source or destination changed before the file operation');

    applied = true;
    const changed = await storage[method](paths[0], destination, false);
    await refresh();
    let after = await snapshot();
    const targetAfter = crossFolder ? await readDestinationFolder() : after;
    if (crossFolder) {
      await refresh();
      after = await snapshot();
    }
    const expected = new Map(before.rows);
    if (!copy) expected.delete(paths[0]);
    const renamed = targetAfter.rows.get(destination);
    need(renamed?.type === 0 && source.readOnly === renamed.readOnly && source.size === renamed.size
      && source.bytes.every((byte, index) => byte === renamed.bytes[index]), 'The destination bytes differ');
    const targetExpected = crossFolder ? new Map(targetRows) : expected;
    targetExpected.set(destination, renamed);
    const sourcePathConfirmed = copy ? await storage.FileExists(paths[0]) === true : await absent(paths[0]);
    need(sourcePathConfirmed && await storage.FileExists(destination) === true
      && await storage.DirectoryExists(destination) === false
      && matches(expected, after.rows, crossFolder ? directory : null)
      && matches(targetExpected, targetAfter.rows, crossFolder && !copy ? parent : null) && changed === true,
      'The path change or neighboring entries could not be confirmed');
    guard();
    return {verified: true, applied, bytes: source.size};
  } catch (error) {
    if (applied && before && storage && !navigationPending && activeParent === parent) {
      try {
        await refresh();
        await snapshot();
        for (const path of paths) await absent(path);
        if (destination) {
          await absent(destination);
          if (crossFolder) await readDestinationFolder();
        }
      } catch {
        // The operation remains pending inspection even if part of the readback failed.
      }
    }
    if (attemptedPrompt && !applied && prompt) {
      try {
        guard();
        need(deletePrompt() === prompt, 'The owned delete prompt changed');
        const no = control(prompt, 'msgbox;tlb;no', 'Нет');
        need(native(no)?.isDisabled?.() === false, 'The owned No control is unavailable');
        const owner = prompt;
        no.click();
        await settleDelete(owner);
        const after = await snapshot();
        verifySelection();
        attemptedPrompt = !matches(before.rows, after.rows);
      } catch {
        // Keep cleanup pending when the exact prompt or unchanged storage cannot be proved.
      }
    }
    return {
      applied,
      clean: clean && !applied && !attemptedPrompt && !navigationPending && (!switched || activeParent === parent),
      reason: String(error.message).slice(0, 240),
    };
  }
}
