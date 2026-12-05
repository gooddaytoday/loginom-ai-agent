import type { UploadRpc } from "@loginom-ai-agent/loginom-host/package-upload"
import { compareItemVersions, itemPath, latestCards, loginomCompatibility, supportsAgent, type Item } from "@loginom-ai-agent/loginom-hub-schema"
import { matchesSkillTree } from "@loginom-ai-agent/loginom-hub-schema/skill-tree"
import { Skill } from "@opencode/plugin"
import type { RpcHandlers } from "@opencode/plugin/promise/rpc"
import { ServiceHost } from "./host"
import { importError, inspectHubBundle, offlineCatalogInfo, withOfflineCatalog, type ImportedItem } from "./hub-bundle"
import { currentSkill, readOnlineCatalog, readOnlineScenario, readOnlineSkill, withOnlineCatalog, type OnlineScenario, type OnlineSkill } from "./hub-catalog"
import {
  HubCatalogRpc,
  type HubBundleEntry,
  type HubCard,
  type HubHistoryEntry,
  type HubInstallation,
  type HubPreview,
} from "./hub-catalog-contract"
import { hubSkillID, hubSkillState, isHubItemID, sameSelection } from "./hub-skill-state"
import type { OwnSkillEditor } from "./own-skills"
import { isHubSkillName } from "./skills"

export { hubSkillID } from "./hub-skill-state"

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
type OfflinePreview = { kind: "offline"; skills: readonly ReviewedSkill[] }
type Prepared =
  | OfflinePreview
  | { kind: "online"; skill: OnlineSkill; revision: string | undefined; updating: boolean }
  | { kind: "scenario"; scenario: OnlineScenario; generation: number; supported: boolean }
type TicketEntry = Prepared & { binding: symbol; profile: string; expires: number; revoked: boolean }
type InstallError = "blocked" | "preview" | "consent" | "installed" | "invalid" | "revoked"
const invalidPreview = {
  preview: "Open a fresh catalog preview",
  revoked: "This catalog version was withdrawn",
  invalid: "The catalog could not be verified",
}
export type HubSkillEditor = OwnSkillEditor & { alias(from: string, to: string): void }

function isPromotion(before: HubCard, after: HubCard) {
  return before.id === after.id && before.tier === "community" && after.tier === "verified"
}

type SkillState = ReturnType<ReturnType<typeof hubSkillState>["read"]>
type JournalEvent = SkillState["events"][number]
type SignedCatalog = Parameters<typeof currentSkill>[0]

function hasPromotion(journal: SkillState) {
  return (
    journal.legacyPromotion ||
    journal.events.some(({ before, after }) => before && after && isPromotion(before.card, after.card))
  )
}

function canInstallInto(journal: SkillState, card: HubCard) {
  return !journal.damaged || journal.repairTier === card.tier
}

function restoresAbsence(event: JournalEvent) {
  return event.kind === "install" && !!event.after && !event.before
}

function isUpdate(before: HubCard, after: HubCard) {
  if (before.id !== after.id || after.kind !== "skill") return false
  const order = compareItemVersions(after.version, before.version)
  return (before.tier === after.tier && order > 0) || (isPromotion(before, after) && order >= 0)
}

function immutableContent({ review: _review, ...item }: Item) {
  return JSON.stringify(item)
}

function difference(before: OnlineSkill, after: OnlineSkill): NonNullable<HubPreview["update"]> {
  const previous = new Map(before.files.map(({ path, text }) => [path, text]))
  const files: Array<NonNullable<HubPreview["update"]>["files"][number]> = []
  for (const { path, text } of after.files) {
    const old = previous.get(path)
    if (old === undefined) files.push({ path, kind: "added" })
    else if (old !== text) files.push({ path, kind: "changed", before: old })
    previous.delete(path)
  }
  for (const [path, text] of previous) files.push({ path, kind: "removed", before: text })
  return { before: before.card, files }
}

/** Server-scoped Hub previews and skill reloads. */
export function hubSkillsProfile() {
  const tickets = new Map<string, TicketEntry>()
  const listeners = new Set<{ profile: string; reload: () => Promise<void> }>()

  return async function bind(
    source: Source,
    onlineSignal: () => Promise<AbortSignal>,
    admit: (card: HubCard, online: boolean) => boolean,
    upload: RpcHandlers<typeof UploadRpc>["upload"],
  ) {
    const binding = Symbol()
    const state = hubSkillState(source.profile)
    const reload = () =>
      Promise.all([...listeners].filter((entry) => entry.profile === source.profile).map((entry) => entry.reload()))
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
        if (entry.profile !== source.profile) continue
        const affected = entry.kind === "offline"
          ? origin === "offline" && entry.skills.some(({ skill }) => isWithdrawn(skill.card))
          : origin === "online" && isWithdrawn(entry.kind === "scenario" ? entry.scenario.card : entry.skill.card)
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
      tickets.set(ticket, { ...prepared, binding, profile: source.profile, expires: Math.min(expires, Date.now() + ticketLifetime), revoked: false })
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


    function bundleError(ticket: string, entry: TicketEntry & OfflinePreview, accepted: boolean): InstallError | undefined {
      const issue = previewIssue(ticket, entry)
      if (issue) return issue
      if (entry.skills.some(({ skill }) => !allowed(skill.card))) return "blocked"
      if (!accepted && entry.skills.some(({ skill }) => skill.card.tier === "community")) return "consent"
    }

    async function installReviewed(ticket: string, entry: TicketEntry & OfflinePreview, accepted: boolean, signal: AbortSignal) {
      let changed = false
      try {
        return await state.locked(signal, async (): Promise<
          { error: InstallError } | { installations: HubInstallation[] }
        > => {
          await refreshNetwork()
          const error = bundleError(ticket, entry, accepted)
          if (error) return { error }
          const operations = entry.skills.map(({ skill }) => {
            const journal = state.read(skill.card.id)
            const previous = journal.active && state.load(journal.active)
            return { skill, journal, previous }
          })
          if (operations.some(({ journal, previous, skill }) =>
            journal.damaged ||
            (journal.active && !sameSelection(journal.active.card, skill.card)) ||
            (previous?.valid && previous.item.tree !== skill.item.tree),
          )) return { error: "installed" }

          const staged = []
          for (const { skill, journal, previous } of operations) {
            const after = previous?.valid ? undefined : await state.record(skill, accepted, signal)
            staged.push({ skill, journal, after })
          }
          await refreshNetwork()
          const issue = bundleError(ticket, entry, accepted)
          if (issue) return { error: issue }
          const installations = []
          for (const { skill: { card }, journal, after } of staged) {
            const revision = after
              ? await state.commit(card.id, journal, { kind: "install", after }, signal)
              : journal.events.at(-1)?.id ?? "legacy"
            changed ||= !!after
            installations.push({ card, skillID: hubSkillID(card), revision, status: "ready" } satisfies HubInstallation)
          }
          tickets.delete(ticket)
          return { installations }
        })
      } finally {
        if (changed) await reload()
      }
    }

    function installed() {
      const skills: HubInstallation[] = []
      const active: Array<{ skill: OnlineSkill; promoted: boolean }> = []
      const list = state.list()
      let damaged = list.damaged
      for (const id of list.ids) {
        const journal = state.read(id)
        damaged ||= journal.damaged
        if (!journal.active) continue
        const { card } = journal.active
        const entry = state.load(journal.active)
        const status = !entry?.valid ? "damaged" : allowed(card) ? "ready" : "blocked"
        skills.push({ card, skillID: hubSkillID(card), revision: journal.events.at(-1)?.id ?? "legacy", status })
        if (entry && status === "ready") {
          const promoted = card.tier === "verified" && !!hasPromotion(journal)
          active.push({ skill: entry, promoted })
        }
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

    function restorable(snapshot: NonNullable<SkillState["active"]>, catalog: SignedCatalog) {
      const target = currentSkill(catalog, snapshot.card)
      if (!target || !allowed(target.card) || !compatible(target.card)) return false
      const saved = state.load(snapshot)
      return (
        !!saved?.valid &&
        immutableContent(saved.item) === immutableContent(target.item) &&
        matchesSkillTree(target.item, saved.files)
      )
    }

    const handlers: RpcHandlers<typeof HubCatalogRpc> = {
      list: async (_, { signal }) => {
        const result = await readOnlineCatalog(await available(signal))
        if (result.status !== "ready") return result
        const installedCards = new Map(
          installed()
            .skills.filter(({ status }) => status !== "damaged")
            .map(({ card }) => [card.id, card]),
        )
        return {
          ...result,
          updates: result.cards.filter((card) => {
            const previous = installedCards.get(card.id)
            return previous && isUpdate(previous, card) && allowed(card) && compatible(card)
          }),
        }
      },
      installed: async () => {
        await refreshNetwork()
        const { skills, damaged } = installed()
        return { skills, damaged }
      },
      history: async ({ localOnly }, { signal }) => {
        const journals = state.list().ids.map((id) => state.read(id))
        const entries = (catalog?: SignedCatalog) =>
          journals
            .flatMap(({ events }) =>
              events.toReversed().map(
                (entry, index): HubHistoryEntry => ({
                  id: entry.id,
                  date: entry.date,
                  kind: entry.kind,
                  ...(entry.before && { before: entry.before.card }),
                  ...(entry.after && { after: entry.after.card }),
                  canRevert:
                    index === 0 &&
                    entry.kind !== "revert" &&
                    (entry.before ? !!catalog && restorable(entry.before, catalog) : restoresAbsence(entry)),
                }),
              ),
            )
            .sort((a, b) => b.date.localeCompare(a.date))

        if (
          localOnly ||
          !journals.some(({ events }) => {
            const last = events.at(-1)
            return last?.before && last.kind !== "revert"
          })
        )
          return { events: entries() }

        const result = await withOnlineCatalog(await available(signal), async (catalog) => entries(catalog))
        return { events: result.status === "ready" ? result.value : entries() }
      },
      preview: async (selection, call) => {
        const preview = await readOnlineSkill(
          await available(call.signal),
          selection,
          (card) => allowed(card) && compatible(card),
          (skill): HubPreview | undefined => {
            const journal = state.read(skill.card.id)
            if (!canInstallInto(journal, skill.card)) return
            const previous = journal.active && state.load(journal.active)
            let update: HubPreview["update"]
            if (journal.active && !sameSelection(journal.active.card, skill.card)) {
              if (!previous?.valid || !isUpdate(previous.card, skill.card)) return
              if (
                previous.card.version === skill.card.version &&
                immutableContent(previous.item) !== immutableContent(skill.item)
              )
                return
              update = difference(previous, skill)
            }
            if (selection.update && !update) return
            const ticket = issueTicket({ kind: "online", skill, revision: journal.events.at(-1)?.id, updating: !!update })
            return { ticket, card: skill.card, tree: skill.item.tree, files: skill.files, ...(update && { update }) }
          },
        )
        return preview ?? call.error("invalid", "The catalog skill could not be verified")
      },
      install: async ({ ticket, accepted }, call) => {
        const input = await available(call.signal)
        if (!input.online) return call.error("blocked", "Online installation is disabled")
        const entry = tickets.get(ticket)
        if (entry?.kind !== "online" || entry.binding !== binding || entry.expires <= Date.now())
          return call.error("preview", "Open a fresh preview before installing")
        if (entry.revoked) return call.error("revoked", "This catalog skill version was withdrawn")
        const { card, item } = entry.skill
        if (!allowed(card)) return call.error("blocked", "The skill is disabled")
        if (card.tier === "community" && !accepted) return call.error("consent", "The user must accept the skill")

        // Hold the catalog lock through the journal commit so a concurrent refresh cannot publish a revocation.
        const trusted = await withOnlineCatalog(input, async (catalog, _dir, signal) =>
          state.locked(signal, async () => {
            await refreshNetwork()
            if (tickets.get(ticket) !== entry || entry.expires <= Date.now())
              return call.error("preview", "Open a fresh preview before installing")
            if (entry.revoked) return call.error("revoked", "This catalog skill version was withdrawn")
            const target = currentSkill(catalog, card)
            if (!target || JSON.stringify(target.item) !== JSON.stringify(item))
              return call.error("invalid", "The reviewed skill is no longer in the catalog")
            if (network.aborted || !allowed(target.card) || !compatible(target.card)) return call.error("blocked", "The skill is disabled")
            const journal = state.read(card.id)
            if (!canInstallInto(journal, card)) return call.error("invalid", "The installed skill history could not be read")
            let revision = journal.events.at(-1)?.id
            const active = journal.active
            const previous = active && state.load(active)
            if (!previous?.valid || !sameSelection(previous.card, card) || previous.item.tree !== item.tree) {
              if (
                (previous?.valid && sameSelection(previous.card, card)) ||
                entry.revision !== revision ||
                (entry.updating
                  ? !previous?.valid || !isUpdate(previous.card, card)
                  : active && !sameSelection(active.card, card))
              )
                return call.error("installed", "The installed skill changed since the preview")
              const after = await state.record(entry.skill, accepted, signal)
              await refreshNetwork()
              const issue = previewIssue(ticket, entry)
              if (issue) return call.error(issue, errors[issue])
              if (network.aborted || !allowed(target.card)) return call.error("blocked", errors.blocked)
              revision = await state.commit(
                card.id,
                journal,
                {
                  kind: entry.updating ? "update" : "install",
                  ...(previous?.valid && active && { before: active }),
                  after,
                },
                signal,
              )
            }
            tickets.delete(ticket)
            return {
              card,
              skillID: hubSkillID(card),
              revision: revision ?? "legacy",
              status: "ready",
            } satisfies HubInstallation
          }),
        )
        if (trusted.status !== "ready") return call.error("invalid", "The catalog could not be verified")
        if ("status" in trusted.value) await reload()
        return trusted.value
      },
      remove: async (selection, call) => {
        const result = await state.locked(call.signal, async () => {
          const journal = state.read(selection.id)
          if (journal.damaged) return call.error("invalid", "The installed skill history could not be read")
          const last = journal.events.at(-1)
          if (
            last?.kind === "remove" &&
            last.before &&
            sameSelection(last.before.card, selection) &&
            (journal.events.at(-2)?.id ?? "legacy") === selection.revision
          )
            return {}
          if (
            !journal.active ||
            (last?.id ?? "legacy") !== selection.revision ||
            !sameSelection(journal.active.card, selection)
          )
            return call.error("stale", "The installed skill changed")
          await state.commit(selection.id, journal, { kind: "remove", before: journal.active }, call.signal)
          return {}
        })
        if (!("type" in result)) await reload()
        return result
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
              ? issueTicket({ kind: "offline", skills: reviewed }, Math.min(preview.expires, preview.currentExpires))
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
        if (entry?.kind !== "offline") return call.error("preview", errors.preview)
        await refreshNetwork()
        const error = bundleError(ticket, entry, accepted)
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
          const uploaded = await upload({ generation, name, content: bytes.toBase64() }, { ...call, signal: catalog.signal })
          // Host verifies the physical path against the connected account. Hub uses the picker's logical folder.
          return { result: "type" in uploaded ? uploaded : { ...uploaded, path: `/user/${name}` } }
        })
        call.signal.throwIfAborted()
        if (trusted.status !== "ready") {
          if (uploadAttempted) return call.error("uncertain", "Package upload or cleanup not confirmed")
          return call.error("invalid", invalidPreview.invalid)
        }
        if (trusted.value.issue) return call.error(trusted.value.issue, invalidPreview[trusted.value.issue])
        return trusted.value.result
      },
      revert: async ({ id, event }, call) => {
        const commit = (signal: AbortSignal, catalog?: SignedCatalog) =>
          state.locked(signal, async () => {
            const journal = state.read(id)
            const last = journal.events.at(-1)
            if (last?.reverts === event) return {}
            if (last?.id !== event || last.kind === "revert" || (!last.before && !restoresAbsence(last)))
              return call.error("stale", "The installed skill changed")
            if (last.before) {
              await refreshNetwork()
              if (network.aborted || !catalog || !restorable(last.before, catalog))
                return call.error("invalid", "The previous skill cannot be verified")
            }
            await state.commit(
              id,
              journal,
              {
                kind: "revert",
                ...(last.after && { before: last.after }),
                ...(last.before && { after: last.before }),
                reverts: event,
              },
              signal,
            )
            return {}
          })

        const last = state.read(id).events.at(-1)
        const trusted =
          last?.id === event && last.before
            ? await withOnlineCatalog(await available(call.signal), (catalog, _dir, signal) => commit(signal, catalog))
            : { status: "ready", value: await commit(call.signal) }
        if (trusted.status !== "ready") return call.error("invalid", "The catalog could not be verified")
        if (!("type" in trusted.value)) await reload()
        return trusted.value
      },
    }

    function resolve(id: string) {
      if (!isHubSkillName(id)) return
      const match = /^(?:loginom|community|verified)\.([a-z0-9]+(?:-[a-z0-9]+)*)$/u.exec(id)
      if (!match?.[1] || !isHubItemID(match[1])) return
      const journal = state.read(match[1])
      const current = journal.active && state.load(journal.active)
      if (!current?.valid || !allowed(current.card)) return
      const canonical = hubSkillID(current.card)
      if (id === canonical) return canonical
      if (id.startsWith("community.") && current.card.tier === "verified" && hasPromotion(journal)) return canonical
    }

    return {
      handlers,
      apply(editor: Pick<HubSkillEditor, "add" | "alias">) {
        appliedOnline = !network.aborted
        for (const {
          skill: { card, files },
          promoted,
        } of installed().active) {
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
          if (promoted) editor.alias(`community.${card.id}`, id)
        }
      },
      resolve,
      async canInvoke(ids: readonly string[]) {
        const hubIDs = ids.filter(isHubSkillName)
        if (hubIDs.length === 0) return true
        await refreshNetwork()
        return hubIDs.every((id) => !!resolve(id))
      },
      watch(reload: () => Promise<void>) {
        reloadSkills = reload
        const listener = { profile: source.profile, reload }
        listeners.add(listener)
        return () => {
          reloadSkills = undefined
          listeners.delete(listener)
          for (const [ticket, entry] of tickets) if (entry.binding === binding) tickets.delete(ticket)
        }
      },
    }
  }
}
