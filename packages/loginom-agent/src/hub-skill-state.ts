import { lstatSync, readFileSync, readdirSync } from "node:fs"
import { mkdir, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { Card, itemID, itemRole, itemRoles, readItem, treeLimit } from "@loginom-ai-agent/loginom-hub-schema"
import { matchesSkillTree, SkillTree } from "@loginom-ai-agent/loginom-hub-schema/skill-tree"
import { Flock } from "@opencode/util/flock"
import { Schema } from "effect"
import type { OnlineSkill } from "./hub-catalog"
import type { HubCard } from "./hub-catalog-contract"

const StoredInstallation = Schema.Struct({
  format: Schema.Literal(1),
  tier: itemRole,
  size: Schema.Number,
  item: Schema.Unknown,
  accepted: Schema.Boolean,
  files: SkillTree,
})
const ID = Schema.String.check(Schema.isUUID())
const Snapshot = Schema.Struct({ card: Card, record: Schema.optionalKey(ID) })
const Event = Schema.Struct({
  id: ID,
  date: Schema.String,
  kind: Schema.Literals(["install", "update", "remove", "revert"]),
  before: Schema.optionalKey(Snapshot),
  after: Schema.optionalKey(Snapshot),
  reverts: Schema.optionalKey(ID),
})
const Journal = Schema.Struct({
  format: Schema.Literal(2),
  events: Schema.Array(Event),
  legacyPromotion: Schema.optionalKey(Schema.Literal(true)),
})
const parseInstallation = Schema.decodeUnknownSync(Schema.fromJsonString(StoredInstallation))
const parseJournal = Schema.decodeUnknownSync(Schema.fromJsonString(Journal))
const decodeCard = Schema.decodeUnknownSync(Card)
const sameCard = Schema.toEquivalence(Card)
const validID = Schema.is(itemID)
type Snapshot = typeof Snapshot.Type
type Event = typeof Event.Type
type SkillState = Omit<typeof Journal.Type, "format"> & {
  active?: Snapshot
  damaged: boolean
  repairTier?: "verified"
}

export const isHubItemID = validID

export const hubSkillID = (card: Pick<HubCard, "tier" | "id">) => `${card.tier}.${card.id}`

export function sameSelection(a: HubCard, b: Pick<HubCard, "id" | "tier" | "version">) {
  return a.id === b.id && a.tier === b.tier && a.version === b.version
}

function missing(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}

function readRecord(path: string, id: string) {
  try {
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.size > 6 * treeLimit + 65_536) return
    const saved = parseInstallation(readFileSync(path, "utf8"))
    const item = readItem(saved.tier, saved.item)
    if (item.kind !== "skill" || id !== hubSkillID({ tier: saved.tier, id: item.id })) return
    const card = decodeCard({ ...item, tier: saved.tier, size: saved.size })
    return {
      card,
      item,
      files: saved.files,
      valid: (saved.tier !== "community" || saved.accepted) && matchesSkillTree(item, saved.files),
    }
  } catch {
    return
  }
}

async function publish(path: string, value: unknown, signal: AbortSignal) {
  const staged = `${path}.${crypto.randomUUID()}.pending`
  try {
    await writeFile(staged, JSON.stringify(value), { mode: 0o600, flag: "wx", flush: true })
    signal.throwIfAborted()
    await rename(staged, path)
  } finally {
    await rm(staged, { force: true })
  }
}

export function hubSkillState(profile: string) {
  const directory = join(profile, "installed")
  const legacyPath = (skillID: string) => join(directory, `${skillID}.json`)
  const journalPath = (id: string) => join(directory, `${id}.json`)
  const recordPath = (record: string) => join(directory, `${record}.record`)

  function list() {
    try {
      const ids = new Set<string>()
      let damaged = false
      for (const name of readdirSync(directory).sort()) {
        if (!name.endsWith(".json")) continue
        const id = name.slice(0, -5).replace(/^(?:loginom|verified|community)\./u, "")
        if (validID(id)) ids.add(id)
        else damaged = true
      }
      return { ids: [...ids], damaged }
    } catch (error) {
      return { ids: [], damaged: !missing(error) }
    }
  }

  function read(id: string): SkillState {
    try {
      const path = journalPath(id)
      if (!lstatSync(path).isFile()) return { events: [], damaged: true }
      const { events, legacyPromotion } = parseJournal(readFileSync(path, "utf8"))
      if (events.some(({ before, after }) => [before, after].some((entry) => entry && entry.card.id !== id)))
        return { events: [], damaged: true }
      return { events, legacyPromotion, active: events.at(-1)?.after, damaged: false }
    } catch (error) {
      if (!missing(error)) return { events: [], damaged: true }
    }
    const records = itemRoles.flatMap((tier) => {
      const skillID = hubSkillID({ tier, id })
      const path = legacyPath(skillID)
      try {
        const regular = lstatSync(path).isFile()
        return [{ tier, regular, record: readRecord(path, skillID) }]
      } catch {
        return []
      }
    })
    if (records.length === 2) {
      // E2 wrote both roles separately when a user installed a promoted release.
      const verified = records.find(({ tier }) => tier === "verified")
      const community = records.find(({ tier }) => tier === "community")?.record
      if (verified?.record && community)
        return {
          events: [],
          active: { card: verified.record.card },
          // Keep the link provenance while the verified files await repair.
          ...(community.valid && { legacyPromotion: true }),
          damaged: false,
        }
      // The old link survives even when the verified snapshot cannot be read.
      if (verified?.regular && community?.valid)
        return { events: [], damaged: true, legacyPromotion: true, repairTier: "verified" }
    }
    const record = records[0]?.record
    if (records.length !== 0 && (records.length !== 1 || !record)) return { events: [], damaged: true }
    return { events: [], ...(record && { active: { card: record.card } }), damaged: false }
  }

  function load({ card, record }: Snapshot) {
    const skillID = hubSkillID(card)
    const saved = readRecord(record ? recordPath(record) : legacyPath(skillID), skillID)
    if (saved && sameCard(saved.card, card)) return saved
  }

  return {
    list,
    read,
    load,
    async locked<A>(signal: AbortSignal, run: () => Promise<A>) {
      await mkdir(directory, { recursive: true, mode: 0o700 })
      return Flock.withLock("installation", run, { dir: directory, signal })
    },
    async record({ card, item, files }: OnlineSkill, accepted: boolean, signal: AbortSignal): Promise<Snapshot> {
      const record = crypto.randomUUID()
      const value = StoredInstallation.make({ format: 1, tier: card.tier, size: card.size, item, accepted, files })
      await publish(recordPath(record), value, signal)
      return { card, record }
    },
    async commit(id: string, current: SkillState, change: Omit<Event, "id" | "date">, signal: AbortSignal) {
      // Publishing one journal rename changes both the active pointer and the operation history.
      const event = { ...change, id: crypto.randomUUID(), date: new Date().toISOString() }
      await publish(
        journalPath(id),
        Journal.make({
          format: 2,
          events: [...current.events, event],
          ...(current.legacyPromotion && { legacyPromotion: true }),
        }),
        signal,
      )
      return event.id
    },
  }
}
