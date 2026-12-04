import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
import { testCatalog } from "./hub"

const day = 86_400_000

export function offlineCatalog(history: string, daysLeft = 180, now = Date.now()) {
  const build = testCatalog(history)
  return (version: number, patch: Parameters<typeof build>[1] = {}) =>
    // The test builder emits one-day online timestamps. Offset its clock to exercise the signed expiry.
    build(version, { now: new Date(now + (daysLeft - 1) * day - 1000), ...patch })
}

export async function makeHubBundle(
  files: ReadonlyMap<string, Uint8Array>,
  ids: readonly string[],
  mutate?: (path: string, bytes: Uint8Array) => Uint8Array,
) {
  const zip = new ZipWriter(new Uint8ArrayWriter())
  const options = { level: 0, useWebWorkers: false }
  await zip.add("bundle.json", new Uint8ArrayReader(Buffer.from('{"name":"Набор администратора"}')), options)
  for (const [path, original] of files) {
    if (!path.startsWith("metadata/") && !path.endsWith("revoked.json") && !ids.some((id) => path.includes(`/${id}/`)))
      continue
    const bytes = new Uint8Array(mutate?.(path, original) ?? original)
    await zip.add(path, new Uint8ArrayReader(bytes), options)
  }
  return Buffer.from(await zip.close())
}
