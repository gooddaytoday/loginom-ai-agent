import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { Readable } from "node:stream"
import { fileLimit, hubBundleUploadLimit } from "@loginom-ai-agent/loginom-hub-schema"
import { readHubBundle } from "@loginom-ai-agent/loginom-hub-schema/bundle"
import { readSkillTree } from "@loginom-ai-agent/loginom-hub-schema/skill-tree"
import { Flock } from "@opencode/util/flock"
import { Metadata, MetadataKind } from "@tufjs/models"
import { Schema } from "effect"
import { BaseFetcher } from "tuf-js"
import { DownloadHTTPError, ExpiredMetadataError } from "tuf-js/dist/error"
import { metadataFiles, verifyCatalog, type OnlineSkill } from "./hub-catalog"
import { readOptional, stageCatalogTrust } from "./hub-catalog-trust"

type Bundle = Awaited<ReturnType<typeof readHubBundle>>
type Catalog = Awaited<ReturnType<typeof verifyCatalog>>
type Source = { profile: string; offlineRoot?: string }
const origin = new URL("https://offline.invalid/")
const day = 86_400_000
const validity = 180 * day
const decodeReceipt = Schema.decodeUnknownSync(Schema.Struct({
  expires: Schema.Number,
  revoked: Schema.String,
}))

class BundleFetcher extends BaseFetcher {
  constructor(
    private signal: AbortSignal,
    private bundle?: Bundle,
    private cachedRevocations?: string,
    private checkpoint?: () => Promise<void>,
  ) {
    super()
  }

  override async downloadBytes(url: string, maxLength: number) {
    this.signal.throwIfAborted()
    await this.checkpoint?.()
    const { pathname } = new URL(url)
    const path = pathname.slice(1)
    if (path.startsWith("metadata/") && this.bundle) {
      const bytes = await this.bundle.read(path, maxLength)
      if (bytes) return Buffer.from(bytes)
    }
    if (path.startsWith("targets/") && /^(?:[a-f0-9]{64}\.)?revoked\.json$/u.test(path.slice(8))) {
      const bytes = this.cachedRevocations === undefined
        ? await this.bundle?.readTarget("revoked.json", maxLength)
        : Buffer.from(this.cachedRevocations)
      if (bytes && bytes.byteLength <= maxLength) return Buffer.from(bytes)
    }
    throw new DownloadHTTPError("Hub bundle file unavailable", 404)
  }

  async fetch(url: string) {
    const bytes = await this.downloadBytes(url, 5 * fileLimit)
    return new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(stream) {
        stream.enqueue(new Uint8Array(bytes))
        stream.close()
      },
    })
  }
}

function timestamp(bytes: string) {
  return Metadata.fromJSON(MetadataKind.Timestamp, JSON.parse(bytes)).signed
}

async function verifiedExpiry(dir: string) {
  // All of these files have been authenticated by the Updater during the refresh.
  const expiries = await Promise.all(metadataFiles.map(async (file) => {
    const bytes = JSON.parse(await readFile(join(dir, file), "utf8"))
    if (file === "root.json") return Date.parse(Metadata.fromJSON(MetadataKind.Root, bytes).signed.expires)
    if (file === "timestamp.json") return Date.parse(Metadata.fromJSON(MetadataKind.Timestamp, bytes).signed.expires)
    if (file === "snapshot.json") return Date.parse(Metadata.fromJSON(MetadataKind.Snapshot, bytes).signed.expires)
    return Date.parse(Metadata.fromJSON(MetadataKind.Targets, bytes).signed.expires)
  }))
  const expires = Math.min(...expiries)
  if (expires <= Date.now()) throw new ExpiredMetadataError("Hub bundle expired")
  if (expires > Date.now() + validity) throw new Error("Invalid Hub bundle lifetime")
  return expires
}

async function withTrust<A>(
  source: Source,
  signal: AbortSignal,
  run: (input: { dir: string; cache: string; checkpoint: () => Promise<void> }) => Promise<A>,
) {
  const anchor = source.offlineRoot && await readOptional(source.offlineRoot)
  if (!anchor) throw new Error("Offline Hub is unconfigured")

  await mkdir(source.profile, { mode: 0o700, recursive: true })
  return Flock.withLock("offline-catalog", async () => {
    for (const entry of await readdir(source.profile, { withFileTypes: true })) {
      if (entry.isDirectory() && /^import-[a-zA-Z0-9]{6}$/u.test(entry.name))
        await rm(join(source.profile, entry.name), { recursive: true, force: true })
    }
    const dir = await mkdtemp(join(source.profile, "import-"))
    try {
      const checkpoint = await stageCatalogTrust({
        anchor,
        dir,
        cache: join(source.profile, "offline.json"),
        metadataFiles,
      })
      return await run({ dir, cache: join(source.profile, "offline-revocations.json"), checkpoint })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, { dir: source.profile, signal })
}

async function useCached(dir: string, cache: string, signal: AbortSignal) {
  const receipt = decodeReceipt(JSON.parse(await readFile(cache, "utf8")))
  if (receipt.expires <= Date.now()) throw new ExpiredMetadataError("Offline Hub has expired")
  const catalog = await verifyCatalog(dir, origin, new BundleFetcher(signal, undefined, receipt.revoked), true)
  const expires = await verifiedExpiry(dir)
  return { catalog, expires }
}

export async function offlineCatalogInfo(source: Source) {
  const bytes = await readOptional(join(source.profile, "offline-revocations.json"))
  if (!bytes) return {}
  return { expires: decodeReceipt(JSON.parse(bytes)).expires }
}

export async function withOfflineCatalog<A>(
  source: Source,
  signal: AbortSignal,
  run: (input: { catalog: Catalog; expires: number }) => Promise<A>,
) {
  return withTrust(source, signal, async ({ dir, cache }) => run(await useCached(dir, cache, signal)))
}

export type ImportedItem = {
  card: OnlineSkill["card"]
  skill?: OnlineSkill
  hash: string
  available: boolean
}

export function importError(error: unknown) {
  return error instanceof ExpiredMetadataError ? "expired" : "invalid"
}

export async function inspectHubBundle<A>(
  source: Source,
  bytes: Uint8Array,
  signal: AbortSignal,
  use: (input: {
    name: string
    expires: number
    currentExpires: number
    older: boolean
    items: ImportedItem[]
    catalog: Catalog
  }) => A,
) {
  if (bytes.length > hubBundleUploadLimit) throw new Error("Hub bundle exceeds the upload limit")
  const bundle = await readHubBundle(bytes)
  try {
    return await withTrust(source, signal, async ({ dir, cache, checkpoint }) => {
      // Authenticate the incoming archive on its own, including its revocations, expiry and selected files.
      const candidate = join(dir, "bundle")
      await mkdir(candidate, { mode: 0o700 })
      await writeFile(join(candidate, "root.json"), await readFile(join(dir, "root.json")))
      const signed = await verifyCatalog(candidate, origin, new BundleFetcher(signal, bundle))
      const expires = await verifiedExpiry(candidate)
      const supplied = []
      let reviewedBytes = 0
      for (const path of bundle.targets) {
        if (path === "revoked.json") continue
        signal.throwIfAborted()
        const entry = signed.targets.get(path)
        if (!entry) throw new Error("Unlisted Hub bundle target")
        const data = await bundle.readTarget(path, entry.target.length)
        if (!data) throw new Error("Missing Hub bundle target")
        await entry.target.verify(Readable.from([data]))
        const { item, card } = entry
        const review = item.kind === "skill" && !signed.withdrawn.has(path)
        if (review) {
          reviewedBytes += item.files.reduce((total, [, , size]) => total + size, 0)
          if (reviewedBytes > hubBundleUploadLimit) throw new Error("Hub preview exceeds the review limit")
        }
        const skill = review ? { item, card, files: await readSkillTree(item, data) } : undefined
        supplied.push({ path, card, skill, hash: entry.target.hashes.sha256 })
      }

      const saved = await readOptional(join(dir, "timestamp.json"))
      const incoming = timestamp(await readFile(join(candidate, "timestamp.json"), "utf8"))
      const older = saved !== undefined && incoming.version < timestamp(saved).version
      const current = older
        ? await useCached(dir, cache, signal)
        : await (async () => {
            const catalog = await verifyCatalog(dir, origin, new BundleFetcher(signal, bundle, undefined, checkpoint))
              .finally(checkpoint)
            const expires = await verifiedExpiry(dir)
            const revoked = await readFile(join(dir, "revoked.json"), "utf8")
            const next = join(dir, "revocations.next")
            await writeFile(next, JSON.stringify({ expires, revoked }), { mode: 0o600 })
            await rename(next, cache)
            return { catalog, expires }
          })()

      const items = supplied.flatMap(({ path, card, skill, hash }) => {
        if (current.catalog.withdrawn.has(path) || signed.withdrawn.has(path)) return []
        return [{ card, hash, skill, available: current.catalog.targets.get(path)?.target.hashes.sha256 === hash }]
      })
      return use({ name: bundle.name, expires, currentExpires: current.expires, older, items, catalog: current.catalog })
    })
  } finally {
    await bundle.close()
  }
}
