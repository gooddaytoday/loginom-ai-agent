import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { join, posix } from "node:path"
import {
  Card,
  itemPath,
  itemRoles,
  latestCards,
  readItem,
  Revocations,
  rolePaths,
  zipLimit,
  type Item,
  type ItemRole,
} from "@loginom-ai-agent/loginom-hub-schema"
import { sha256, treeDigest } from "@loginom-ai-agent/loginom-hub-schema/digest"
import { readScenarioTree, readSkillTree, type SkillTree } from "@loginom-ai-agent/loginom-hub-schema/skill-tree"
import { PackageName } from "@loginom-ai-agent/loginom-host/package-upload"
import { Flock } from "@opencode/util/flock"
import { Metadata, MetadataKind, type TargetFile } from "@tufjs/models"
import { Schema } from "effect"
import { BaseFetcher, Updater } from "tuf-js"
import { DownloadHTTPError } from "tuf-js/dist/error"
import type { CatalogResult, HubCard } from "./hub-catalog-contract"
import { readOptional, stageCatalogTrust } from "./hub-catalog-trust"

const delegated = [...itemRoles, "revocations"] as const
export const metadataFiles = ["root", "timestamp", "snapshot", "targets", ...delegated].map((role) => `${role}.json`)
const decodeCard = Schema.decodeUnknownSync(Card)
const decodeRevocations = Schema.decodeUnknownSync(Revocations, { onExcessProperty: "error" })
const sha256Pattern = /^[a-f0-9]{64}$/u
const byteLimit = 5 * 1024 * 1024

class CatalogFetcher extends BaseFetcher {
  unavailable = false
  checkpoint?: () => Promise<void>

  constructor(private signal: AbortSignal) {
    super()
  }

  async fetch(url: string) {
    // Commit the roles tuf-js has already accepted before it starts a later download.
    await this.checkpoint?.()
    this.signal.throwIfAborted()
    const response = await fetch(url, { signal: this.signal, redirect: "error" }).catch((error: Error) => {
      this.unavailable = true
      throw error
    })
    if (!response.ok || !response.body) {
      const noNewRoot = /\/\d+\.root\.json$/u.test(url) && (response.status === 403 || response.status === 404)
      if (!noNewRoot) this.unavailable = true
      throw new DownloadHTTPError("Hub file unavailable", response.status)
    }
    const body = response.body.getReader()
    return new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull: async (stream) => {
        const chunk = await body.read().catch((error: Error) => {
          this.unavailable = true
          body.releaseLock()
          throw error
        })
        if (chunk.done) {
          body.releaseLock()
          stream.close()
        } else {
          stream.enqueue(chunk.value)
        }
      },
      cancel: (reason) => body.cancel(reason).finally(() => body.releaseLock()),
    })
  }

  override downloadBytes(url: string, maxLength: number) {
    const limit = new URL(url).pathname.endsWith(".zip") ? zipLimit : byteLimit
    return super.downloadBytes(url, Math.min(maxLength, limit))
  }
}

type OnlineCatalog = {
  baseURL: URL
  trustedRoot: string | undefined
  profile: string
  online: boolean
  signal: AbortSignal
  onRevocations?: (withdrawn: ReadonlySet<string>) => void
}

export type OnlineSkill = { item: Item; card: HubCard; files: SkillTree }
export type OnlineScenario = {
  card: HubCard
  name: string
  readme: string
  bytes: Uint8Array
}

type SignedTarget = { item: Item; card: HubCard; target: TargetFile }
type OnlineResult<A> = { status: "ready"; value: A } | Exclude<CatalogResult, { status: "ready" }>

export function currentSkill(
  catalog: Awaited<ReturnType<typeof verifyCatalog>>,
  selection: Pick<HubCard, "tier" | "id" | "version">,
) {
  const path = itemPath(selection.tier, selection)
  const entry = catalog.targets.get(path)
  if (entry?.item.kind === "skill" && !catalog.withdrawn.has(path)) return entry
}

export async function readOnlineCatalog(input: OnlineCatalog): Promise<CatalogResult> {
  const result = await withOnlineCatalog(input, async ({ cards }) => cards)
  return result.status === "ready" ? { status: "ready", cards: result.value } : result
}

export async function readOnlineSkill<A>(
  input: OnlineCatalog,
  selection: Pick<HubCard, "tier" | "id" | "version">,
  allowed: (card: HubCard) => boolean,
  prepare: (skill: OnlineSkill) => A,
) {
  const result = await withOnlineCatalog(input, async (catalog, dir, signal) => {
    const entry = currentSkill(catalog, selection)
    if (!entry || !catalog.cards.includes(entry.card) || !allowed(entry.card)) return
    const { update } = catalog
    const { card, item } = entry
    const files = await readSkillTree(item, await downloadArchive(entry, update, dir))
    signal.throwIfAborted()
    return prepare({ card, item, files })
  })
  return result.status === "ready" ? result.value : undefined
}

export async function readOnlineScenario<A>(
  input: OnlineCatalog,
  selection: Pick<HubCard, "id" | "version">,
  prepare: (scenario: OnlineScenario) => A,
) {
  const result = await withOnlineCatalog(input, async ({ cards, targets, update }, dir, signal) => {
    const entry = targets.get(itemPath("loginom", selection))
    if (!entry || entry.item.kind !== "scenario" || !cards.includes(entry.card)) return
    const { packagePath, readme, bytes } = await readScenarioTree(entry.item, await downloadArchive(entry, update, dir))
    const name = posix.basename(packagePath)
    if (!Schema.is(PackageName)(name)) return
    signal.throwIfAborted()
    return prepare({ card: entry.card, name, readme, bytes })
  })
  return result.status === "ready" ? result.value : undefined
}

async function downloadArchive({ card, target }: SignedTarget, update: Updater, dir: string) {
  const file = await update.downloadTarget(target, join(dir, "target.zip"))
  const bytes = await readFile(file)
  if (bytes.length !== card.size || sha256(bytes) !== target.hashes.sha256) throw new Error("Invalid Hub archive")
  return bytes
}

export async function withOnlineCatalog<A>(
  input: OnlineCatalog,
  use: (catalog: Awaited<ReturnType<typeof verifyCatalog>>, dir: string, signal: AbortSignal) => Promise<A>,
): Promise<OnlineResult<A>> {
  if (!input.online) return { status: "disabled" }
  if (!input.trustedRoot) return { status: "unconfigured" }

  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(8_000)])
  const fetcher = new CatalogFetcher(signal)
  try {
    const anchor = await readOptional(input.trustedRoot)
    if (anchor === undefined) return { status: "unconfigured" }
    await mkdir(input.profile, { mode: 0o700, recursive: true })
    return await Flock.withLock(
      "online-catalog",
      async () => {
        const abandoned = (await readdir(input.profile, { withFileTypes: true })).filter(
          (entry) => entry.isDirectory() && /^refresh-[a-zA-Z0-9]{6}$/u.test(entry.name),
        )
        await Promise.all(
          abandoned.map((entry) => rm(join(input.profile, entry.name), { recursive: true, force: true })),
        )
        const dir = await mkdtemp(join(input.profile, "refresh-"))
        try {
          const checkpoint = await stageCatalogTrust({
            anchor,
            dir,
            cache: join(input.profile, "online.json"),
            metadataFiles,
          })
          fetcher.checkpoint = checkpoint
          // Keep the accepted roles even if validation fails or the caller leaves.
          const catalog = await verifyCatalog(dir, input.baseURL, fetcher).finally(checkpoint)
          input.onRevocations?.(catalog.withdrawn)
          signal.throwIfAborted()
          return { status: "ready", value: await use(catalog, dir, signal) }
        } finally {
          await rm(dir, { recursive: true, force: true })
        }
      },
      { dir: input.profile, signal },
    )
  } catch {
    return { status: fetcher.unavailable || signal.aborted ? "unavailable" : "invalid" }
  }
}

export async function verifyCatalog(dir: string, baseURL: URL, fetcher: BaseFetcher, forceCache = false) {
  const update = new Updater({
    metadataDir: dir,
    metadataBaseUrl: new URL("metadata/", baseURL).href,
    targetBaseUrl: new URL("targets/", baseURL).href,
    fetcher,
    forceCache,
  })
  await update.refresh()

  // tuf-js enumerates targets only by lookup. These files are read after the Updater authenticates and persists them.
  const targets = async (role: string) => {
    const data = await readFile(join(dir, `${role}.json`), "utf8")
    return Metadata.fromJSON(MetadataKind.Targets, JSON.parse(data)).signed
  }
  const top = await targets("targets")
  const roles = top.delegations?.roles
  if (!roles || Object.keys(roles).length !== delegated.length || Object.keys(top.targets).length)
    throw new Error("Unexpected Hub delegation")
  const keys = delegated.flatMap((role) => {
    const entry = roles[role]
    if (!entry?.terminating || entry.paths?.length !== 1 || entry.paths[0] !== rolePaths[role])
      throw new Error("Unexpected Hub role paths")
    return entry.keyIDs.map((id) => {
      const key = top.delegations?.keys[id]
      if (!key || key.keyType !== "ed25519") throw new Error("Invalid Hub role key")
      return key.keyVal.public.toLowerCase()
    })
  })
  if (new Set(keys).size !== keys.length) throw new Error("Shared key across Hub roles")

  const entries = new Map<string, SignedTarget>()
  const sources = new Map<string, ItemRole>()
  for (const tier of itemRoles) {
    // The impossible item ID forces lookup through this exact terminating role without adding a catalog index.
    await update.getTargetInfo(`${tier}/_/0.0.0.zip`)
    const role = await targets(tier)
    if (role.delegations) throw new Error("Unexpected nested Hub delegation")
    for (const target of Object.values(role.targets)) {
      const item = readItem(tier, target.custom)
      if (
        target.path !== itemPath(tier, item) ||
        !sha256Pattern.test(target.hashes.sha256 ?? "") ||
        item.tree !== treeDigest(item.files) ||
        (sources.has(item.id) && sources.get(item.id) !== tier)
      )
        throw new Error("Invalid Hub item target")
      sources.set(item.id, tier)
      entries.set(target.path, { item, card: decodeCard({ ...item, tier, size: target.length }), target })
    }
  }

  const revoked = await update.getTargetInfo("revoked.json")
  const revocations = await targets("revocations")
  if (
    !revoked ||
    revocations.delegations ||
    Object.keys(revocations.targets).length !== 1 ||
    revoked.length > byteLimit ||
    !sha256Pattern.test(revoked.hashes.sha256 ?? "")
  )
    throw new Error("Invalid Hub revocation target")
  const path = await update.downloadTarget(revoked, join(dir, "revoked.json"))
  const revocationList = decodeRevocations(JSON.parse(await readFile(path, "utf8")))
  const withdrawn = new Set(
    revocationList.flatMap(({ tier, id, versions }) => versions.map((version) => itemPath(tier, { id, version }))),
  )
  const cards = latestCards([...entries].filter(([path]) => !withdrawn.has(path)).map(([, entry]) => entry.card))
  return { cards, targets: entries, update, withdrawn }
}
