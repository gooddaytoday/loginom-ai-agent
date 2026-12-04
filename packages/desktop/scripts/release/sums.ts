import { readdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { decodeManifest, fileHash } from "./manifest"
import { feedMatrix, feedSidecars, verifyFeed, type FeedPlatform } from "./feed-assets"
import { verifySignedRelease } from "../../../../script/update-feed"

const manifestNames = {
  linux: "release-manifest.json",
  win32: "windows-release-manifest.json",
  darwin: "macos-release-manifest.json",
} satisfies Record<FeedPlatform, string>
const targets: FeedPlatform[] = ["linux", "win32", "darwin"]

export async function writeSums(directory: string, signed = false) {
  const names = (await readdir(directory)).filter((name) => name !== "SHA256SUMS.txt").sort()
  const manifests = await Promise.all(
    targets.map(async (platform) => {
      const name = manifestNames[platform]
      if (!names.includes(name)) throw Error(`Required release manifest missing: ${name}`)
      const manifest = decodeManifest(await Bun.file(join(directory, name)).json())
      if (manifest.target.platform !== platform) throw Error(`Release target mismatch: ${name}`)
      const { installers, metadata } = feedMatrix[platform]
      const declared = new Set(manifest.artifacts.map((item) => item.file))
      for (const asset of [...installers, ...feedSidecars(platform)]) {
        if (!declared.has(asset)) throw Error(`Release asset missing from manifest: ${asset}`)
      }
      if (!names.includes(metadata) || names.includes(metadata + ".sig") !== signed)
        throw Error(`Incomplete release metadata: ${metadata}`)
      await verifyFeed(directory, platform, manifest.version, manifest.channel, signed)
      return manifest
    }),
  )
  const [first] = manifests
  if (
    manifests.some(
      (item) =>
        item.source.commit !== first.source.commit || item.version !== first.version || item.channel !== first.channel,
    )
  )
    throw Error("Release provenance mismatch: manifests describe different commits, versions or channels")
  if (signed && first.channel !== "prod") throw Error("Signed releases require the prod package identity")
  for (const artifact of manifests.flatMap((item) => item.artifacts)) {
    if (!names.includes(artifact.file)) throw Error(`Release artifact missing: ${artifact.file}`)
    const path = join(directory, artifact.file)
    if (Bun.file(path).size !== artifact.bytes || (await fileHash(path)) !== artifact.sha256)
      throw Error(`Release artifact mismatch: ${artifact.file}`)
  }
  const lines = await Promise.all(names.map(async (name) => `${await fileHash(join(directory, name))}  ${name}\n`))
  await writeFile(join(directory, "SHA256SUMS.txt"), lines.join(""))
  if (signed) await verifySignedRelease(directory, first.version)
  return names.length
}

if (import.meta.main) {
  const directory = process.argv[2]
  if (!directory) throw Error("Required: <directory with the collected release files>")
  console.log(`SHA256SUMS.txt covers ${await writeSums(resolve(directory), process.argv.includes("--signed"))} files`)
}
