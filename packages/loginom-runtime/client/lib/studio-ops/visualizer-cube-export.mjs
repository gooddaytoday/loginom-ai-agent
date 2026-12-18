import {createHash} from 'node:crypto';
import {constants, lstatSync} from 'node:fs';
import {link, lstat, mkdir, open, readdir, rm, rmdir, unlink} from 'node:fs/promises';
import {basename, isAbsolute, join, resolve} from 'node:path';

export const cubeExportFormats = ['xlsx', 'html'];
export const cubeExportFilePattern = '^(?!\\.)(?!.*\\.\\.)[A-Za-z0-9._-]{1,64}$';
export const cubeExportMaxSize = 25 * 1024 * 1024;
const hash = value => createHash('sha256').update(value).digest('hex');
const directoryInvalid = 'CUBE_EXPORT_DIRECTORY_INVALID';
const invalidSignature = 'CUBE_EXPORT_INVALID_SIGNATURE';
const interrupted = 'CUBE_EXPORT_INTERRUPTED';
const sameInode = (a, b) => a && b && a.dev === b.dev && a.ino === b.ino;
const sameFile = (a, b) => b?.isFile() && sameInode(a, b)
  && a.size === b.size && a.mtimeMs === b.mtimeMs;

export function prepareCubeExport({format, file_name, operation_id}, {artifacts, sessionId}) {
  if (!cubeExportFormats.includes(format)) throw Error('CUBE_EXPORT_FORMAT_INVALID');
  if (file_name !== undefined && (typeof file_name !== 'string' || !new RegExp(cubeExportFilePattern).test(file_name)))
    throw Error('CUBE_EXPORT_FILE_NAME_INVALID');
  if (typeof artifacts !== 'string' || !isAbsolute(artifacts) || artifacts.includes('\0'))
    throw Error(directoryInvalid);
  const artifactDir = resolve(artifacts);
  const exportDir = join(artifactDir, 'cube-exports');
  const tempDir = join(exportDir, '.tmp-' + hash(sessionId + ':' + operation_id).slice(0, 16));
  const stem = (file_name ?? 'cube').replace(/\.[A-Za-z0-9_-]*$/, '');
  return {artifactDir, exportDir, tempDir, tempDownloadPath: join(tempDir, 'cube.' + format), fileName: stem + '.' + format};
}

function missing(error) {
  if (error.code !== 'ENOENT') throw error;
}

async function directory(path, expected) {
  const stat = await lstat(path);
  if (!stat.isDirectory() || (expected && !sameInode(expected, stat))) throw Error(directoryInvalid);
  return stat;
}

async function checkParents({exportPaths, exportParents}) {
  await directory(exportPaths.artifactDir, exportParents.artifact);
  await directory(exportPaths.exportDir, exportParents.export);
}

export async function beforeCubeExport(operation) {
  const paths = operation.exportPaths;
  if (!paths) return;
  try {
    const artifact = await directory(paths.artifactDir);
    await mkdir(paths.exportDir, {mode: 0o700}).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    const output = await directory(paths.exportDir);
    operation.exportParents = {artifact, export: output};
    await checkParents(operation);
    await mkdir(paths.tempDir, {mode: 0o700});
    operation.exportTemp = await directory(paths.tempDir);
  } catch {
    throw Error(directoryInvalid);
  }
}

export async function cleanupCubeExport(operation, {settled = false} = {}) {
  if (!operation.exportTemp) return;
  const {tempDir} = operation.exportPaths;
  await checkParents(operation);
  const stat = await lstat(tempDir).catch(missing);
  if (stat) {
    if (!stat.isDirectory()) throw Error(directoryInvalid);
    if (sameInode(operation.exportTemp, stat) && !operation.exportTempCleared) {
      await rm(tempDir, {recursive: true, force: true});
    } else if (settled && operation.exportTempCleared) {
      // Playwright may recreate the private download path after an aborted call.
      const {tempDownloadPath} = operation.exportPaths;
      const names = await readdir(tempDir);
      if (names.some(name => name !== basename(tempDownloadPath))) throw Error(directoryInvalid);
      await directory(tempDir, stat);
      if (names.length) await unlink(tempDownloadPath);
      await rmdir(tempDir);
    } else {
      throw Error(directoryInvalid);
    }
    if (await lstat(tempDir).catch(missing)) throw Error(directoryInvalid);
  }
  operation.exportTempCleared = true;
}

function hasWorkbookEntries(bytes) {
  if (bytes.length < 22 || bytes.readUInt32LE(0) !== 0x04034b50) return false;
  // EOCD is within one maximum-length ZIP comment of the end of the file.
  const limit = Math.max(0, bytes.length - 22 - 65535);
  for (let end = bytes.length - 22; end >= limit; end--) {
    if (bytes.readUInt32LE(end) !== 0x06054b50 || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length) continue;
    const count = bytes.readUInt16LE(end + 10);
    let offset = bytes.readUInt32LE(end + 16);
    const start = offset;
    if (bytes.readUInt32LE(end + 4) !== 0 || bytes.readUInt16LE(end + 8) !== count
        || start + bytes.readUInt32LE(end + 12) !== end) return false;
    const names = new Set();
    for (let index = 0; index < count; index++) {
      if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) return false;
      const length = bytes.readUInt16LE(offset + 28);
      const next = offset + 46 + length + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
      if (next > end || bytes.readUInt16LE(offset + 34) !== 0) return false;
      const name = bytes.subarray(offset + 46, offset + 46 + length);
      const local = bytes.readUInt32LE(offset + 42);
      if (local + 30 + length > start || bytes.readUInt32LE(local) !== 0x04034b50
          || bytes.readUInt16LE(local + 26) !== length
          || !bytes.subarray(local + 30, local + 30 + length).equals(name)
          || local + 30 + length + bytes.readUInt16LE(local + 28) + bytes.readUInt32LE(offset + 20) > start)
        return false;
      names.add(name.toString('utf8'));
      offset = next;
    }
    return offset === end && names.has('[Content_Types].xml') && names.has('xl/workbook.xml');
  }
  return false;
}

function validHtml(bytes) {
  if (bytes.includes(0)) return false;
  try {
    const html = new TextDecoder('utf-8', {fatal: true}).decode(bytes).trimStart();
    return /^(?:<!doctype\s+html\b[^>]*>|<(?:html|table)(?=[\s>])[^>]*>)/i.test(html);
  } catch {
    return false;
  }
}

async function readDownload(path, stat) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!sameFile(stat, await handle.stat())) throw Error(invalidSignature);
    const data = Buffer.alloc(stat.size);
    for (let offset = 0; offset < data.length;) {
      const {bytesRead} = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) throw Error(invalidSignature);
      offset += bytesRead;
    }
    if (!sameFile(stat, await handle.stat())) throw Error(invalidSignature);
    return data;
  } finally {
    await handle.close();
  }
}

export function validateCubeExport(operation, receipt) {
  const proof = operation.verifiedExport;
  if (!proof || JSON.stringify(receipt) !== JSON.stringify(proof)
      || !sameFile(operation.exportFile.stat, lstatSync(operation.exportFile.path, {throwIfNoEntry: false}))
      || lstatSync(operation.exportPaths.tempDir, {throwIfNoEntry: false})) throw Error('CUBE_MANAGE_UNCONFIRMED');
}

export async function finalizeCubeExport(operation, outcome) {
  if (!operation.exportPaths) return outcome;
  if (outcome.status !== 'SUCCEEDED') {
    await cleanupCubeExport(operation, {settled: true});
    return outcome;
  }
  operation.studioOp.validateDownload(operation, outcome);
  const verified = () => {
    validateCubeExport(operation, operation.verifiedExport);
    return {...outcome, phase: 'verified', output: {...outcome.output, export: operation.verifiedExport}};
  };
  if (operation.verifiedExport) return verified();

  const {tempDir, tempDownloadPath, exportDir, fileName} = operation.exportPaths;
  const {format} = operation.parameters;
  let published;
  try {
    await checkParents(operation);
    if (operation.exportTempCleared || !operation.exportTemp || !await lstat(tempDir).catch(missing)) throw Error(interrupted);
    await directory(tempDir, operation.exportTemp);
    const stat = await lstat(tempDownloadPath).catch(missing);
    if (!stat) throw Error(interrupted);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > cubeExportMaxSize) throw Error(invalidSignature);
    const data = await readDownload(tempDownloadPath, stat);
    if (!(format === 'xlsx' ? hasWorkbookEntries(data) : validHtml(data))) throw Error(invalidSignature);

    const stem = fileName.slice(0, -format.length - 1);
    let name = fileName;
    for (let suffix = 2;; suffix++) {
      await checkParents(operation);
      await directory(tempDir, operation.exportTemp);
      if (!sameFile(stat, await lstat(tempDownloadPath))) throw Error(invalidSignature);
      const path = join(exportDir, name);
      try {
        await link(tempDownloadPath, path);
        published = {path, stat};
        break;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        name = stem + '-' + suffix + '.' + format;
      }
    }
    await cleanupCubeExport(operation, {settled: true});
    operation.exportFile = published;
    operation.verifiedExport = {
      format, file_name: name, relative_path: 'cube-exports/' + name,
      size_bytes: data.length, sha256: hash(data), signature_verified: true, temp_cleaned: true,
      repeat_headers: outcome.output.export.repeat_headers,
    };
    return verified();
  } catch (error) {
    if (published) {
      await checkParents(operation);
      if (sameInode(published.stat, await lstat(published.path).catch(missing))) await unlink(published.path);
      delete operation.verifiedExport;
    }
    await cleanupCubeExport(operation, {settled: true});
    const code = [interrupted, invalidSignature, directoryInvalid].includes(error.message) ? error.message
      : error.code === 'ELOOP' ? invalidSignature : 'CUBE_EXPORT_FAILED';
    return {...outcome, status: 'NOT_APPLIED', phase: 'preconditions', output: {}, effect_possible: false,
      cleanup_complete: true, error: {code, message: code}};
  }
}

// Runs in the Playwright VM. The caller supplies the target surface steps and admitted path.
export async function downloadCubeExport(page, task, ui, view) {
  await ui.click('enter_view', view);
  const button = await ui.wait('export_button', view);
  if (button.disabled) return {refusal: 'CUBE_EXPORT_UNAVAILABLE'};
  await ui.wait('export_menu', view);
  const point = await ui.wait('export_format', task.parameters.format);
  const timeout = task.deadline - Date.now() - 5000;
  if (timeout <= 0) throw Error('Cube download deadline exceeded');
  const waiting = page.waitForEvent('download', {timeout});
  ui.markEffect();
  const [delivery, click] = await Promise.allSettled([waiting, ui.mouse(point)]);
  if (delivery.status === 'rejected') throw delivery.reason;
  const download = delivery.value;
  try {
    if (click.status === 'rejected') throw click.reason;
    await download.saveAs(task.tempDownloadPath);
    if (await download.failure()) throw Error('Cube download failed');
    return {export: {format: task.parameters.format, file_name: task.fileName, repeat_headers: button.repeat_headers}};
  } finally {
    await download.delete().catch(() => {});
  }
}
