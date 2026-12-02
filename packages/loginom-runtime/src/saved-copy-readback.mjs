import { createHash, randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { savedPackagePath } from '../client/lib/write-outcome.mjs';

export async function savedCopyDigest(context, path, { limit = 1_048_576, ...binding } = {}) {
  if (!savedPackagePath(path)) return null;
  const page = context.pages()[0];
  if (!page) return null;
  const encoded = await readSavedBytes(page, { path, limit, ...binding }).catch(() => null);
  return encoded ? createHash('sha256').update(Buffer.from(encoded, 'base64')).digest('hex') : null;
}

// A confirmed Save may outlive its IPC reply. A file hash can settle it only
// when the first read also matches every module of the exact Save admission.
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
  return page.evaluate(async ({ path, limit, origin, pathname, username, unsizedStream }) => {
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
    const fileSize = async () => {
      const info = await storage.GetFileInfo(path);
      if (!info) return null;
      try { return await info.Size; } finally { await ReleaseObject(info, true); }
    };
    const size = await fileSize();
    if (!ownsSession() || !Number.isSafeInteger(size) || size < 1 || size > limit) return null;
    const stream = await storage.OpenFile(path, bg.TBGFileOpenMode.fomRead);
    if (!stream) return null;
    try {
      // Some servers' FileStorage streams report no Size. Only a plain read (`unsizedStream`) goes on without it: the
      // file's size, taken again after the read, must still be the size read, so a grown file is not read as its
      // prefix. A Save readback does not, since a same-size replacement after OpenFile would read as unchanged.
      const streamSize = await stream.Size;
      if ((streamSize === undefined ? !unsizedStream : streamSize !== size) || !ownsSession()) return null;
      const bytes = new Uint8Array(size);
      await stream.ReadBuffer(bytes);
      const sizeAfterRead = streamSize === undefined ? await fileSize() : await stream.Size;
      if (sizeAfterRead !== size || !ownsSession()) return null;
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 16384)
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
      return ownsSession() ? btoa(binary) : null;
    } finally {
      await ReleaseObject(stream, true);
    }
  }, input);
}
