import { lstatSync, readFileSync, readdirSync } from "node:fs"
import { mkdir, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { UploadRpc } from "@loginom-ai-agent/loginom-host/package-upload"
import { Card, itemPath, itemRole, loginomCompatibility, readItem, treeLimit } from "@loginom-ai-agent/loginom-hub-schema"
import { matchesSkillTree, SkillTree } from "@loginom-ai-agent/loginom-hub-schema/skill-tree"
import { Skill } from "@opencode/plugin"
import type { RpcHandlers } from "@opencode/plugin/promise/rpc"
import { Flock } from "@opencode/util/flock"
import { Schema } from "effect"
import { ServiceHost } from "./host"
import { readOnlineCatalog, readOnlineScenario, readOnlineSkill, withOnlineCatalog, type OnlineScenario, type OnlineSkill } from "./hub-catalog"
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
type Prepared =
  | { kind: "skill"; skill: OnlineSkill }
  | { kind: "scenario"; scenario: OnlineScenario; generation: number; supported: boolean }
type PreviewEntry = { binding: symbol; expires: number; path: string; prepared: Prepared; revoked: boolean }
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
  const tickets = new Map<string, PreviewEntry>()
  const listeners = new Set<() => Promise<void>>()

  return function bind(
    source: Source,
    online: () => Promise<boolean>,
    allowed: Allowed,
    upload: RpcHandlers<typeof UploadRpc>["upload"],
  ) {
    const binding = Symbol()
    const directory = join(source.profile, "installed")
    const available = async (signal: AbortSignal) => ({
      ...source,
      signal,
      online: await online(),
      onRevocations(withdrawn: ReadonlySet<string>) {
        for (const entry of tickets.values()) {
          if (withdrawn.has(entry.path)) entry.revoked = true
        }
      },
    })

    function remember(card: HubCard, prepared: Prepared) {
      const ticket = crypto.randomUUID()
      tickets.set(ticket, { binding, expires: Date.now() + ticketLifetime, path: itemPath(card.tier, card), prepared, revoked: false })
      if (tickets.size > ticketLimit) {
        const oldest = tickets.keys().next().value
        if (oldest) tickets.delete(oldest)
      }
      return ticket
    }

    function previewIssue(ticket: string, entry: PreviewEntry | undefined): "preview" | "revoked" | undefined {
      if (entry?.binding !== binding || tickets.get(ticket) !== entry || entry.expires <= Date.now()) return "preview"
      if (entry.revoked) return "revoked"
    }

    async function withPreview<A>(
      ticket: string,
      entry: PreviewEntry,
      catalog: Awaited<ReturnType<typeof available>>,
      use: (signal: AbortSignal) => Promise<A>,
    ): Promise<{ issue: keyof typeof invalidPreview } | { result: A }> {
      // Serialize the revocation refresh and use of the reviewed bytes across Locations.
      const trusted = await withOnlineCatalog(catalog, async (_catalog, _dir, signal) => {
        const issue = previewIssue(ticket, entry)
        if (issue) return { issue }
        signal.throwIfAborted()
        return { result: await use(signal) }
      })
      return trusted.status === "ready" ? trusted.value : { issue: "invalid" as const }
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

    const handlers: RpcHandlers<typeof HubCatalogRpc> = {
      list: async (_, { signal }) => readOnlineCatalog(await available(signal)),
      installed: async () => {
        const { skills, damaged } = installed()
        return { skills, damaged }
      },
      preview: async (selection, call) => {
        const preview = await readOnlineSkill(await available(call.signal), selection, allowed, (skill) => {
          return {
            ticket: remember(skill.card, { kind: "skill", skill }),
            card: skill.card,
            tree: skill.item.tree,
            files: skill.files,
          }
        })
        return preview ?? call.error("invalid", "The catalog skill could not be verified")
      },
      install: async ({ ticket, accepted }, call) => {
        const catalog = await available(call.signal)
        if (!catalog.online) return call.error("blocked", "Online installation is disabled")
        const entry = tickets.get(ticket)
        if (entry?.prepared.kind !== "skill") return call.error("preview", invalidPreview.preview)
        const issue = previewIssue(ticket, entry)
        if (issue) return call.error(issue, invalidPreview[issue])
        const { card, item, files } = entry.prepared.skill
        if (!allowed(card)) return call.error("blocked", "The skill is disabled")
        if (card.tier === "community" && !accepted) return call.error("consent", "The user must accept the skill")

        const skillID = hubSkillID(card)
        const trusted = await withPreview(ticket, entry, catalog, async (signal) => {
          await mkdir(directory, { mode: 0o700, recursive: true })
          return Flock.withLock(
            skillID,
            async () => {
              const issue = previewIssue(ticket, entry)
              if (issue) return call.error(issue, invalidPreview[issue])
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
        if ("issue" in trusted) return call.error(trusted.issue, invalidPreview[trusted.issue])
        const result = trusted.result
        if ("status" in result) {
          await Promise.all([...listeners].map((reload) => reload()))
        }
        return result
      },
      previewScenario: async ({ generation, ...selection }, call) => {
        const catalog = await available(call.signal)
        const version = catalog.online ? await ServiceHost.packageLoginomVersion(generation).catch(() => undefined) : undefined
        const preview = await readOnlineScenario(catalog, selection, (scenario) => {
          const compatibility = loginomCompatibility(version, scenario.card.requires.loginom)
          return {
            ticket: remember(scenario.card, { kind: "scenario", scenario, generation, supported: compatibility?.supported !== false }),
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
        if (entry?.prepared.kind !== "scenario") return call.error("preview", invalidPreview.preview)
        const issue = previewIssue(ticket, entry)
        if (issue) return call.error(issue, invalidPreview[issue])
        if (!entry.prepared.supported) return call.error("incompatible", "The connected Loginom version is incompatible")
        const { generation, scenario: { name, bytes } } = entry.prepared
        const trusted = await withPreview(ticket, entry, catalog, () => {
          // A lost or ambiguous upload reply must never allow the same ticket to write again.
          tickets.delete(ticket)
          return upload({ generation, name, content: bytes.toBase64() }, call)
        })
        call.signal.throwIfAborted()
        if ("issue" in trusted) return call.error(trusted.issue, invalidPreview[trusted.issue])
        return trusted.result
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
