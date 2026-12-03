import { compareItemVersions, itemPath, type Item } from "@loginom-ai-agent/loginom-hub-schema"
import { matchesSkillTree } from "@loginom-ai-agent/loginom-hub-schema/skill-tree"
import { Skill } from "@opencode/plugin"
import type { RpcHandlers } from "@opencode/plugin/promise/rpc"
import { currentSkill, readOnlineCatalog, readOnlineSkill, withOnlineCatalog, type OnlineSkill } from "./hub-catalog"
import {
  HubCatalogRpc,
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

type Source = Omit<Parameters<typeof readOnlineCatalog>[0], "signal" | "online" | "onRevocations">
type Allowed = (card: HubCard) => boolean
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

/** Server-scoped preview tickets and reloads. The installed bytes live in the service profile. */
export function hubSkillsProfile() {
  const tickets = new Map<
    string,
    {
      binding: symbol
      profile: string
      expires: number
      skill: OnlineSkill
      revision: string | undefined
      updating: boolean
      revoked: boolean
    }
  >()
  const listeners = new Set<{ profile: string; reload: () => Promise<void> }>()

  return function bind(source: Source, online: () => Promise<boolean>, allowed: Allowed) {
    const binding = Symbol()
    const state = hubSkillState(source.profile)
    const reload = () =>
      Promise.all([...listeners].filter((entry) => entry.profile === source.profile).map((entry) => entry.reload()))
    const available = async (signal: AbortSignal) => ({
      ...source,
      signal,
      online: await online(),
      onRevocations(withdrawn: ReadonlySet<string>) {
        for (const entry of tickets.values()) {
          if (entry.profile === source.profile && withdrawn.has(itemPath(entry.skill.card.tier, entry.skill.card)))
            entry.revoked = true
        }
      },
    })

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

    function restorable(snapshot: NonNullable<SkillState["active"]>, catalog: SignedCatalog) {
      const target = currentSkill(catalog, snapshot.card)
      if (!target || !allowed(target.card)) return false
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
            return previous && isUpdate(previous, card) && allowed(card)
          }),
        }
      },
      installed: async () => {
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
          allowed,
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
            const ticket = crypto.randomUUID()
            tickets.set(ticket, {
              binding,
              profile: source.profile,
              expires: Date.now() + ticketLifetime,
              skill,
              revision: journal.events.at(-1)?.id,
              updating: !!update,
              revoked: false,
            })
            if (tickets.size > ticketLimit) {
              const oldest = tickets.keys().next().value
              if (oldest) tickets.delete(oldest)
            }
            return { ticket, card: skill.card, tree: skill.item.tree, files: skill.files, ...(update && { update }) }
          },
        )
        return preview ?? call.error("invalid", "The catalog skill could not be verified")
      },
      install: async ({ ticket, accepted }, call) => {
        const input = await available(call.signal)
        if (!input.online) return call.error("blocked", "Online installation is disabled")
        const entry = tickets.get(ticket)
        if (entry?.binding !== binding || entry.expires <= Date.now())
          return call.error("preview", "Open a fresh preview before installing")
        if (entry.revoked) return call.error("revoked", "This catalog skill version was withdrawn")
        const { card, item } = entry.skill
        if (!allowed(card)) return call.error("blocked", "The skill is disabled")
        if (card.tier === "community" && !accepted) return call.error("consent", "The user must accept the skill")

        // Hold the catalog lock through the journal commit so a concurrent refresh cannot publish a revocation.
        const trusted = await withOnlineCatalog(input, async (catalog, _dir, signal) =>
          state.locked(card.id, signal, async () => {
            if (tickets.get(ticket) !== entry || entry.expires <= Date.now())
              return call.error("preview", "Open a fresh preview before installing")
            if (entry.revoked) return call.error("revoked", "This catalog skill version was withdrawn")
            const target = currentSkill(catalog, card)
            if (!target || JSON.stringify(target.item) !== JSON.stringify(item))
              return call.error("invalid", "The reviewed skill is no longer in the catalog")
            if (!allowed(target.card)) return call.error("blocked", "The skill is disabled")
            const journal = state.read(card.id)
            if (!canInstallInto(journal, card)) return call.error("invalid", "The installed skill history could not be read")
            let revision = journal.events.at(-1)?.id
            const active = journal.active
            const previous = active && state.load(active)
            if (!previous?.valid || !sameSelection(previous.card, card) || previous.item.tree !== item.tree) {
              if (
                entry.revision !== revision ||
                (entry.updating
                  ? !previous?.valid || !isUpdate(previous.card, card)
                  : active && !sameSelection(active.card, card))
              )
                return call.error("installed", "The installed skill changed since the preview")
              const after = await state.record(entry.skill, accepted, signal)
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
        const result = await state.locked(selection.id, call.signal, async () => {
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
      revert: async ({ id, event }, call) => {
        const commit = (signal: AbortSignal, catalog?: SignedCatalog) =>
          state.locked(id, signal, async () => {
            const journal = state.read(id)
            const last = journal.events.at(-1)
            if (last?.reverts === event) return {}
            if (last?.id !== event || last.kind === "revert" || (!last.before && !restoresAbsence(last)))
              return call.error("stale", "The installed skill changed")
            if (last.before && (!catalog || !restorable(last.before, catalog)))
              return call.error("invalid", "The previous skill cannot be verified")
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
      apply(editor: HubSkillEditor) {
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
      canInvoke(id: string) {
        return !isHubSkillName(id) || !!resolve(id)
      },
      watch(reload: () => Promise<void>) {
        const listener = { profile: source.profile, reload }
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
          for (const [ticket, entry] of tickets) if (entry.binding === binding) tickets.delete(ticket)
        }
      },
    }
  }
}
