import { createHash } from 'node:crypto';
import { savedPackagePath } from '../client/lib/write-outcome.mjs';

export async function savedCopyDigest(context, path) {
  if (!savedPackagePath(path)) return null;
  const page = context.pages()[0];
  if (!page) return null;
  const encoded = await readSavedBytes(page, { path, limit: 1_048_576, verifyUnsizedStream: true }).catch(() => null);
  return encoded ? createHash('sha256').update(Buffer.from(encoded, 'base64')).digest('hex') : null;
}

export function readSavedBytes(page, input) {
  return page.evaluate(async ({ path, limit, origin, username, unsizedStream, verifyUnsizedStream }) => {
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
    const readStream = async () => {
      const size = await fileSize();
      if (!ownsSession() || !Number.isSafeInteger(size) || size < 1 || size > limit) return null;
      const stream = await storage.OpenFile(path, bg.TBGFileOpenMode.fomRead);
      if (!stream) return null;
      try {
        const streamSize = await stream.Size;
        const sized = streamSize !== undefined;
        if ((sized ? streamSize !== size : !unsizedStream && !verifyUnsizedStream) || !ownsSession()) return null;
        const bytes = new Uint8Array(size);
        await stream.ReadBuffer(bytes);
        const sizeAfterRead = sized ? await stream.Size : await fileSize();
        return sizeAfterRead === size && ownsSession() ? { bytes, sized } : null;
      } finally {
        await ReleaseObject(stream, true);
      }
    };
    const first = await readStream();
    if (!first || !ownsSession()) return null;
    if (!first.sized && verifyUnsizedStream) {
      // A stream opened before a same-size replacement can still return the old bytes.
      const fresh = await readStream();
      if (!fresh || fresh.bytes.length !== first.bytes.length ||
          !fresh.bytes.every((byte, index) => byte === first.bytes[index])) return null;
    }
    let binary = '';
    for (let offset = 0; offset < first.bytes.length; offset += 16384)
      binary += String.fromCharCode(...first.bytes.subarray(offset, offset + 16384));
    return ownsSession() ? btoa(binary) : null;
  }, input);
}
