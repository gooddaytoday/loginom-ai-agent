import { lstatSync, readFileSync, readdirSync } from "node:fs"
import { mkdir, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { Card, itemPath, itemRole, readItem, treeLimit } from "@loginom-ai-agent/loginom-hub-schema"
import { matchesSkillTree, SkillTree } from "@loginom-ai-agent/loginom-hub-schema/skill-tree"
import { Skill } from "@opencode/plugin"
import type { RpcHandlers } from "@opencode/plugin/promise/rpc"
import { Flock } from "@opencode/util/flock"
import { Schema } from "effect"
import { readOnlineCatalog, readOnlineSkill, withOnlineCatalog, type OnlineSkill } from "./hub-catalog"
import { HubCatalogRpc, type HubCard, type HubInstallation } from "./hub-catalog-contract"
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

type Source = Omit<Parameters<typeof readOnlineCatalog>[0], "signal" | "online" | "onRevocations">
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
  const tickets = new Map<string, { binding: symbol; expires: number; skill: OnlineSkill; revoked: boolean }>()
  const listeners = new Set<() => Promise<void>>()

  return function bind(source: Source, online: () => Promise<boolean>, allowed: Allowed) {
    const binding = Symbol()
    const directory = join(source.profile, "installed")
    const available = async (signal: AbortSignal) => ({
      ...source,
      signal,
      online: await online(),
      onRevocations(withdrawn: ReadonlySet<string>) {
        for (const entry of tickets.values()) {
          if (withdrawn.has(itemPath(entry.skill.card.tier, entry.skill.card))) entry.revoked = true
        }
      },
    })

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

    const handlers: RpcHandlers<typeof HubCatalogRpc> = {
      list: async (_, { signal }) => readOnlineCatalog(await available(signal)),
      installed: async () => {
        const { skills, damaged } = installed()
        return { skills, damaged }
      },
      preview: async (selection, call) => {
        const preview = await readOnlineSkill(await available(call.signal), selection, allowed, (skill) => {
          const ticket = crypto.randomUUID()
          tickets.set(ticket, { binding, expires: Date.now() + ticketLifetime, skill, revoked: false })
          if (tickets.size > ticketLimit) {
            const oldest = tickets.keys().next().value
            if (oldest) tickets.delete(oldest)
          }
          return { ticket, card: skill.card, tree: skill.item.tree, files: skill.files }
        })
        return preview ?? call.error("invalid", "The catalog skill could not be verified")
      },
      install: async ({ ticket, accepted }, call) => {
        const catalog = await available(call.signal)
        if (!catalog.online) return call.error("blocked", "Online installation is disabled")
        const entry = tickets.get(ticket)
        if (entry?.binding !== binding || entry.expires <= Date.now())
          return call.error("preview", "Open a fresh preview before installing")
        if (entry.revoked) return call.error("revoked", "This catalog skill version was withdrawn")
        const { card, item, files } = entry.skill
        if (!allowed(card)) return call.error("blocked", "The skill is disabled")
        if (card.tier === "community" && !accepted) return call.error("consent", "The user must accept the skill")

        const skillID = hubSkillID(card)
        // A refresh in another Location must not publish a revocation between this check and the write.
        const trusted = await withOnlineCatalog(catalog, async (_catalog, _dir, signal) => {
          await mkdir(directory, { mode: 0o700, recursive: true })
          return Flock.withLock(
            skillID,
            async () => {
              if (tickets.get(ticket) !== entry || entry.expires <= Date.now())
                return call.error("preview", "Open a fresh preview before installing")
              if (entry.revoked) return call.error("revoked", "This catalog skill version was withdrawn")
              if (!allowed(card)) return call.error("blocked", "The skill is disabled")
              signal.throwIfAborted()
              const path = join(directory, `${skillID}.json`)
              const previous = read(path, skillID)
              if (previous?.valid) {
                if (previous.item.version !== item.version || previous.item.tree !== item.tree)
                  return call.error("installed", "A different version of this skill is already installed")
              } else {
                const staged = join(directory, `.${crypto.randomUUID()}.pending`)
                try {
                  const record = StoredInstallation.make({
                    format: 1,
                    tier: card.tier,
                    size: card.size,
                    item,
                    accepted,
                    files,
                  })
                  await writeFile(staged, JSON.stringify(record), { mode: 0o600, flag: "wx" })
                  signal.throwIfAborted()
                  await rename(staged, path)
                } finally {
                  await rm(staged, { force: true })
                }
              }
              tickets.delete(ticket)
              return { card, skillID, status: "ready" } satisfies HubInstallation
            },
            { dir: directory, signal },
          )
        })
        if (trusted.status !== "ready") return call.error("invalid", "The catalog could not be verified")
        const result = trusted.value
        if ("status" in result) {
          await Promise.all([...listeners].map((reload) => reload()))
        }
        return result
      },
    }

    return {
      handlers,
      apply(editor: OwnSkillEditor) {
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
