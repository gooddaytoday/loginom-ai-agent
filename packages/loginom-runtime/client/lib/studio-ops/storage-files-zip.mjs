import {createHash} from 'node:crypto';
import {constants, lstatSync} from 'node:fs';
import {link, lstat, open, unlink} from 'node:fs/promises';
import {isAbsolute, join, posix, resolve} from 'node:path';
import {requireStorageDestination} from '../storage-policy.mjs';
import {makeStudioBrowserCode, makeStudioReceipt, studioObjectSchema} from './shared-browser.mjs';
import {prepareStorageFiles, storageFilesSession} from './storage-files-session.mjs';
import {storageFilesTable} from './storage-files-table.mjs';
import {storageFilesReadback} from './storage-files-readback.mjs';
import {verifyStorageZip} from './storage-files-zip-verify.mjs';
import {beforeCubeExport, cleanupCubeExport} from './visualizer-cube-export.mjs';

const actionKey = 'storage.download_zip';
const uncertainCode = 'STORAGE_ZIP_UNCONFIRMED';
const inspectInstruction = 'Inspect the original operation_id before requesting another download.';
const maxZipBytes = 10 * 1024 * 1024;
const hash = data => createHash('sha256').update(data).digest('hex');
const path = {type: 'string', minLength: 1, maxLength: 1024};
const paths = {type: 'array', minItems: 1, maxItems: 10, uniqueItems: true, items: path};
const entryName = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/;
const sameInode = (a, b) => a && b && a.dev === b.dev && a.ino === b.ino;
const sameFile = (a, b) => b?.isFile() && sameInode(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs;

export const storageFilesZipOp = {
  tool: {
    name: 'dock_storage_download_zip',
    description: 'Download the exact selected regular files in one ZIP through the session artifacts directory. Open their assigned inputs folder and select the supplied rows first. See references/studio/storage-files-mutate.md.',
    inputSchema: studioObjectSchema({operation_id: {type: 'string', pattern: '^[A-Za-z0-9_.:-]{1,128}$'}, paths}),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false},
  },
  action: {
    action_key: actionKey, revision: '1', capability: actionKey, timeout_ms: 60_000,
    output_schema: studioObjectSchema({paths, relative_path: path, bytes: {type: 'integer', minimum: 22, maximum: maxZipBytes},
      sha256: {type: 'string', pattern: '^[0-9a-f]{64}$'}, package_saved: {const: false}}),
  },
  enabled: ({userProfile, config}) => userProfile && Boolean(config.storageDirectories),
  connectionGuard: 'in-receipt',
  mutates_package: false,
  prepare(request, context) {
    const session = prepareStorageFiles(context);
    const selected = request.paths.map(value => requireStorageDestination(value, session.binding.directories, 'inputs'));
    const parent = posix.dirname(selected[0]);
    const fileNames = selected.map(value => posix.basename(value));
    if (selected.some(value => posix.dirname(value) !== parent || /^\/(?:common|temp)(?:\/|$)/i.test(value)
      || value.split('/').some(part => part.startsWith('.')))
      || fileNames.some(name => !entryName.test(name) || !/\.(csv|tsv|txt|xlsx)$/i.test(name))) {
      throw Error('Select only supported regular files with simple names in one assigned personal inputs folder');
    }
    const stem = selected.length === 1 ? posix.parse(fileNames[0]).name : posix.basename(parent);
    if (!entryName.test(stem)) throw Error('The archive name is outside the supported filename set');
    const {artifacts, sessionId} = context.studioWorkspace.metadata;
    if (typeof artifacts !== 'string' || !isAbsolute(artifacts) || artifacts.includes('\0')) {
      throw Error('The session artifacts directory is unavailable');
    }
    const fileName = stem + '.zip';
    const artifactDir = resolve(artifacts);
    const exportDir = join(artifactDir, 'storage-zips');
    const tempDir = join(exportDir, '.tmp-' + hash(sessionId + ':' + request.operation_id).slice(0, 16));
    const tempDownloadPath = join(tempDir, 'download.zip');
    const downloadBinding = hash(JSON.stringify([session, request.operation_id, selected, fileName]));
    return {
      parameters: {paths: selected}, checkpoint: {parent, fileName},
      browserTask: {...session, paths: selected, parent, fileName, tempDownloadPath, downloadBinding},
      exportPaths: {artifactDir, exportDir, tempDir, tempDownloadPath, fileName},
    };
  },
  browserCode: task => makeStudioBrowserCode(runZip, task, zipSurface, storageFilesSession,
    storageFilesTable, storageFilesReadback, makeStudioReceipt, actionKey, uncertainCode, maxZipBytes),
  beforeExecute: beforeCubeExport,
  cleanup(operation) {
    // The browser may have staged the ZIP before its reply was lost.
    if (!operation.transportUncertain) return cleanupCubeExport(operation);
  },
  validateDownload,
  finalize: finalizeZip,
  validateReceipt(operation, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    if (!operation.verifiedZip || JSON.stringify(outcome.output) !== JSON.stringify(operation.verifiedZip)
      || !sameFile(operation.zipFile, lstatSync(join(operation.exportPaths.exportDir, operation.checkpoint.fileName), {throwIfNoEntry: false}))
      || lstatSync(operation.exportPaths.tempDir, {throwIfNoEntry: false})) throw Error(uncertainCode);
  },
  uncertainCode,
  inspectInstruction,
};

async function runZip(page, task, runtime, _poll, _evaluate, surface, session, table, readback, receipt, actionKey, code, limit) {
  const script = `(${surface.toString()})(${JSON.stringify(task)},${runtime.toString()},
    ${session.toString()},${table.toString()},${readback.toString()})`;
  let binding, attempted = false;
  const refused = ({clean, reason}) => receipt(task, {actionKey, status: 'NOT_APPLIED', cleanupComplete: clean,
    code: 'STORAGE_ZIP_REFUSED', message: reason});
  try {
    binding = await page.evaluateHandle(script);
    const step = command => binding.evaluate((run, name) => run(name), command);
    const before = await step('prepare');
    if (!before.entries) return refused(before);
    if (task.deadline - Date.now() <= 1500) throw Error('Archive download deadline elapsed');
    const downloads = [];
    const observe = download => {
      if (downloads.length < 2) downloads.push({download, observedAt: Date.now()});
    };
    page.on('download', observe);
    try {
      attempted = true;
      const link = await step('click');
      if (link.attempted === false) return refused(link);
      if (!link.url) throw Error('The ZIP click did not identify an archive download');
      if (!downloads.length) {
        const remaining = task.deadline - Date.now() - 1500;
        if (remaining <= 0) throw Error('Archive download deadline elapsed');
        await page.waitForEvent('download', {timeout: remaining});
      }

      const [{download, observedAt} = {}] = downloads;
      if (downloads.length !== 1 || observedAt < link.observedAt || download.url() !== link.url
        || download.suggestedFilename() !== task.fileName) throw Error('The ZIP download differs from the observed archive');
      if (await step('confirm') !== true || downloads.length !== 1) {
        throw Error('The ZIP download is ambiguous');
      }
      const stream = await download.createReadStream();
      let size = 0;
      for await (const chunk of stream) {
        size += chunk.length;
        if (size > limit) throw Error('The archive exceeds the download limit');
      }
      if (downloads.length !== 1) throw Error('The ZIP download became ambiguous');
      await download.saveAs(task.tempDownloadPath);
      if (await download.failure()) throw Error('Archive download failed');
      const after = await step('verify');
      if (downloads.length !== 1 || JSON.stringify(before) !== JSON.stringify(after)) {
        throw Error('The download or server folder changed during verification');
      }
    } finally { page.off('download', observe); }
    return receipt(task, {actionKey, status: 'SUCCEEDED', phase: 'downloaded', effectPossible: true,
      output: {entries: before.entries, fileName: task.fileName, downloadBinding: task.downloadBinding}});
  } catch {
    return receipt(task, {actionKey, status: attempted ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible: attempted,
      cleanupComplete: false, code, message: 'Inspect the original archive download before continuing.'});
  } finally { await binding?.dispose().catch(() => {}); }
}

function zipSurface(task, runtime, session, table, readback) {
  const rt = runtime(task);
  const {need, native, control, visible} = rt;
  const {parent, paths, deadline} = task;
  const {guard: guardSession, main, conn, prep} = session(rt, task);
  const files = table(rt, main, parent, guardSession);
  const buttonTid = files.prefix + ';btnDownload';
  const workspace = main?.Items?.Workspace;
  const card = workspace?.getActiveTab?.();
  const form = card?.Controller?.FController;
  const sender = form?.FFileSenderManager;
  const archiveLoader = {allowArchiveLoader: true};
  function archiveCount(expected) {
    files.guard({allowArchiveLoader: expected !== 0});
    const tabs = workspace.items?.items;
    need(Array.isArray(tabs) && tabs.includes(card), 'The open Files tabs cannot be verified');
    const count = sender.FCurrentArchivingCount;
    need(expected === undefined ? count === 0 || count === 1 : count === expected,
      'The original Files tab has an unexpected archive count');
    for (const tab of tabs) {
      const controller = tab?.Controller?.FController;
      const manager = controller?.FFileSenderManager;
      if (!manager && controller?.constructor?.name !== 'FileStorageForm') continue;
      if (tab !== card) {
        need(manager && manager !== sender && manager.FCurrentArchivingCount === 0, 'Another Files tab is archiving');
      } else if (expected !== 0) continue;
      const views = [manager.FDownloadViewController, manager.FArchiveViewController,
        manager.FArchiveManager?.FArchiveViewController, controller.FArchiveManager?.FArchiveViewController];
      for (const view of views) {
        const loaders = view?.FFileLoaders;
        need(loaders === undefined || Array.isArray(loaders) && loaders.length === 0, 'Another download is active');
      }
    }
    return count;
  }
  function guard(menu = null) {
    files.guard();
    const layers = rt.classifyOverlays({prep});
    need(![...layers.foreignDialogs, ...layers.menus, ...layers.blockingMasks]
      .some(el => el !== menu && !el.closest('.x-hidden-offsets')), 'An unrelated Studio overlay appeared');
  }
  function selection(options) {
    const rows = files.contents(false, options);
    const selected = files.view(options)?.getSelectionModel?.()?.getSelection?.();
    need(Array.isArray(selected) && selected.length === paths.length && paths.every(path => selected.some(row =>
      rows.includes(row) && row.data.Type === 0 && row.data.FilePath === path))
      && rows.every(row => row.data.Checked !== true || selected.includes(row)), 'The selection differs from the requested files');
  }
  async function until(probe, options) {
    while (Date.now() < deadline - 1200) {
      files.guard(options);
      if (probe()) return;
      await new Promise(resolve => setTimeout(resolve, 70));
    }
    throw Error('The Files table did not settle');
  }
  function split() {
    const cmp = native(control(files.root, buttonTid));
    need(cmp?.$className === 'Ext.button.Split' && cmp.isDisabled?.() === false, 'The Files download split button is unavailable');
    return cmp;
  }
  function menuFor(cmp) {
    const menu = cmp.getMenu?.();
    const root = menu?.el?.dom;
    return menu?.$className === 'Ext.menu.Menu' && root?.getAttribute('data-tid') === buttonTid + ';mn'
      && visible(root) ? root : null;
  }

  return async command => {
    let storage, clean = command === 'prepare', attempted = false;
    try {
      if (command === 'confirm') {
        archiveCount();
        selection(archiveLoader);
        return true;
      }
      if (command === 'click') {
        files.guard();
        const cmp = split();
        const menu = menuFor(cmp);
        need(menu, 'The Files download menu changed');
        guard(menu);
        selection();
        const item = control(menu, files.prefix + ';mniDownloadAsArchive', 'Скачать ZIP');
        need(native(item)?.isDisabled?.() === false, 'ZIP download is unavailable');
        archiveCount(0);

        let returned = false, started = false, ambiguous = false, link;
        const sample = () => {
          const count = archiveCount();
          need(!started || count === 1, 'The archive completed before the download link was observed');
          if (count === 1) started = true;
          return count;
        };
        const capture = ({target}) => {
          if (!(target instanceof HTMLAnchorElement) || !target.hasAttribute('download')) return;
          try {
            need(returned && !link && sample() === 1, 'The archive link is missing its start or is ambiguous');
            selection(archiveLoader);
            const url = target.href;
            need(target.download === task.fileName && url.startsWith('blob:' + task.binding.origin + '/'),
              'The observed archive link does not match the request');
            link = {url, observedAt: Date.now()};
          } catch { ambiguous = true; }
        };
        document.addEventListener('click', capture, true);
        try {
          attempted = true;
          item.click();
          returned = true;
          await until(() => {
            need(!ambiguous, 'The archive link is ambiguous');
            if (link) {
              archiveCount();
              return true;
            }
            sample();
            return false;
          }, archiveLoader);
        } finally { document.removeEventListener('click', capture, true); }
        return link;
      }
      if (command === 'prepare') archiveCount(0);
      else await until(() => archiveCount() === 0, archiveLoader);
      guard();
      need(typeof globalThis.crypto?.subtle?.digest === 'function', 'A secure browser context is required for archive verification');
      storage = await conn.Session.get_FileStorage();
      const {refresh, snapshot} = readback(rt, {files: () => files, storage: () => storage, parent: () => parent, guard, until,
        releaseFailed: () => { clean = false; }});
      await refresh();
      selection();
      const {stamp, rows} = await snapshot();
      const evidence = await Promise.all([...rows].map(async ([path, entry]) => {
        const sha256 = entry.bytes && Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', entry.bytes)),
          byte => byte.toString(16).padStart(2, '0')).join('');
        return {path, type: entry.type, size: entry.size, time: entry.time, sha256};
      }));
      guard();
      selection();
      const entries = paths.map(path => {
        const row = evidence.find(entry => entry.path === path);
        need(row?.type === 0 && row.sha256, 'A selected file could not be verified');
        return {name: path.slice(parent.length + 1), size: row.size, sha256: row.sha256};
      });
      if (command === 'prepare') {
        archiveCount(0);
        const cmp = split();
        need(typeof cmp.showMenu === 'function', 'ZIP download menu is unavailable');
        clean = false;
        cmp.showMenu();
        await until(() => menuFor(cmp));
      } else archiveCount(0);
      return {entries, stamp, evidence, prefix: files.prefix};
    } catch (error) {
      return {clean, attempted, reason: String(error.message).slice(0, 240)};
    }
  };
}

function validateDownload(operation, outcome) {
  const {fileName, entries, downloadBinding, package_saved} = outcome.output ?? {};
  const {paths} = operation.parameters;
  if (outcome.status !== 'SUCCEEDED' || outcome.phase !== 'downloaded' || outcome.operation_id !== operation.id
    || outcome.action_key !== actionKey || outcome.action_revision !== operation.action.revision
    || outcome.effect_possible !== true || outcome.cleanup_complete !== true || outcome.error !== null
    || package_saved !== false || fileName !== operation.checkpoint.fileName
    || downloadBinding !== operation.browserTask.downloadBinding || Object.keys(outcome.output).length !== 4
    || !Array.isArray(entries) || entries.length !== paths.length || entries.some((entry, index) =>
      !entry || Object.keys(entry).length !== 3 || entry.name !== posix.basename(paths[index])
      || !Number.isSafeInteger(entry.size) || entry.size < 0
      || typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256))
    || entries.reduce((total, entry) => total + entry.size, 0) > 8 * 1024 * 1024) throw Error(uncertainCode);
}

async function finalizeZip(operation, outcome) {
  const {exportPaths: paths, checkpoint, parameters} = operation;
  if (outcome.status !== 'SUCCEEDED') {
    await cleanupCubeExport(operation, {settled: outcome.cleanup_complete});
    return outcome;
  }
  validateDownload(operation, outcome);
  const verified = () => ({...outcome, phase: 'verified', output: operation.verifiedZip});
  if (operation.verifiedZip) return verified();

  const expectDirectory = async (path, expected) => {
    const stat = await lstat(path);
    if (!stat.isDirectory() || !sameInode(stat, expected)) throw Error('The archive artifacts directory changed');
  };
  const verifyParents = async () => {
    await expectDirectory(paths.artifactDir, operation.exportParents.artifact);
    await expectDirectory(paths.exportDir, operation.exportParents.export);
  };
  const destination = join(paths.exportDir, checkpoint.fileName);
  let published;
  try {
    await verifyParents();
    await expectDirectory(paths.tempDir, operation.exportTemp);
    const handle = await open(paths.tempDownloadPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let stat, bytes;
    try {
      stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size < 22 || stat.size > maxZipBytes) throw Error('Archive size is invalid');
      bytes = Buffer.alloc(stat.size);
      for (let offset = 0; offset < bytes.length;) {
        const {bytesRead} = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) throw Error('The downloaded archive is incomplete');
        offset += bytesRead;
      }
      if (!sameFile(stat, await handle.stat())) throw Error('The downloaded archive changed');
    } finally { await handle.close(); }
    verifyStorageZip(bytes, outcome.output.entries);
    await verifyParents();
    await expectDirectory(paths.tempDir, operation.exportTemp);
    if (!sameFile(stat, await lstat(paths.tempDownloadPath))) throw Error('The verified archive changed');
    await link(paths.tempDownloadPath, destination);
    published = stat;
    await cleanupCubeExport(operation, {settled: true});
    operation.zipFile = stat;
    operation.verifiedZip = {paths: parameters.paths, relative_path: 'storage-zips/' + checkpoint.fileName,
      bytes: stat.size, sha256: hash(bytes), package_saved: false};
    return verified();
  } catch {
    let cleanupComplete = true;
    if (published) {
      try {
        await verifyParents();
        if (sameInode(published, await lstat(destination))) await unlink(destination);
      } catch {
        cleanupComplete = false;
      }
    }
    try {
      await cleanupCubeExport(operation, {settled: true});
    } catch {
      cleanupComplete = false;
    }
    return {...outcome, status: cleanupComplete ? 'FAILED' : 'AMBIGUOUS', cleanup_complete: cleanupComplete, output: {},
      error: cleanupComplete
        ? {code: 'STORAGE_ZIP_REFUSED', message: 'The downloaded ZIP could not be published at the verified destination.'}
        : {code: uncertainCode, message: inspectInstruction}};
  }
}
