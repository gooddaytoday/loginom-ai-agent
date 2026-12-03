import { createHash, randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { savedPackagePath } from '../client/lib/write-outcome.mjs';
import { maxPackageBytes } from './package-folder-path.mjs';

// A digest describes the opened streams. A replacement with the same size and timestamp
// can leave those streams readable after their file is no longer at this path.
export async function savedCopyDigest(context, path, { limit = maxPackageBytes, sizedOnly = false, ...binding } = {}) {
  if (!savedPackagePath(path)) return null;
  const page = context.pages()[0];
  if (!page) return null;
  const encoded = await readSavedBytes(page, { path, limit, ...binding, verifyStableStream: !sizedOnly }).catch(() => null);
  return encoded ? createHash('sha256').update(Buffer.from(encoded, 'base64')).digest('hex') : null;
}

export async function savedCopySnapshot(context, path, binding = {}) {
  if (!savedPackagePath(path)) return null;
  const page = context.pages()[0];
  if (!page) return null;
  const read = async () => {
    const handle = await page.evaluateHandle(savedFile, { ...binding, path, verifyStableStream: true, snapshot: true });
    try {
      const version = await handle.evaluate(value => !value || value.missing ? value : {size:value.size,time:value.time});
      if (!version || version.missing) return version;
      const hash = createHash('sha256');
      let remaining = version.size;
      while (remaining > 0) {
        const count = Math.min(1024 * 1024, remaining);
        const chunk = Buffer.from(await handle.evaluate((reader, count) => reader.read(count), count), 'base64');
        if (chunk.length !== count) return null;
        hash.update(chunk);
        remaining -= count;
      }
      return await handle.evaluate(reader => reader.stable()) ? { ...version, sha256: hash.digest('hex') } : null;
    } finally {
      try { await handle.evaluate(reader => reader?.close?.()); }
      finally { await handle.dispose(); }
    }
  };
  try {
    const first = await read();
    const fresh = first && await read();
    if (first?.missing && fresh?.missing) return fresh;
    if (first && fresh && !first.missing && !fresh.missing &&
        fresh.sha256 === first.sha256 && fresh.size === first.size && fresh.time === first.time) return fresh;
  } catch {
    // An interrupted or unbound stream is never an accepted version.
  }
  return null;
}

// Retain the operation's evidence even if its IPC reply is lost. Bind the hash
// to the receipt only when the first read matches every module of that Save.
export async function recordSavedWriteProof(directory, receipt, reply, verifiedDigest) {
  const proof = receipt?.saveProof;
  const operationId = receipt?.operationID;
  const fields = reply?._meta?.loginomFields;
  const metadata = reply?._meta?.loginom;
  if (!proof || !/^[a-f0-9-]{36}$/.test(proof.id) || !receipt.fresh || !savedPackagePath(proof.path)
    || typeof operationId !== 'string' || fields?.state !== 'settled' || fields.operationId !== operationId
    || fields.step?.outcome !== 'completed' || fields.step.save?.operationId !== operationId
    || fields.step.save.path !== proof.path
    || metadata?.kind !== 'save' || metadata.status !== 'SUCCEEDED' || metadata.operationId !== operationId) return;
  const readback = Array.isArray(metadata.evidence) && metadata.evidence.find(item => item?.kind === 'savedFileRead');
  const graph = fields.savedPackageGraph;
  const matched = readback?.scope === 'package' && readback.workflowGuidMatch === true
    && graph?.status === 'compared' && graph.scope === 'activeWorkflow'
    && graph.saveOperationId === operationId && graph.packagePath === proof.path
    && Array.isArray(graph.changes) && graph.changes.length === 0 && !fields.omitted?.['savedPackageGraph.changes']
    && Array.isArray(graph.uncheckedSorting) && graph.uncheckedSorting.length === 0
    && !fields.omitted?.['savedPackageGraph.uncheckedSorting'];
  const digest = matched && /^[a-f0-9]{64}$/.test(verifiedDigest ?? '') && verifiedDigest === readback.file?.hash
    ? verifiedDigest : undefined;
  const destination = join(directory, 'saved-write-' + proof.id + '.json');
  const temporary = destination + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify({ version: 2, step: fields.step, ...(digest && { digest }) }),
      { flag: 'wx', mode: 0o600, flush: true });
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}

export function readSavedBytes(page, input) {
  return page.evaluate(savedFile, input);
}

async function savedFile({ path, limit = Number.MAX_SAFE_INTEGER, origin, pathname, username, unsizedStream, verifyStableStream, copy, snapshot }) {
  const active = () => globalThis.bg?.app?.Application?.FInstance?.FMainForm?.FMapTree?.FServerConnection;
  const connection = active();
  const session = connection?.Session;
  const ownsSession = () => !!session && connection?.Connected && !!connection.UserName
    && active() === connection && connection.Session === session
    && (origin === undefined || (location.origin === origin && connection.UserName === username))
    && (pathname === undefined || location.pathname === pathname);
  if (!ownsSession()) return null;
  const storage = await session.get_FileStorage();
  if (!ownsSession()) return null;
  const fileVersion = async () => {
    const info = await storage.GetFileInfo(path);
    if (!info) return null;
    try {
      const size = await info.Size;
      let time;
      if (verifyStableStream) {
        try { time = Date.prototype.getTime.call(await info.Time); } catch {}
      }
      return { size, time };
    } finally { await ReleaseObject(info, true); }
  };
  const before = await fileVersion();
  const size = before?.size;
  if (snapshot && !before && ownsSession() && await storage.FileExists(path) === false && ownsSession())
    return {missing:true};
  if (!ownsSession() || !Number.isSafeInteger(size) || size < 1 || size > limit) return null;
  if (snapshot && !Number.isFinite(before.time)) return null;
  const denyWrite = bg.TBGShareFileMode?.sfmShareDenyWrite;
  if (verifyStableStream && !Number.isInteger(denyWrite)) return null;
  const open = () => !ownsSession() ? null : verifyStableStream
    ? storage.OpenFile(path, bg.TBGFileOpenMode.fomRead, denyWrite)
    : storage.OpenFile(path, bg.TBGFileOpenMode.fomRead);
  const encode = bytes => {
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 16384)
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
    return btoa(binary);
  };
  if (snapshot) {
    const stream = await open();
    if (!stream) return null;
    const close = () => ReleaseObject(stream, true);
    try {
      const streamSize = await stream.Size;
      if (ownsSession() && (streamSize === undefined || streamSize === size)) return {
        size, time: before.time, close,
        async read(count) {
          if (!ownsSession()) throw Error('Loginom file reader changed');
          const bytes = new Uint8Array(count);
          await stream.ReadBuffer(bytes);
          if (!ownsSession()) throw Error('Loginom file reader changed');
          return encode(bytes);
        },
        async stable() {
          if (!ownsSession() || (streamSize !== undefined && await stream.Size !== size)) return false;
          const current = await fileVersion();
          if (!ownsSession() || current?.size !== size || current.time !== before.time) return false;
          for (const stage of copy?.missingPaths ?? []) {
            if (!ownsSession() || await storage.FileExists(stage) !== false) return false;
          }
          return ownsSession();
        },
      };
    } catch (error) {
      await close();
      throw error;
    }
    await close();
    return null;
  }
  const readStream = async () => {
    const stream = await open();
    if (!stream) return null;
    try {
      const streamSize = await stream.Size;
      const sized = streamSize !== undefined;
      if (!ownsSession() || (sized ? streamSize !== size : !unsizedStream && !verifyStableStream)) return null;
      const bytes = new Uint8Array(size);
      await stream.ReadBuffer(bytes);
      if (!ownsSession()) return null;
      if (sized && await stream.Size !== size) return null;
      if (verifyStableStream || !sized) {
        // Check the path before releasing the deny-write stream. Size on the stream describes its opened version.
        const current = await fileVersion();
        // Copy recovery also has the SHA-256 recorded when the copy was admitted.
        if (current?.size !== size || verifyStableStream &&
            ((!copy && !sized && !Number.isFinite(before.time)) || current.time !== before.time)) return null;
      }
      return bytes;
    } finally {
      await ReleaseObject(stream, true);
    }
  };
  const first = await readStream();
  if (!first || !ownsSession()) return null;
  if (verifyStableStream) {
    const fresh = await readStream();
    if (!fresh || !fresh.every((byte, index) => byte === first[index])) return null;
  }
  for (const stage of copy?.missingPaths ?? []) {
    if (!ownsSession() || await storage.FileExists(stage) !== false) return null;
  }
  return ownsSession() ? encode(first) : null;
}
