import { mkdtemp, open, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gunzipSync, gzipSync, inflateRawSync } from "node:zlib"
import { buildBlockMap } from "app-builder-lib/out/targets/blockmap/blockmap"
import { Schema } from "effect"

export const feedMatrix = {
  win32: { metadata: "latest.yml", installers: ["loginom-ai-agent-win-x64.exe"], sidecars: [0] },
  darwin: {
    metadata: "latest-mac.yml",
    installers: ["loginom-ai-agent-mac-arm64.zip", "loginom-ai-agent-mac-arm64.dmg"],
    sidecars: [0, 1],
  },
  linux: {
    metadata: "latest-linux.yml",
    installers: ["loginom-ai-agent-linux-x86_64.AppImage", "loginom-ai-agent-linux-amd64.deb"],
    sidecars: [0],
  },
}

const Entry = Schema.Struct({
  url: Schema.String,
  size: Schema.Number,
  sha512: Schema.String,
  blockMapSize: Schema.optional(Schema.Number),
})

const Blockmap = Schema.Struct({
  version: Schema.Literal("2"),
  files: Schema.Tuple([
    Schema.Struct({
      offset: Schema.Literal(0),
      sizes: Schema.Array(Schema.Int),
      checksums: Schema.Array(Schema.String),
    }),
  ]),
})

const Document = Schema.Struct({
  version: Schema.String,
  path: Schema.String,
  sha512: Schema.String,
  files: Schema.Array(Entry),
  releaseDate: Schema.String,
  productChannel: Schema.optional(Schema.Literals(["prod", "beta", "dev"])),
})

export type FeedPlatform = keyof typeof feedMatrix

const excludedInstallers: Partial<Record<FeedPlatform, readonly string[]>> = {
  linux: ["loginom-ai-agent-linux-x86_64.rpm"],
}

export function feedSidecars(platform: FeedPlatform) {
  const { installers, sidecars } = feedMatrix[platform]
  return sidecars.map((index) => installers[index] + ".blockmap")
}

export async function readFeed(directory: string, platform: FeedPlatform) {
  const name = feedMatrix[platform].metadata
  const raw: unknown = Bun.YAML.parse(await Bun.file(join(directory, name)).text())
  if (typeof raw === "object" && raw && "packages" in raw) throw Error(`Unexpected web installer in ${name}`)
  return Schema.decodeUnknownSync(Document)(raw)
}

export async function feedEntry(directory: string, url: string) {
  const file = Bun.file(join(directory, url))
  const hash = new Bun.CryptoHasher("sha512")
  for await (const chunk of file.stream()) hash.update(chunk)
  return { url, sha512: hash.digest("base64"), size: file.size }
}

async function appImageBlockmap(path: string, size?: number) {
  const file = await open(path, "r")
  try {
    const { size: total } = await file.stat()
    if (!size || !Number.isSafeInteger(size) || size < 1 || size + 4 >= total || size > 16 * 1024 * 1024)
      throw Error("Invalid embedded AppImage blockmap size")
    const bytes = Buffer.alloc(size + 4)
    if (
      (await file.read(bytes, 0, bytes.length, total - bytes.length)).bytesRead !== bytes.length ||
      bytes.readUInt32BE(size) !== size
    )
      throw Error("Invalid embedded AppImage blockmap trailer")
    return inflateRawSync(bytes.subarray(0, size))
  } finally {
    await file.close()
  }
}

export async function prepareFeed(directory: string, platform: FeedPlatform, version: string, channel: string) {
  const { metadata, installers } = feedMatrix[platform]
  const data = await readFeed(directory, platform)
  if (data.version !== version) throw Error(`Version mismatch: ${metadata}`)
  const entriesInFeed = data.files.filter((entry) => !excludedInstallers[platform]?.includes(entry.url))
  for (const entry of entriesInFeed)
    if (!installers.includes(entry.url)) throw Error(`Unexpected installer in ${metadata}: ${entry.url}`)
  const files = await Promise.all(
    installers.map(async (name, index) => {
      const entries = entriesInFeed.filter((file) => file.url === name)
      if (!entries.length && index > 0) return feedEntry(directory, name)
      if (entries.length !== 1) throw Error(`Expected one ${name} in ${metadata}`)
      return entries[0]
    }),
  )
  const [primary] = files
  if (platform === "linux") {
    const blockmap = await appImageBlockmap(join(directory, primary.url), primary.blockMapSize)
    await Bun.write(join(directory, primary.url + ".blockmap"), gzipSync(blockmap))
  }
  await Bun.write(
    join(directory, metadata),
    Bun.YAML.stringify({
      ...data,
      productChannel: channel,
      files,
      path: primary.url,
      sha512: primary.sha512,
    }),
  )
  await verifyFeed(directory, platform, version, channel)
}

export async function verifyFeed(
  directory: string,
  platform: FeedPlatform,
  version: string,
  channel: string,
  signed = false,
) {
  const { installers, metadata } = feedMatrix[platform]
  const data = await readFeed(directory, platform)
  const prefix = signed ? `releases/${version}/` : ""
  if (
    data.version !== version ||
    data.productChannel !== channel ||
    data.files.length !== installers.length ||
    data.path !== prefix + installers[0] ||
    data.sha512 !== data.files[0]?.sha512
  )
    throw Error(`Feed identity mismatch: ${metadata}`)
  for (const [index, name] of installers.entries()) {
    const actual = await feedEntry(directory, name)
    const entry = data.files[index]
    if (entry.url !== prefix + name || entry.size !== actual.size || entry.sha512 !== actual.sha512)
      throw Error(`Feed SHA512/size mismatch: ${name}`)
  }
  for (const index of feedMatrix[platform].sidecars) {
    const name = installers[index]
    const entry = data.files[index]
    const bytes = gunzipSync(await Bun.file(join(directory, name + ".blockmap")).bytes())
    const {
      files: [{ sizes, checksums }],
    } = Schema.decodeUnknownSync(Blockmap)(JSON.parse(bytes.toString()))
    const embeddedSize = platform === "linux" ? (entry.blockMapSize ?? 0) + 4 : 0
    if (
      sizes.length !== checksums.length ||
      sizes.some((size) => size <= 0) ||
      sizes.reduce((total, size) => total + size, 0) !== entry.size - embeddedSize
    )
      throw Error(`Invalid blockmap: ${name}`)
    if (platform === "linux" && !bytes.equals(await appImageBlockmap(join(directory, name), entry.blockMapSize)))
      throw Error(`AppImage blockmap mismatch: ${name}`)
    if (platform === "darwin" && name.endsWith(".dmg")) {
      const scratch = await mkdtemp(join(tmpdir(), "loginom-dmg-blockmap-"))
      try {
        const expected = join(scratch, "dmg.blockmap")
        await buildBlockMap(join(directory, name), "gzip", expected)
        if (!bytes.equals(gunzipSync(await readFile(expected)))) throw Error(`DMG blockmap mismatch: ${name}`)
      } finally {
        await rm(scratch, { recursive: true, force: true })
      }
    }
  }
}
