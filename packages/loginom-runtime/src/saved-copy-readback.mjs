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
  return page.evaluate(async ({ path, limit, origin, pathname, username, unsizedStream, verifyStableStream, copy }) => {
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
    if (!ownsSession() || !Number.isSafeInteger(size) || size < 1 || size > limit) return null;
    const denyWrite = bg.TBGShareFileMode?.sfmShareDenyWrite;
    if (verifyStableStream && !Number.isInteger(denyWrite)) return null;
    const readStream = async () => {
      if (!ownsSession()) return null;
      const stream = verifyStableStream
        ? await storage.OpenFile(path, bg.TBGFileOpenMode.fomRead, denyWrite)
        : await storage.OpenFile(path, bg.TBGFileOpenMode.fomRead);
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
    let binary = '';
    for (let offset = 0; offset < first.length; offset += 16384)
      binary += String.fromCharCode(...first.subarray(offset, offset + 16384));
    return ownsSession() ? btoa(binary) : null;
  }, input);
}
