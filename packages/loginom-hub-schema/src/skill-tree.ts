import { Uint8ArrayReader, ZipReader } from "@zip.js/zip.js"
import { Schema } from "effect"
import { zipLimit, type Item } from "./catalog"
import { sha256, treeDigest } from "./digest"

export const SkillTree = Schema.Array(Schema.Struct({ path: Schema.String, text: Schema.String })).check(
  Schema.isMaxLength(50),
)
export type SkillTree = typeof SkillTree.Type

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
const instructionsLimit = 39_000

function validPaths(files: Item["files"]) {
  const paths = new Set(files.map(([path]) => path.toLowerCase()))
  return [...paths].every((path) => {
    const parts = path.split("/")
    return parts.every((_, index) => index === 0 || !paths.has(parts.slice(0, index).join("/")))
  })
}

export function matchesSkillTree(item: Item, files: SkillTree) {
  if (
    item.kind !== "skill" ||
    item.tree !== treeDigest(item.files) ||
    !validPaths(item.files) ||
    item.files.length !== files.length
  )
    return false

  const expected = new Map(item.files.map(([path, hash, size]) => [path, { hash, size }]))
  for (const { path, text } of files) {
    const file = expected.get(path)
    if (!file || /\u0000|\p{Surrogate}/u.test(text)) return false
    const size = Buffer.byteLength(text)
    if (path === "SKILL.md" && (size >= instructionsLimit || !text.trim())) return false
    if (size !== file.size || sha256(text) !== file.hash) return false
    expected.delete(path)
  }
  return true
}

export async function readSkillTree(item: Item, zip: Uint8Array): Promise<SkillTree> {
  if (item.kind !== "skill" || zip.byteLength > zipLimit) throw new Error("Invalid Hub skill archive")
  const expected = new Map(item.files.map(([path, , size]) => [path, size]))
  // zip.js reads the backing buffer directly, while Node Buffers may be pooled slices.
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(zip)))
  const files = []
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      const size = expected.get(entry.filename)
      const mode = (entry.externalFileAttributes >>> 16) & 0o170000
      if (
        size === undefined ||
        entry.directory ||
        entry.encrypted ||
        entry.executable ||
        (mode !== 0 && mode !== 0o100000) ||
        (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) ||
        entry.uncompressedSize !== size ||
        size > entry.compressedSize * 100 ||
        (entry.filename === "SKILL.md" && size >= instructionsLimit) ||
        !entry.getData
      )
        throw new Error("Invalid Hub skill entry")

      const bytes = new Uint8Array(size)
      let offset = 0
      await entry.getData(
        new WritableStream<Uint8Array>({
          write(chunk) {
            bytes.set(chunk, offset)
            offset += chunk.byteLength
          },
        }),
        { checkSignature: true, useWebWorkers: false },
      )
      if (offset !== size) throw new Error("Invalid Hub skill file size")
      files.push({ path: entry.filename, text: utf8.decode(bytes) })
      expected.delete(entry.filename)
    }
  } finally {
    await reader.close()
  }
  if (!matchesSkillTree(item, files)) throw new Error("Invalid Hub skill tree")
  return files.toSorted((a, b) => Number(b.path === "SKILL.md") - Number(a.path === "SKILL.md"))
}
