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
  return page.evaluate(async ({ path, limit, origin, username, unsizedStream }) => {
    const active = () => globalThis.bg?.app?.Application?.FInstance?.FMainForm?.FMapTree?.FServerConnection;
    const connection = active();
    const session = connection?.Session;
    const ownsSession = () => !!session && connection?.Connected && !!connection.UserName
      && active() === connection && connection.Session === session
      && (origin === undefined || (location.origin === origin && connection.UserName === username));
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
