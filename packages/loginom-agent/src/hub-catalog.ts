import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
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
import { readSkillTree } from "@loginom-ai-agent/loginom-hub-schema/skill-tree"
import { Flock } from "@opencode/util/flock"
import { Metadata, MetadataKind, type TargetFile } from "@tufjs/models"
import { Schema } from "effect"
import { BaseFetcher, Updater } from "tuf-js"
import { DownloadHTTPError } from "tuf-js/dist/error"
import type { CatalogResult, HubCard } from "./hub-catalog-contract"

const delegated = [...itemRoles, "revocations"] as const
const metadataFiles = ["root", "timestamp", "snapshot", "targets", ...delegated].map((role) => `${role}.json`)
const savedFiles = Schema.Record(Schema.String, Schema.String)
const decodeCard = Schema.decodeUnknownSync(Card)
const decodeRevocations = Schema.decodeUnknownSync(Revocations, { onExcessProperty: "error" })
const sha256Pattern = /^[a-f0-9]{64}$/u
const byteLimit = 5 * 1024 * 1024

function missing(error: Error) {
  return "code" in error && error.code === "ENOENT"
}

class CatalogFetcher extends BaseFetcher {
  unavailable = false

  constructor(private signal: AbortSignal) {
    super()
  }

  async fetch(url: string) {
    const response = await fetch(url, { signal: this.signal, redirect: "error" }).catch((error: Error) => {
      this.unavailable = true
      throw error
    })
    if (!response.ok || !response.body) {
      const noNewRoot = /\/\d+\.root\.json$/u.test(url) && (response.status === 403 || response.status === 404)
      if (!noNewRoot) this.unavailable = true
      throw new DownloadHTTPError("Hub file unavailable", response.status)
    }
    return response.body
  }

  override downloadBytes(url: string, maxLength: number) {
    return super.downloadBytes(url, Math.min(maxLength, zipLimit))
  }
}

type OnlineCatalog = {
  baseURL: URL
  trustedRoot: string | undefined
  profile: string
  online: boolean
  signal: AbortSignal
}

type SignedTarget = { item: Item; card: HubCard; target: TargetFile }
type OnlineResult<A> = { status: "ready"; value: A } | Exclude<CatalogResult, { status: "ready" }>

export async function readOnlineCatalog(input: OnlineCatalog): Promise<CatalogResult> {
  const result = await withOnlineCatalog(input, async ({ cards }) => cards)
  return result.status === "ready" ? { status: "ready", cards: result.value } : result
}

export async function readOnlineSkill(
  input: OnlineCatalog,
  selection: Pick<HubCard, "tier" | "id" | "version">,
  allowed: (card: HubCard) => boolean,
) {
  const result = await withOnlineCatalog(input, async ({ cards, targets, update }, dir) => {
    const path = itemPath(selection.tier, selection)
    const entry = targets.get(path)
    if (!entry || entry.item.kind !== "skill" || !cards.includes(entry.card) || !allowed(entry.card)) return
    const { card, item, target } = entry
    const file = await update.downloadTarget(target, join(dir, "skill.zip"))
    const bytes = await readFile(file)
    if (bytes.length !== card.size || sha256(bytes) !== target.hashes.sha256) throw new Error("Invalid Hub skill archive")
    return { card, item, files: await readSkillTree(item, bytes) }
  })
  return result.status === "ready" ? result.value : undefined
}

async function withOnlineCatalog<A>(
  input: OnlineCatalog,
  use: (catalog: Awaited<ReturnType<typeof verifyCatalog>>, dir: string) => Promise<A>,
): Promise<OnlineResult<A>> {
  if (!input.online) return { status: "disabled" }
  if (!input.trustedRoot) return { status: "unconfigured" }

  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(8_000)])
  const fetcher = new CatalogFetcher(signal)
  try {
    const anchor = await readFile(input.trustedRoot, "utf8").catch((error: Error) => {
      if (!missing(error)) throw error
    })
    if (anchor === undefined) return { status: "unconfigured" }
    await mkdir(input.profile, { mode: 0o700, recursive: true })
    return await Flock.withLock(
      "online-catalog",
      async () => {
        const dir = await mkdtemp(join(input.profile, "refresh-"))
        try {
          const cache = join(input.profile, "online.json")
          const saved = await readFile(cache, "utf8").catch((error: Error) => {
            if (!missing(error)) throw error
          })
          if (saved === undefined) {
            await writeFile(join(dir, "root.json"), anchor)
          } else {
            const files = Schema.decodeUnknownSync(savedFiles)(JSON.parse(saved))
            await Promise.all(
              metadataFiles.map((file) => {
                const content = files[file]
                if (!content) throw new Error("Missing trusted Hub metadata")
                return writeFile(join(dir, file), content)
              }),
            )
          }

          const catalog = await verifyCatalog(dir, input.baseURL, fetcher)
          const records = await Promise.all(
            metadataFiles.map(async (file) => [file, await readFile(join(dir, file), "utf8")] as const),
          )
          signal.throwIfAborted()
          // The Updater writes individual metadata files. Publish a complete verified set to the profile atomically.
          const next = join(dir, "online.json")
          await writeFile(next, JSON.stringify(Object.fromEntries(records)), { mode: 0o600 })
          await rename(next, cache)
          const value = await use(catalog, dir)
          signal.throwIfAborted()
          return { status: "ready", value } satisfies OnlineResult<A>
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

async function verifyCatalog(dir: string, baseURL: URL, fetcher: CatalogFetcher) {
  const update = new Updater({
    metadataDir: dir,
    metadataBaseUrl: new URL("metadata/", baseURL).href,
    targetBaseUrl: new URL("targets/", baseURL).href,
    fetcher,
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
  const withdrawn = decodeRevocations(JSON.parse(await readFile(path, "utf8")))
  const hidden = new Set(
    withdrawn.flatMap(({ tier, id, versions }) => versions.map((version) => itemPath(tier, { id, version }))),
  )
  const cards = latestCards([...entries].filter(([path]) => !hidden.has(path)).map(([, entry]) => entry.card))
  return { cards, targets: entries, update }
}
