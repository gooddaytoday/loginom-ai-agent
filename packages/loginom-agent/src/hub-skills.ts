import { lstatSync, readFileSync, readdirSync } from "node:fs"
import { mkdir, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { Card, itemPath, itemRole, latestCards, readItem, supportsAgent, treeLimit } from "@loginom-ai-agent/loginom-hub-schema"
import { matchesSkillTree, SkillTree } from "@loginom-ai-agent/loginom-hub-schema/skill-tree"
import { Skill } from "@opencode/plugin"
import type { RpcHandlers } from "@opencode/plugin/promise/rpc"
import { Flock } from "@opencode/util/flock"
import { Schema } from "effect"
import { importError, inspectHubBundle, offlineCatalogInfo, withOfflineCatalog, type ImportedItem } from "./hub-bundle"
import { readOnlineCatalog, readOnlineSkill, withOnlineCatalog, type OnlineSkill } from "./hub-catalog"
import { HubCatalogRpc, type HubBundleEntry, type HubCard, type HubInstallation } from "./hub-catalog-contract"
import type { OwnSkillEditor } from "./own-skills"
import { isHubSkillName } from "./skills"

const StoredInstallation = Schema.Struct({
  format: Schema.Literal(1),
  tier: itemRole,
  size: Schema.Number,
  item: Schema.Unknown,
  accepted: Schema.Boolean,
  files: SkillTree,
})
const decodeRecord = Schema.decodeUnknownSync(StoredInstallation)
const decodeCard = Schema.decodeUnknownSync(Card)
const ticketLifetime = 10 * 60_000
const ticketLimit = 8
const canonicalBase64 = /^[A-Za-z0-9+/]+={0,2}$/u

type Source = Omit<Parameters<typeof readOnlineCatalog>[0], "signal" | "online" | "onRevocations"> & {
  offlineRoot?: string
  agentVersion: string
  adminDenied?: (card: HubCard) => boolean
}
type ReviewedSkill = { skill: OnlineSkill; hash?: string }
type TicketEntry = {
  binding: symbol
  expires: number
  source: "online" | "offline"
  skills: readonly ReviewedSkill[]
  revoked: boolean
}
type InstallError = "blocked" | "preview" | "consent" | "installed" | "invalid" | "revoked"
type Allowed = (card: HubCard) => boolean

export const hubSkillID = (card: Pick<HubCard, "tier" | "id">) => `${card.tier}.${card.id}`

function read(path: string, id: string) {
  try {
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.size > 6 * treeLimit + 65_536) return
    const saved = decodeRecord(JSON.parse(readFileSync(path, "utf8")))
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

/** Server-scoped preview tickets and reloads. The installed bytes live in the service profile. */
export function hubSkillsProfile() {
  const tickets = new Map<string, TicketEntry>()
  const listeners = new Set<() => Promise<void>>()

  return function bind(source: Source, online: () => Promise<boolean>, allowed: Allowed) {
    const binding = Symbol()
    const directory = join(source.profile, "installed")
    const compatible = (card: HubCard) => supportsAgent(card, source.agentVersion)
    function revoke(source: TicketEntry["source"], withdrawn: ReadonlySet<string>) {
      for (const entry of tickets.values()) {
        if (entry.source === source && entry.skills.some(({ skill: { card } }) => withdrawn.has(itemPath(card.tier, card))))
          entry.revoked = true
      }
    }

    const available = async (signal: AbortSignal) => ({
      ...source,
      signal,
      online: await online(),
      onRevocations: (withdrawn: ReadonlySet<string>) => revoke("online", withdrawn),
    })

    function issueTicket(origin: TicketEntry["source"], skills: readonly ReviewedSkill[], expires = Infinity) {
      const ticket = crypto.randomUUID()
      tickets.set(ticket, { binding, expires: Math.min(expires, Date.now() + ticketLifetime), source: origin, skills, revoked: false })
      if (tickets.size > ticketLimit) {
        const oldest = tickets.keys().next().value
        if (oldest) tickets.delete(oldest)
      }
      return ticket
    }

    function ticketError(ticket: string, entry: TicketEntry, accepted: boolean): InstallError | undefined {
      if (tickets.get(ticket) !== entry || entry.expires <= Date.now()) return "preview"
      if (entry.revoked) return "revoked"
      if (entry.skills.some(({ skill }) => !allowed(skill.card))) return "blocked"
      if (!accepted && entry.skills.some(({ skill }) => skill.card.tier === "community")) return "consent"
    }

    async function installReviewed(ticket: string, entry: TicketEntry, accepted: boolean, signal: AbortSignal) {
      await mkdir(directory, { mode: 0o700, recursive: true })
      let changed = false
      let completed = false
      try {
        return await Flock.withLock("installation", async (): Promise<
          { error: InstallError } | { installations: HubInstallation[] }
        > => {
          const error = ticketError(ticket, entry, accepted)
          if (error) return { error }
          const existing = installed().skills
          const operations = entry.skills.map(({ skill }) => {
            const skillID = hubSkillID(skill.card)
            const path = join(directory, `${skillID}.json`)
            return { skill, skillID, path, previous: read(path, skillID) }
          })
          if (operations.some(({ skill: { item }, skillID, previous }) =>
            (previous?.valid && (previous.item.version !== item.version || previous.item.tree !== item.tree)) ||
            (entry.source === "offline" && existing.some((skill) => skill.skillID !== skillID && skill.card.id === item.id)),
          )) return { error: "installed" }

          const staged = []
          try {
            for (const { skill: { card, item, files }, path, previous } of operations) {
              signal.throwIfAborted()
              if (previous?.valid) continue
              const temp = join(directory, `.${crypto.randomUUID()}.pending`)
              staged.push({ temp, path })
              const record = StoredInstallation.make({ format: 1, tier: card.tier, size: card.size, item, accepted, files })
              await writeFile(temp, JSON.stringify(record), { mode: 0o600, flag: "wx" })
            }
            const error = ticketError(ticket, entry, accepted)
            if (error) return { error }
            signal.throwIfAborted()
            for (const { temp, path } of staged) {
              await rename(temp, path)
              changed = true
            }
          } finally {
            await Promise.all(staged.map(({ temp }) => rm(temp, { force: true })))
          }
          tickets.delete(ticket)
          completed = true
          return {
            installations: operations.map(({ skill: { card }, skillID }) => ({ card, skillID, status: "ready" })),
          }
        }, { dir: directory, signal })
      } finally {
        if (changed || completed) await Promise.all([...listeners].map((reload) => reload()))
      }
    }

    function installed() {
      const skills: HubInstallation[] = []
      const active: OnlineSkill[] = []
      let damaged = false
      let names: string[]
      try {
        names = readdirSync(directory)
      } catch (error) {
        return { skills, active, damaged: !(error instanceof Error && "code" in error && error.code === "ENOENT") }
      }
      for (const name of names.sort()) {
        if (!name.endsWith(".json")) continue
        const skillID = name.slice(0, -5)
        const entry = read(join(directory, name), skillID)
        if (!entry) {
          damaged = true
          continue
        }
        const status = !entry.valid ? "damaged" : allowed(entry.card) ? "ready" : "blocked"
        skills.push({ card: entry.card, skillID, status })
        if (status === "ready") active.push(entry)
      }
      return { skills, active, damaged }
    }

    const errors = {
      blocked: "The skill is disabled",
      preview: "Open a fresh preview before installing",
      revoked: "This catalog skill version was withdrawn",
      consent: "The user must accept the skill",
      installed: "A different version of this skill is already installed",
      invalid: "The catalog could not be verified",
    }

    function previewItem(item: ImportedItem, existing: readonly HubInstallation[], latest: readonly HubCard[]): HubBundleEntry {
      const { card } = item
      const previous = existing.find((entry) => entry.card.id === card.id && entry.status !== "damaged")
      const reason = !item.available ? "catalog"
        : card.kind !== "skill" ? "kind"
        : card.needs.internet ? "internet"
        : !allowed(card) ? (source.adminDenied?.(card) ? "admin" : "policy")
        : !compatible(card) ? "agent"
        : !latest.includes(card) && !previous ? "version"
        : undefined
      if (reason) return { card, status: "blocked", reason }
      if (previous) {
        return { card, status: previous.card.version === card.version && previous.card.tier === card.tier ? "installed" : "update" }
      }
      return { card, status: "new", files: item.skill?.files }
    }

    const handlers: RpcHandlers<typeof HubCatalogRpc> = {
      list: async (_, { signal }) => readOnlineCatalog(await available(signal)),
      installed: async () => {
        const { skills, damaged } = installed()
        return { skills, damaged }
      },
      preview: async (selection, call) => {
        const preview = await readOnlineSkill(
          await available(call.signal),
          selection,
          (card) => allowed(card) && compatible(card),
          (skill) => {
            const ticket = issueTicket("online", [{ skill }])
            return { ticket, card: skill.card, tree: skill.item.tree, files: skill.files }
          },
        )
        return preview ?? call.error("invalid", "The catalog skill could not be verified")
      },
      install: async ({ ticket, accepted }, call) => {
        const catalog = await available(call.signal)
        if (!catalog.online) return call.error("blocked", "Online installation is disabled")
        const entry = tickets.get(ticket)
        if (entry?.binding !== binding || entry.source !== "online") return call.error("preview", errors.preview)
        const error = ticketError(ticket, entry, accepted)
        if (error) return call.error(error, errors[error])
        const trusted = await withOnlineCatalog(catalog, async (_catalog, _dir, signal) =>
          installReviewed(ticket, entry, accepted, signal),
        )
        if (trusted.status !== "ready") return call.error("invalid", errors.invalid)
        if ("error" in trusted.value) return call.error(trusted.value.error, errors[trusted.value.error])
        return trusted.value.installations[0] ?? call.error("invalid", errors.invalid)
      },
      offlineInfo: async () => ({
        configured: !!source.offlineRoot && await Bun.file(source.offlineRoot).exists(),
        ...await offlineCatalogInfo(source).catch(() => ({})),
      }),
      previewBundle: async ({ archive }, call) => {
        try {
          if (!canonicalBase64.test(archive) || archive.length % 4 !== 0) throw new Error("Invalid Hub transport")
          const bytes = Buffer.from(archive, "base64")
          return await inspectHubBundle(source, bytes, call.signal, (preview) => {
            revoke("offline", preview.catalog.withdrawn)
            const existing = installed().skills
            const latest = latestCards(preview.items.filter((item) => item.available).map(({ card }) => card))
            const reviewed: ReviewedSkill[] = []
            const items = preview.items.map((item) => {
              const view = previewItem(item, existing, latest)
              if (view.status === "new" && item.skill) reviewed.push({ skill: item.skill, hash: item.hash })
              return view
            })
            const ticket = reviewed.length
              ? issueTicket("offline", reviewed, Math.min(preview.expires, preview.currentExpires))
              : undefined
            return {
              name: preview.name,
              expires: preview.expires,
              currentExpires: preview.currentExpires,
              older: preview.older,
              items,
              ...(ticket ? { ticket } : {}),
            }
          })
        } catch (error) {
          return call.error(importError(error), "The Hub bundle could not be verified")
        }
      },
      installBundle: async ({ ticket, accepted }, call) => {
        const entry = tickets.get(ticket)
        if (entry?.binding !== binding || entry.source !== "offline") return call.error("preview", errors.preview)
        const error = ticketError(ticket, entry, accepted)
        if (error) return call.error(error, errors[error])
        try {
          const result = await withOfflineCatalog(source, call.signal, async ({ catalog }) => {
            revoke("offline", catalog.withdrawn)
            if (entry.skills.some(({ skill: { card }, hash }) =>
              catalog.targets.get(itemPath(card.tier, card))?.target.hashes.sha256 !== hash,
            )) return { error: "preview" as const }
            return installReviewed(ticket, entry, accepted, call.signal)
          })
          if ("error" in result) return call.error(result.error, errors[result.error])
          return result.installations
        } catch (error) {
          return call.error(importError(error), "The Hub bundle could not be installed")
        }
      },
    }

    return {
      handlers,
      apply(editor: Pick<OwnSkillEditor, "add">) {
        for (const { card, files } of installed().active) {
          const id = hubSkillID(card)
          const instructions = files.find((file) => file.path === "SKILL.md")
          if (!instructions) continue
          editor.add(
            Skill.Info.make({
              id: Skill.ID.make(id),
              name: Skill.Name.make(id),
              description: card.summary,
              path: Skill.Info.fields.path.make(`skill://${id}/SKILL.md`),
              content: instructions.text,
            }),
            Object.fromEntries(files.filter((file) => file !== instructions).map(({ path, text }) => [path, text])),
          )
        }
      },
      canInvoke(id: string) {
        if (!isHubSkillName(id)) return true
        if (!/^[a-z]+\.[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id)) return false
        const entry = read(join(directory, `${id}.json`), id)
        return !!entry?.valid && allowed(entry.card)
      },
      watch(reload: () => Promise<void>) {
        listeners.add(reload)
        return () => {
          listeners.delete(reload)
          for (const [ticket, entry] of tickets) if (entry.binding === binding) tickets.delete(ticket)
        }
      },
    }
  }
}
