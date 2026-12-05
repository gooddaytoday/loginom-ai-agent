export function completeStorageInventory(snapshot, folderPath) {
  if (!snapshot || snapshot.loaded !== true || snapshot.loading !== false || snapshot.buffered || snapshot.filtered ||
    !Number.isSafeInteger(snapshot.count) || snapshot.count < 0 ||
    snapshot.total !== snapshot.count || !Array.isArray(snapshot.records) || snapshot.records.length !== snapshot.count) return null

  const entries = []
  for (const record of snapshot.records) {
    if (record?.FileName === "..") continue
    const name = record?.FileName
    if (typeof name !== "string" || !name || name.includes("/") || !Number.isInteger(record.Type)) return null
    const path = `${folderPath}/${name}`
    if (record.FilePath !== path && !(record.Type === 1 && record.FilePath === path + "/")) return null
    entries.push({ name, type: record.Type })
  }
  return entries
}

export async function verifyCleanupContents(entries, fixtureNames, csv, download) {
  const names = new Set(fixtureNames)
  if (!csv || !entries.some(entry => entry.name === fixtureNames[0]) ||
    entries.some(({ name, type }) => type !== 0 || !names.delete(name))) return false

  for (const { name } of entries)
    if (await download(name) !== csv) return false
  return true
}
