export function storageFilesReadback(rt, {files, storage, parent, guard, until, releaseFailed}) {
  const {need, control, native} = rt;
  const maxBytes = 8 * 1024 * 1024;

  async function refresh() {
    guard();
    const generation = files().store().loadCount;
    need(Number.isSafeInteger(generation) && generation > 0, 'The Files load generation is unavailable');
    const button = control(files().root, files().prefix + ';btnRefresh');
    need(native(button)?.isDisabled?.() === false, 'Refresh is unavailable');
    button.click();
    await until(() => files().store().loadCount > generation && files().store().isLoading?.() === false);
    guard();
  }

  async function release(object) {
    try { await globalThis.ReleaseObject(object, true); }
    catch {
      releaseFailed();
      throw Error('A FileStorage resource could not be closed');
    }
  }

  async function stat(path) {
    guard();
    const info = await storage().GetFileInfo(path);
    need(info, 'The server file is unavailable');
    try {
      const size = await info.Size;
      const time = (await info.Time)?.getTime();
      need(Number.isSafeInteger(size) && size >= 0 && Number.isFinite(time), 'Invalid server file metadata');
      return {size, time};
    } finally { await release(info); }
  }

  async function read(path, budget) {
    const readMode = globalThis.bg?.TBGFileOpenMode?.fomRead;
    const denyWrite = globalThis.bg?.TBGShareFileMode?.sfmShareDenyWrite;
    need(Number.isInteger(readMode) && Number.isInteger(denyWrite) && typeof globalThis.ReleaseObject === 'function',
      'The native file read mode is unavailable');
    const meta = await stat(path);
    need(meta.size <= budget, 'The folder exceeds the file verification budget');
    guard();
    const stream = await storage().OpenFile(path, readMode, denyWrite);
    need(stream, 'The server file could not be opened');
    try {
      need(typeof stream.ReadBuffer === 'function', 'The server file could not be read');
      const bytes = new Uint8Array(meta.size);
      for (let offset = 0; offset < bytes.length; offset += 16384) {
        guard();
        await stream.ReadBuffer(bytes.subarray(offset, offset + 16384));
      }
      const after = await stat(path);
      need(meta.size === after.size && meta.time === after.time, 'The file changed during verification');
      return {...meta, bytes};
    } finally { await release(stream); }
  }

  async function absent(path) {
    const [file, directory] = await Promise.all([storage().FileExists(path), storage().DirectoryExists(path)]);
    guard();
    return file === false && directory === false;
  }

  function inventory() {
    return JSON.stringify(files().contents().map(({data: row}) => [
      row.FilePath, row.Type, row.Size, row.Time, row.ReadOnly, row.IsVirtual, row.IsFavoriteItem,
    ]).sort((a, b) => a[0].localeCompare(b[0])));
  }

  async function snapshot() {
    guard();
    const stamp = inventory();
    const remainingEntries = files().maxItems - files().store().getCount();
    const rows = new Map();
    let budget = maxBytes;
    need(await storage().DirectoryExists(parent()) === true, 'The source parent is unavailable');
    for (const {data: row} of files().contents()) {
      guard();
      need(row.IsVirtual !== true && row.IsFavoriteItem !== true, 'A Files entry is virtual');
      const path = row.Type === 1 ? row.FilePath.slice(0, -1) : row.FilePath;
      if (row.Type === 1) {
        need(await storage().DirectoryExists(path) === true, 'A neighboring directory is unavailable');
        rows.set(path, {type: row.Type, metadata: JSON.stringify([row.Size, row.ReadOnly]),
          time: JSON.stringify([row.Time])});
        continue;
      }
      need(await storage().FileExists(path) === true, 'A Files row is not a server file');
      const observed = await read(path, budget);
      budget -= observed.size;
      rows.set(path, {type: row.Type, readOnly: row.ReadOnly, ...observed});
    }
    guard();
    need(stamp === inventory(), 'The Files inventory changed during verification');
    return {rows, stamp, remainingEntries, remainingBytes: budget};
  }

  function sameEntry(a, b, allowDirectoryTimeChange) {
    return a?.type === b?.type && a?.metadata === b?.metadata && a?.readOnly === b?.readOnly
      && (a?.time === b?.time || allowDirectoryTimeChange && a?.type === 1)
      && a?.size === b?.size && !!a && !!b
      && (!a.bytes || a.bytes.every((byte, index) => byte === b.bytes?.[index]));
  }

  function matches(expected, actual, changedDirectory = null) {
    return expected.size === actual.size && [...expected].every(([path, value]) =>
      sameEntry(value, actual.get(path), path === changedDirectory));
  }

  return {refresh, snapshot, inventory, absent, matches};
}
