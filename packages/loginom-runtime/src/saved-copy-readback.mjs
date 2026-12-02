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

// A confirmed Save may outlive its IPC reply. Keep the already observed file
// hash with the exact write admission, outside the browser profile.
export async function recordSavedWriteProof(directory, receipt, reply) {
  const proof = receipt?.saveProof;
  const operationId = receipt?.operationID;
  const fields = reply?._meta?.loginomFields;
  const metadata = reply?._meta?.loginom;
  const readback = Array.isArray(metadata?.evidence) && metadata.evidence.find(item => item?.kind === 'savedFileRead');
  if (!proof || !/^[a-f0-9-]{36}$/.test(proof.id) || !receipt.fresh || !savedPackagePath(proof.path)
    || typeof operationId !== 'string' || fields?.state !== 'settled' || fields.operationId !== operationId
    || fields.step?.outcome !== 'completed' || fields.step.save?.operationId !== operationId
    || fields.step.save.path !== proof.path
    || metadata?.kind !== 'save' || metadata.status !== 'SUCCEEDED' || metadata.operationId !== operationId
    || !/^[a-f0-9]{64}$/.test(readback?.file?.hash ?? '')) return;
  const destination = join(directory, 'saved-write-' + proof.id + '.json');
  const temporary = destination + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify({ digest: readback.file.hash, step: fields.step }),
      { flag: 'wx', mode: 0o600, flush: true });
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}

export function readSavedBytes(page, input) {
  return page.evaluate(async ({ path, limit, origin, username }) => {
    const active = () => globalThis.bg?.app?.Application?.FInstance?.FMainForm?.FMapTree?.FServerConnection;
    const connection = active();
    const session = connection?.Session;
    const ownsSession = () => !!session && connection?.Connected && !!connection.UserName
      && active() === connection && connection.Session === session
      && (origin === undefined || (location.origin === origin && connection.UserName === username));
    if (!ownsSession()) return null;
    const storage = await session.get_FileStorage();
    if (!ownsSession()) return null;
    const info = await storage.GetFileInfo(path);
    if (!info) return null;
    let size;
    try { size = await info.Size; } finally { await ReleaseObject(info, true); }
    if (!ownsSession() || !Number.isSafeInteger(size) || size < 1 || size > limit) return null;
    const stream = await storage.OpenFile(path, bg.TBGFileOpenMode.fomRead);
    if (!stream) return null;
    try {
      if (await stream.Size !== size || !ownsSession()) return null;
      const bytes = new Uint8Array(size);
      await stream.ReadBuffer(bytes);
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 16384)
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
      return ownsSession() ? btoa(binary) : null;
    } finally {
      await ReleaseObject(stream, true);
    }
  }, input);
}
