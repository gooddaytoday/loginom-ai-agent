import {posix} from 'node:path';
import {requireStorageDestination} from '../storage-policy.mjs';
import {storageCopyOp} from './storage-copy.mjs';
import {makeStudioReceipt, studioBrowserRuntime, studioObjectSchema} from './shared-browser.mjs';
import {prepareStorageFiles, storageFilesSession} from './storage-files-session.mjs';

const actionKey = 'storage.copy_to';
const path = {type: 'string', minLength: 1, maxLength: 1024};
const uncertainCode = storageCopyOp.uncertainCode;
const inspectInstruction = 'Inspect the original operation_id and verify the source and destination files in Studio before attempting any new copy.';

export const storageFilesCopyToOp = {
  tool: {
    name: 'dock_storage_copy_to',
    description: 'Copy one regular Loginom file to another existing folder under assigned inputs. Supply its exact path and the exact destination directory. The name is preserved, an occupied destination is refused, and the original and copied bytes are checked. See references/studio/storage-files.md.',
    inputSchema: studioObjectSchema({
      operation_id: storageCopyOp.tool.inputSchema.properties.operation_id,
      path,
      directory: path,
    }),
    annotations: storageCopyOp.tool.annotations,
  },
  action: {...storageCopyOp.action, action_key: actionKey, capability: actionKey},
  enabled: storageCopyOp.enabled,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    const session = prepareStorageFiles(context);
    const {binding} = session;
    const source = requireStorageDestination(request.path, binding.directories, 'inputs');
    const directory = requireStorageDestination(request.directory, binding.directories, 'inputs', {directory: true});
    const from = posix.dirname(source);
    const name = posix.basename(source);
    if (from === directory || name.startsWith('.') || /\.lgp(?:\.|$)/i.test(name)
      || [from, directory].some(value => /^\/(?:common|temp)(?:\/|$)/i.test(value))) {
      throw Error('Copy one regular visible file into a different assigned inputs folder');
    }
    const destination = requireStorageDestination(directory + '/' + name, binding.directories, 'inputs');
    return {
      parameters: {path: source, directory},
      checkpoint: {destination},
      browserTask: {...session, source, from, directory, destination},
    };
  },
  browserCode: task => `(${runCopyTo.toString()})(page,${JSON.stringify(task)},
    ${studioBrowserRuntime.toString()},${storageFilesSession.toString()},${inspectCopyPaths.toString()},${makeStudioReceipt.toString()},
    ${JSON.stringify({actionKey, uncertainCode, inspectInstruction})},page=>${storageCopyOp.browserCode(task)})`,
  validateReceipt: storageCopyOp.validateReceipt,
  uncertainCode,
  inspectInstruction,
};

async function runCopyTo(page, task, runtime, session, inspect, receipt, errors, copy) {
  const {actionKey, uncertainCode, inspectInstruction: message} = errors;
  const setup = `
    const task = ${JSON.stringify(task)};
    const rt = (${runtime.toString()})(task);
    const session = (${session.toString()})(rt, task);
  `;
  const observe = () => page.evaluate(`(() => {
    ${setup}
    return (${inspect.toString()})(rt, task, session);
  })()`);
  const before = await observe();
  if (!before?.source || !before.parents) {
    return receipt(task, {actionKey, status: 'NOT_APPLIED', code: 'STORAGE_COPY_PREFLIGHT',
      message: 'The exact source and both directories must be available in the prepared Loginom session'});
  }
  if (before.destinationFile || before.destinationDirectory) {
    return receipt(task, {actionKey, status: 'NOT_APPLIED', code: 'STORAGE_COPY_DESTINATION_EXISTS',
      message: 'The destination name is already in use'});
  }
  // Recheck the prepared native session in the very evaluation that begins
  // the existing copy. A second evaluation could enter a replaced session.
  const outcome = await copy({
    evaluate: (fn, input) => page.evaluate(`(() => {
      ${setup}
      try {
        (${inspect.toString()})(rt, task, session, true);
      } catch {
        return null;
      }
      return (${fn.toString()})(${JSON.stringify(input)});
    })()`),
  });
  const after = await observe();
  if (!outcome) {
    return receipt(task, {actionKey, status: 'NOT_APPLIED', code: 'STORAGE_COPY_PREFLIGHT',
      message: 'The prepared Loginom session changed before copying'});
  }
  if (outcome.effect_possible && (!after?.source || !after.parents
    || outcome.status === 'SUCCEEDED' && (!after.destinationFile || after.destinationDirectory))) {
    return receipt(task, {actionKey, status: 'AMBIGUOUS', effectPossible: true, cleanupComplete: false,
      code: uncertainCode, message});
  }
  return {...outcome, action_key: actionKey};
}

function inspectCopyPaths(rt, task, session, guardOnly = false) {
  const {source, from, directory, destination} = task;
  const {conn, prep} = session;

  function guard() {
    session.guard();
    const {foreignDialogs, menus, blockingMasks} = rt.classifyOverlays({prep});
    rt.need([...foreignDialogs, ...menus, ...blockingMasks]
      .every(element => element.closest('.x-hidden-offsets')), 'An unrelated Studio overlay appeared');
  }

  if (guardOnly) {
    guard();
    return;
  }
  return readPaths();

  async function readPaths() {
    try {
      guard();
      const storage = await conn.Session.get_FileStorage();
      guard();
      const [sourceFile, sourceParent, destinationParent, destinationFile, destinationDirectory] =
        await Promise.all([storage.FileExists(source), storage.DirectoryExists(from), storage.DirectoryExists(directory),
          storage.FileExists(destination), storage.DirectoryExists(destination)]);
      guard();
      if ([sourceFile, sourceParent, destinationParent, destinationFile, destinationDirectory]
        .some(exists => typeof exists !== 'boolean')) return null;
      return {source: sourceFile, parents: sourceParent && destinationParent, destinationFile, destinationDirectory};
    } catch {
      return null;
    }
  }
}
