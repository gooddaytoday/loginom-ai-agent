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
  if (item.kind !== "skill") throw new Error("Invalid Hub skill archive")
  const tree = await readArchive(item, zip)
  const files = [...tree].map(([path, bytes]) => ({ path, text: utf8.decode(bytes) }))
  if (!matchesSkillTree(item, files)) throw new Error("Invalid Hub skill tree")
  return files.toSorted((a, b) => Number(b.path === "SKILL.md") - Number(a.path === "SKILL.md"))
}

export async function readScenarioTree(item: Item, zip: Uint8Array) {
  const packagePath = item.files.find(([path]) => /\.lgp$/iu.test(path))?.[0]
  if (item.kind !== "scenario" || item.files.length !== 2 || !packagePath) throw new Error("Invalid Hub scenario archive")
  const tree = await readArchive(item, zip)
  const bytes = tree.get(packagePath)
  const readmeBytes = tree.get("README.md")
  if (!bytes?.length || !readmeBytes) throw new Error("Incomplete Hub scenario")
  const readme = utf8.decode(readmeBytes)
  if (!readme.trim() || readme.includes("\u0000")) throw new Error("Invalid Hub scenario README")
  return { packagePath, readme, bytes }
}

async function readArchive(item: Item, zip: Uint8Array) {
  if (zip.byteLength > zipLimit || !validPaths(item.files) || item.tree !== treeDigest(item.files))
    throw new Error("Invalid Hub archive")
  const expected = new Map(item.files.map(([path, hash, size]) => [path, { hash, size }]))
  // zip.js reads the backing buffer directly, while Node Buffers may be pooled slices.
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(zip)))
  const files = new Map<string, Uint8Array>()
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      const file = expected.get(entry.filename)
      const mode = (entry.externalFileAttributes >>> 16) & 0o170000
      if (
        !file ||
        entry.directory ||
        entry.encrypted ||
        entry.executable ||
        (mode !== 0 && mode !== 0o100000) ||
        (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) ||
        entry.uncompressedSize !== file.size ||
        file.size > entry.compressedSize * 100 ||
        (entry.filename === "SKILL.md" && file.size >= instructionsLimit) ||
        !entry.getData
      )
        throw new Error("Invalid Hub archive entry")

      const bytes = new Uint8Array(file.size)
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
      if (offset !== file.size || sha256(bytes) !== file.hash) throw new Error("Invalid Hub archive file")
      files.set(entry.filename, bytes)
      expected.delete(entry.filename)
    }
  } finally {
    await reader.close()
  }
  if (expected.size) throw new Error("Incomplete Hub archive")
  return files
}
