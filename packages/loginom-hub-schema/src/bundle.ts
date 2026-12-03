import { Uint8ArrayReader, ZipReader, type Entry } from "@zip.js/zip.js"
import { Schema } from "effect"
import { fileLimit, zipLimit } from "./catalog"

export const hubBundleLimit = 200 * fileLimit

const nameSchema = Schema.decodeUnknownSync(
  Schema.Struct({ name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)) }),
  { onExcessProperty: "error" },
)
const metadataPath = /^metadata\/(?:timestamp|(?:[1-9]\d*\.)?(?:root|snapshot|targets|loginom|verified|community|revocations))\.json$/u
const revocationPath = /^(?:[a-f0-9]{64}\.)?revoked\.json$/u
const itemArchive = /^((?:loginom|verified|community)\/[a-z0-9-]+\/)(?:[a-f0-9]{64}\.)?(\d[\w.+-]*\.zip)$/u
const directoryPath = /^(?:metadata|targets(?:\/(?:loginom|verified|community)(?:\/[a-z0-9-]+)?)?)$/u
const utf8 = new TextDecoder("utf-8", { fatal: true })

export async function readHubBundle(bytes: Uint8Array) {
  if (bytes.byteLength > hubBundleLimit) throw new Error("Hub bundle is too large")

  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(bytes)))
  const files = new Map<string, Entry>()
  const targets = new Map<string, { logical: string; path: string }>()
  const seen = new Set<string>()
  let total = 0

  async function read(path: string, limit: number) {
    const entry = files.get(path)
    if (!entry?.getData) return
    if (entry.uncompressedSize > limit) throw new Error("Hub bundle entry is too large")
    const data = new Uint8Array(entry.uncompressedSize)
    let offset = 0
    await entry.getData(new WritableStream<Uint8Array>({
      write(chunk) {
        data.set(chunk, offset)
        offset += chunk.byteLength
      },
    }), { checkSignature: true, useWebWorkers: false })
    if (offset !== data.byteLength) throw new Error("Invalid Hub bundle entry size")
    return data
  }

  try {
    for await (const entry of reader.getEntriesGenerator()) {
      const path = entry.directory ? entry.filename.replace(/\/$/u, "") : entry.filename
      const key = path.normalize("NFC").toLowerCase()
      const mode = (entry.externalFileAttributes >>> 16) & 0o170000
      if (
        path !== path.normalize("NFC") || path.length > 200 || seen.has(key) || seen.size >= 4096 ||
        entry.encrypted || entry.executable || (mode !== 0 && mode !== (entry.directory ? 0o040000 : 0o100000)) ||
        (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) ||
        entry.uncompressedSize > entry.compressedSize * 100
      ) throw new Error("Invalid Hub bundle entry")
      seen.add(key)
      if (entry.directory) {
        if (!directoryPath.test(path) || entry.uncompressedSize !== 0) throw new Error("Invalid Hub bundle directory")
        continue
      }

      const target = path.startsWith("targets/") ? path.slice(8) : ""
      const match = itemArchive.exec(target)
      if (match || revocationPath.test(target)) {
        const logical = match ? target.replace(/(^|\/)[a-f0-9]{64}\./u, "$1") : "revoked.json"
        if (targets.has(logical.toLowerCase())) throw new Error("Duplicate Hub bundle target")
        targets.set(logical.toLowerCase(), { logical, path })
      } else if (path !== "bundle.json" && !metadataPath.test(path)) {
        throw new Error("Invalid Hub bundle path")
      }
      const limit = match ? zipLimit : path === "bundle.json" ? fileLimit : 5 * fileLimit
      total += entry.uncompressedSize
      if (entry.uncompressedSize > limit || total > hubBundleLimit) throw new Error("Hub bundle is too large")
      files.set(path, entry)
    }

    const manifest = await read("bundle.json", fileLimit)
    if (!manifest || !files.has("metadata/timestamp.json") || !targets.has("revoked.json"))
      throw new Error("Incomplete Hub bundle")
    const { name } = nameSchema(JSON.parse(utf8.decode(manifest)))
    return {
      name,
      targets: [...targets.values()].map(({ logical }) => logical),
      read,
      async readTarget(path: string, limit: number) {
        const entry = targets.get(path.toLowerCase())
        return entry?.logical === path ? read(entry.path, limit) : undefined
      },
      close: () => reader.close(),
    }
  } catch (error) {
    await reader.close()
    throw error
  }
}
