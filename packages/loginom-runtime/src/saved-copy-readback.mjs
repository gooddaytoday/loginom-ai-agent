import { createHash } from 'node:crypto';
import { savedPackagePath } from '../client/lib/write-outcome.mjs';

export async function savedCopyDigest(context, path) {
  if (!savedPackagePath(path)) return null;
  const page = context.pages()[0];
  if (!page) return null;
  const encoded = await readSavedBytes(page, { path, limit: 1_048_576 }).catch(() => null);
  return encoded ? createHash('sha256').update(Buffer.from(encoded, 'base64')).digest('hex') : null;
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
      if (await stream.Size !== size || !ownsSession()) return null;
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 16384)
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
      return ownsSession() ? btoa(binary) : null;
    } finally {
      await ReleaseObject(stream, true);
    }
  }, input);
}
