import { lstatSync, readFileSync, readdirSync } from "node:fs"
import { mkdir, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { UploadRpc } from "@loginom-ai-agent/loginom-host/package-upload"
import { Card, itemPath, itemRole, latestCards, loginomCompatibility, readItem, supportsAgent, treeLimit } from "@loginom-ai-agent/loginom-hub-schema"
import { matchesSkillTree, SkillTree } from "@loginom-ai-agent/loginom-hub-schema/skill-tree"
import { Skill } from "@opencode/plugin"
import type { RpcHandlers } from "@opencode/plugin/promise/rpc"
import { Flock } from "@opencode/util/flock"
import { Schema } from "effect"
import { ServiceHost } from "./host"
import { importError, inspectHubBundle, offlineCatalogInfo, withOfflineCatalog, type ImportedItem } from "./hub-bundle"
import { readOnlineCatalog, readOnlineScenario, readOnlineSkill, withOnlineCatalog, type OnlineScenario, type OnlineSkill } from "./hub-catalog"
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
type TicketSource = "online" | "offline"
type SkillPreview = { kind: "skill"; source: TicketSource; skills: readonly ReviewedSkill[] }
type Prepared =
  | SkillPreview
  | { kind: "scenario"; scenario: OnlineScenario; generation: number; supported: boolean }
type TicketEntry = Prepared & { binding: symbol; expires: number; revoked: boolean }
type InstallError = "blocked" | "preview" | "consent" | "installed" | "invalid" | "revoked"
const invalidPreview = {
  preview: "Open a fresh catalog preview",
  revoked: "This catalog version was withdrawn",
  invalid: "The catalog could not be verified",
}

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

/** Server-scoped Hub previews and skill reloads. */
export function hubSkillsProfile() {
  const tickets = new Map<string, TicketEntry>()
  const listeners = new Set<() => Promise<void>>()

  return async function bind(
    source: Source,
    onlineSignal: () => Promise<AbortSignal>,
    admit: (card: HubCard, online: boolean) => boolean,
    upload: RpcHandlers<typeof UploadRpc>["upload"],
  ) {
    const binding = Symbol()
    const directory = join(source.profile, "installed")
    const compatible = (card: HubCard) => supportsAgent(card, source.agentVersion)
    let network = await onlineSignal()
    // The skill registry's synchronous transform is rebuilt when a check observes a mode change.
    let appliedOnline = !network.aborted
    let reloadSkills: (() => Promise<void>) | undefined
    const allowed = (card: HubCard) => admit(card, !network.aborted)
    async function refreshNetwork() {
      const current = await onlineSignal()
      network = current
      if (appliedOnline !== !current.aborted) await reloadSkills?.()
      return current
    }
    function revoke(origin: TicketSource, withdrawn: ReadonlySet<string>) {
      const isWithdrawn = (card: HubCard) => withdrawn.has(itemPath(card.tier, card))
      for (const entry of tickets.values()) {
        const affected = entry.kind === "scenario"
          ? origin === "online" && isWithdrawn(entry.scenario.card)
          : entry.source === origin && entry.skills.some(({ skill }) => isWithdrawn(skill.card))
        if (affected) entry.revoked = true
      }
    }

    const available = async (signal: AbortSignal) => {
      const current = await refreshNetwork()
      return {
        ...source,
        signal: AbortSignal.any([signal, current]),
        online: !current.aborted,
        onRevocations: (withdrawn: ReadonlySet<string>) => revoke("online", withdrawn),
      }
    }

    function issueTicket(prepared: Prepared, expires = Infinity) {
      const ticket = crypto.randomUUID()
      tickets.set(ticket, { ...prepared, binding, expires: Math.min(expires, Date.now() + ticketLifetime), revoked: false })
      if (tickets.size > ticketLimit) {
        const oldest = tickets.keys().next().value
        if (oldest) tickets.delete(oldest)
      }
      return ticket
    }

    function previewIssue(ticket: string, entry: TicketEntry): "preview" | "revoked" | undefined {
      if (entry.binding !== binding || tickets.get(ticket) !== entry || entry.expires <= Date.now()) return "preview"
      if (entry.revoked) return "revoked"
    }

    function ticketError(ticket: string, entry: TicketEntry & SkillPreview, accepted: boolean): InstallError | undefined {
      const issue = previewIssue(ticket, entry)
      if (issue) return issue
      if (entry.skills.some(({ skill }) => !allowed(skill.card))) return "blocked"
      if (!accepted && entry.skills.some(({ skill }) => skill.card.tier === "community")) return "consent"
    }

    async function installReviewed(ticket: string, entry: TicketEntry & SkillPreview, accepted: boolean, signal: AbortSignal) {
      await mkdir(directory, { mode: 0o700, recursive: true })
      let changed = false
      let completed = false
      try {
        return await Flock.withLock("installation", async (): Promise<
          { error: InstallError } | { installations: HubInstallation[] }
        > => {
          await refreshNetwork()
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
            await refreshNetwork()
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
        await refreshNetwork()
        const { skills, damaged } = installed()
        return { skills, damaged }
      },
      preview: async (selection, call) => {
        const preview = await readOnlineSkill(
          await available(call.signal),
          selection,
          (card) => allowed(card) && compatible(card),
          (skill) => {
            const ticket = issueTicket({ kind: "skill", source: "online", skills: [{ skill }] })
            return { ticket, card: skill.card, tree: skill.item.tree, files: skill.files }
          },
        )
        return preview ?? call.error("invalid", "The catalog skill could not be verified")
      },
      install: async ({ ticket, accepted }, call) => {
        const catalog = await available(call.signal)
        if (!catalog.online) return call.error("blocked", "Online installation is disabled")
        const entry = tickets.get(ticket)
        if (entry?.kind !== "skill" || entry.source !== "online") return call.error("preview", errors.preview)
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
          return await inspectHubBundle(source, bytes, call.signal, async (preview) => {
            await refreshNetwork()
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
              ? issueTicket({ kind: "skill", source: "offline", skills: reviewed }, Math.min(preview.expires, preview.currentExpires))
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
        if (entry?.kind !== "skill" || entry.source !== "offline") return call.error("preview", errors.preview)
        await refreshNetwork()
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
      previewScenario: async ({ generation, ...selection }, call) => {
        const catalog = await available(call.signal)
        const version = catalog.online ? await ServiceHost.packageLoginomVersion(generation).catch(() => undefined) : undefined
        const preview = await readOnlineScenario(catalog, selection, (scenario) => {
          const compatibility = loginomCompatibility(version, scenario.card.requires.loginom)
          return {
            ticket: issueTicket({ kind: "scenario", scenario, generation, supported: compatibility?.supported !== false }),
            card: scenario.card,
            name: scenario.name,
            readme: scenario.readme,
            ...(compatibility && { compatibility }),
          }
        })
        return preview ?? call.error("invalid", "The catalog scenario could not be verified")
      },
      openScenario: async ({ ticket }, call) => {
        const catalog = await available(call.signal)
        if (!catalog.online) return call.error("blocked", "Online catalog is disabled")
        const entry = tickets.get(ticket)
        if (entry?.kind !== "scenario") return call.error("preview", invalidPreview.preview)
        const issue = previewIssue(ticket, entry)
        if (issue) return call.error(issue, invalidPreview[issue])
        if (!compatible(entry.scenario.card)) return call.error("incompatible", "The agent version is incompatible", "agent")
        if (!entry.supported) return call.error("incompatible", "The connected Loginom version is incompatible")
        const { generation, scenario: { name, bytes } } = entry
        let uploadAttempted = false
        // Recheck the ticket after refreshing revocations under the catalog lock.
        const trusted = await withOnlineCatalog(catalog, async (_catalog, _dir, signal) => {
          const issue = previewIssue(ticket, entry)
          if (issue) return { issue }
          signal.throwIfAborted()
          // A lost or ambiguous upload reply must never allow the same ticket to write again.
          tickets.delete(ticket)
          uploadAttempted = true
          // The upload keeps its own deadline after catalog verification.
          return { result: await upload({ generation, name, content: bytes.toBase64() }, { ...call, signal: catalog.signal }) }
        })
        call.signal.throwIfAborted()
        if (trusted.status !== "ready") {
          if (uploadAttempted) return call.error("uncertain", "Package upload or cleanup not confirmed")
          return call.error("invalid", invalidPreview.invalid)
        }
        if (trusted.value.issue) return call.error(trusted.value.issue, invalidPreview[trusted.value.issue])
        return trusted.value.result
      },
    }

    return {
      handlers,
      apply(editor: Pick<OwnSkillEditor, "add">) {
        appliedOnline = !network.aborted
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
      async canInvoke(ids: readonly string[]) {
        const hubIDs = ids.filter(isHubSkillName)
        if (hubIDs.length === 0) return true
        await refreshNetwork()
        return hubIDs.every((id) => {
          if (!/^[a-z]+\.[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id)) return false
          const entry = read(join(directory, `${id}.json`), id)
          return !!entry?.valid && allowed(entry.card)
        })
      },
      watch(reload: () => Promise<void>) {
        reloadSkills = reload
        listeners.add(reload)
        return () => {
          reloadSkills = undefined
          listeners.delete(reload)
          for (const [ticket, entry] of tickets) if (entry.binding === binding) tickets.delete(ticket)
        }
      },
    }
  }
}
