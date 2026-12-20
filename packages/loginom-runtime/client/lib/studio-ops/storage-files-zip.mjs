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
  const script = command => `(${surface.toString()})(${JSON.stringify(task)},${runtime.toString()},${session.toString()},
    ${table.toString()},${readback.toString()},${JSON.stringify(command)})`;
  let attempted = false;
  try {
    const before = await page.evaluate(script('prepare'));
    if (!before.entries) {
      return receipt(task, {actionKey, status: 'NOT_APPLIED', cleanupComplete: before.clean,
        code: 'STORAGE_ZIP_REFUSED', message: before.reason});
    }
    if (task.deadline - Date.now() <= 1500) throw Error('Archive download deadline elapsed');
    const downloads = [];
    const observe = download => { downloads.push(download); };
    page.on('download', observe);
    try {
      attempted = true;
      const url = await page.evaluate(script('click'));
      if (typeof url !== 'string') throw Error('The ZIP click did not identify a download URL');

      const matchesUrl = download => download.url() === url;
      const matching = () => downloads.filter(matchesUrl);
      if (!matching().length) {
        const remaining = task.deadline - Date.now() - 1500;
        if (remaining <= 0) throw Error('Archive download deadline elapsed');
        await page.waitForEvent('download', {predicate: matchesUrl, timeout: remaining});
      }
      const [download, duplicate] = matching();
      if (!download || duplicate || download.suggestedFilename() !== task.fileName) {
        throw Error('The ZIP download is missing or ambiguous');
      }
      try {
        const stream = await download.createReadStream();
        let size = 0;
        for await (const chunk of stream) {
          size += chunk.length;
          if (size > limit) throw Error('The archive exceeds the download limit');
        }
        if (matching().length !== 1) throw Error('The ZIP download became ambiguous');
        await download.saveAs(task.tempDownloadPath);
        if (await download.failure()) throw Error('Archive download failed');
      } finally {
        if (matching().length !== 1) throw Error('The ZIP download became ambiguous');
        await download.delete();
      }
    } finally { page.off('download', observe); }
    const after = await page.evaluate(script('verify'));
    if (JSON.stringify(before) !== JSON.stringify(after)) throw Error('The server folder changed during the download');
    return receipt(task, {actionKey, status: 'SUCCEEDED', phase: 'downloaded', effectPossible: true,
      output: {entries: before.entries, fileName: task.fileName, downloadBinding: task.downloadBinding}});
  } catch {
    return receipt(task, {actionKey, status: attempted ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible: attempted,
      cleanupComplete: false, code, message: 'Inspect the original archive download before continuing.'});
  }
}

async function zipSurface(task, runtime, session, table, readback, command) {
  const rt = runtime(task);
  const {need, native, control, visible} = rt;
  const {parent, paths, deadline} = task;
  const {guard: guardSession, main, conn, prep} = session(rt, task);
  const files = table(rt, main, parent, guardSession);
  const buttonTid = files.prefix + ';btnDownload';
  let storage, clean = true;
  function guard(menu = null) {
    files.guard();
    const layers = rt.classifyOverlays({prep});
    need(![...layers.foreignDialogs, ...layers.menus, ...layers.blockingMasks]
      .some(el => el !== menu && !el.closest('.x-hidden-offsets')), 'An unrelated Studio overlay appeared');
  }
  function selection() {
    const rows = files.contents();
    const selected = files.view()?.getSelectionModel?.()?.getSelection?.();
    need(Array.isArray(selected) && selected.length === paths.length && paths.every(path => selected.some(row =>
      rows.includes(row) && row.data.Type === 0 && row.data.FilePath === path))
      && rows.every(row => row.data.Checked !== true || selected.includes(row)), 'The selection differs from the requested files');
  }
  async function until(probe) {
    while (Date.now() < deadline - 1200) {
      files.guard();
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

  try {
    if (command === 'click') {
      files.guard();
      const cmp = split();
      const menu = menuFor(cmp);
      need(menu, 'The Files download menu changed');
      guard(menu);
      selection();
      const item = control(menu, files.prefix + ';mniDownloadAsArchive', 'Скачать ZIP');
      need(native(item)?.isDisabled?.() === false, 'ZIP download is unavailable');
      // A later click on a download link could come from a different transfer.
      const anchors = [];
      const capture = ({target}) => {
        if (target instanceof HTMLAnchorElement && target.hasAttribute('download')) {
          anchors.push({name: target.download, url: target.href});
        }
      };
      document.addEventListener('click', capture, true);
      try { item.click(); }
      finally { document.removeEventListener('click', capture, true); }
      const [anchor] = anchors;
      return anchors.length === 1 && anchor.name === task.fileName
        && anchor.url.startsWith('blob:' + task.binding.origin + '/') ? anchor.url : null;
    }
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
      const cmp = split();
      need(typeof cmp.showMenu === 'function', 'ZIP download menu is unavailable');
      clean = false;
      cmp.showMenu();
      await until(() => menuFor(cmp));
    }
    return {entries, stamp, evidence};
  } catch (error) {
    return {clean, reason: String(error.message).slice(0, 240)};
  }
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
  const refusal = async () => {
    await cleanupCubeExport(operation, {settled: true});
    return {...outcome, status: 'NOT_APPLIED', phase: 'preconditions', effect_possible: false, output: {},
      error: {code: 'STORAGE_ZIP_REFUSED', message: 'The downloaded ZIP could not be published at the verified destination.'}};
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
  } catch (error) {
    if (published) {
      await verifyParents();
      if (sameInode(published, await lstat(destination))) await unlink(destination);
    }
    return refusal();
  }
}
