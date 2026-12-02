import { createHash } from "node:crypto"
import { isReservedSkillName } from "@loginom-ai-agent/product/skills"
import { Skill } from "@opencode/plugin"
import type { Context } from "@opencode/plugin/promise/plugin"
import type { RpcHandlers } from "@opencode/plugin/promise/rpc"
import type { SkillEditor } from "@opencode/plugin/promise/skill"
import { Schema } from "effect"
import { parseDocument } from "yaml"
import { packSkill, skillMarkdown, unpackSkill } from "./own-skills-archive"
import { skillExportFindings } from "./own-skills-export"
import {
  InspectSkill,
  isSkillReference,
  OwnSkillsRpc,
  skillFileLimit,
  skillImportLimit,
  skillMarkdownLimit,
  SkillDraft,
  SkillSaveIntent,
  StoredSkills,
  type SkillCard,
  type SkillSnapshot,
} from "./own-skills-contract"

type StoredSkill = (typeof StoredSkills.Type)[number]
type Access = (id: string) => boolean
type Use = { action: "try" | "enable" | "disable"; accept: boolean }
export type OwnSkillEditor = SkillEditor & {
  add(skill: Skill.Info, files?: Readonly<Record<string, string>>): void
}
const key = "own-skills"
const decode = Schema.decodeUnknownSync(StoredSkills)
const sameSave = Schema.toEquivalence(SkillSaveIntent)
const frontmatter = Schema.decodeUnknownSync(Schema.Struct({ name: Schema.String, description: Schema.String }))
const utf8 = new TextEncoder()

function clean(draft: SkillDraft): SkillDraft {
  const name = draft.name.trim()
  const description = draft.description.trim()
  const instructions = draft.instructions.trim()
  const paths = new Set(draft.files.map((file) => file.path.toLowerCase()))
  if (
    !name ||
    !description ||
    !instructions ||
    isReservedSkillName(name) ||
    /[\p{Cc}\p{Cs}<>]/u.test(name) ||
    /[\p{Cc}\p{Cs}<>]/u.test(description) ||
    /[\p{Cs}\u0000\ufffd]/u.test(instructions) ||
    paths.size !== draft.files.length
  )
    throw new Error("Invalid skill")

  const cleaned = { name, description, instructions, files: draft.files }
  const markdownBytes = utf8.encode(skillMarkdown(cleaned)).length
  if (markdownBytes >= skillMarkdownLimit) throw new Error("SKILL.md exceeds the size limit")

  const referenceBytes = draft.files.reduce((sum, file) => {
    const bytes = utf8.encode(file.text).length
    if (!isSkillReference(file.path) || bytes > skillFileLimit || /[\p{Cs}\u0000\ufffd]/u.test(file.text))
      throw new Error("Invalid skill reference")
    return sum + bytes
  }, 0)
  if (markdownBytes + referenceBytes > skillImportLimit) throw new Error("Skill exceeds the size limit")
  return cleaned
}

function inspect(input: typeof InspectSkill.Type) {
  const header = /^\ufeff?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(input.markdown)
  if (!header || utf8.encode(input.markdown).length >= skillMarkdownLimit) throw new Error("Invalid SKILL.md")
  const document = parseDocument(header[1])
  if (document.errors.length) throw new Error("Invalid skill frontmatter")
  const fields = frontmatter(document.toJS({ maxAliasCount: 0 }))
  return clean(
    SkillDraft.make({
      name: fields.name.trim(),
      description: fields.description.trim().replace(/\s*[\r\n]+\s*/gu, " "),
      instructions: input.markdown.slice(header[0].length),
      files: input.files,
    }),
  )
}

function card(skill: StoredSkill, allowed: Access): SkillCard {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    origin: skill.origin,
    status: skill.status,
    accepted: skill.accepted,
    blocked: !allowed(skill.id),
  }
}

function contentVersion(skill: StoredSkill) {
  const references = skill.files.map((file): [string, string] => [file.path, file.text])
  references.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return createHash("sha256")
    .update(JSON.stringify([skill.origin, skillMarkdown(skill), references]))
    .digest("hex")
}

function snapshot(skill: StoredSkill, allowed: Access): SkillSnapshot {
  return {
    ...card(skill, allowed),
    version: contentVersion(skill),
    draft: { name: skill.name, description: skill.description, instructions: skill.instructions, files: skill.files },
  }
}

function useError(skill: StoredSkill, use: Use, allowed: Access) {
  if (use.action === "disable") return
  if (!allowed(skill.id)) return { code: "blocked", message: "The skill source is disabled" } as const
  if (skill.origin === "file" && !skill.accepted && !use.accept)
    return { code: "consent", message: "The user must accept the imported skill" } as const
}

function applyUse(skill: StoredSkill, use: Use): StoredSkill {
  return {
    ...skill,
    status: use.action === "try" ? skill.status : use.action === "enable" ? "enabled" : "disabled",
    accepted: skill.accepted || (skill.origin === "file" && use.action !== "disable" && use.accept),
  }
}

/** One copy of the user's profile per server, shared by every active Location. */
export function ownSkillsProfile() {
  const listeners = new Set<() => Promise<void>>()
  let skills: readonly StoredSkill[] = []
  let loaded: Promise<void> | undefined
  let writes = Promise.resolve()

  return async function bind(ctx: Context, allowed: Access, exportAvailable: boolean) {
    loaded ??= ctx.storage
      .get(key)
      .then((value) => {
        skills = value === undefined ? [] : decode(value)
      })
      .catch((error: unknown) => {
        loaded = undefined
        throw error
      })
    await loaded

    function write<A>(update: () => Promise<A>) {
      const result = writes.then(update)
      writes = result.then(
        () => undefined,
        () => undefined,
      )
      return result
    }

    async function save(next: readonly StoredSkill[]) {
      await ctx.storage.set(key, next)
      skills = next
      await Promise.all([...listeners].map((reload) => reload()))
    }

    const handlers: RpcHandlers<typeof OwnSkillsRpc> = {
      list: async () => ({
        skills: skills.map((skill) => card(skill, allowed)),
        importAvailable: allowed("file.*"),
        scratchAvailable: allowed("my.*"),
        exportAvailable,
      }),
      inspect: async (input, call) => {
        if (!allowed("file.*")) return call.error("blocked", "Imported skills are disabled")
        try {
          return inspect(input)
        } catch {
          return call.error("invalid", "Invalid SKILL.md or skill references")
        }
      },
      inspectArchive: async (input, call) => {
        if (!allowed("file.*")) return call.error("blocked", "Imported skills are disabled")
        try {
          return inspect(await unpackSkill(input.content))
        } catch {
          return call.error("invalid", "Invalid skill archive")
        }
      },
      create: (input, call) =>
        write(async () => {
          const previous = skills.find(
            (skill) => skill.id === `my.${input.request}` || skill.id === `file.${input.request}`,
          )
          const id = `${input.origin === "file" ? "file" : "my"}.${input.request}`
          const revision = input.revision ?? 0
          const savedRevision = previous?.lastSave?.revision ?? 0
          if (previous && (!previous.lastSave || previous.origin !== input.origin || revision < savedRevision))
            return call.error("stale", "A different or newer save already exists for this skill")
          if ((input.origin === "file" || input.use) && !allowed(id))
            return call.error("blocked", "The skill source is disabled")
          if (input.origin === "file" && input.use && !input.use.accept)
            return call.error("consent", "The user must accept the imported skill")
          if (input.origin === "scratch" && input.draft.files.length)
            return call.error("invalid", "Only imported skills have references")
          let draft: SkillDraft
          try {
            draft = clean(input.draft)
          } catch {
            return call.error("invalid", "Invalid skill instructions")
          }
          if (previous && revision === savedRevision) {
            const savedUse = previous.lastSave?.use
            const saved = { origin: previous.origin, draft: previous, ...(savedUse ? { use: savedUse } : {}) }
            if (!sameSave(saved, { ...input, draft }))
              return call.error("stale", "This save revision already has a different request")
            return card(previous, allowed)
          }
          const skill: StoredSkill = {
            ...draft,
            id,
            origin: input.origin,
            status: input.use?.action === "enable" ? "enabled" : "draft",
            accepted: input.origin === "file" && input.use?.accept === true,
            lastSave: { revision, ...(input.use ? { use: input.use } : {}) },
          }
          await save(previous ? skills.map((item) => (item.id === id ? skill : item)) : [skill, ...skills])
          return card(skill, allowed)
        }),
      use: (input, call) =>
        write(async () => {
          const skill = skills.find((item) => item.id === input.id)
          if (!skill) return call.error("missing", "Skill not found")
          const error = useError(skill, input, allowed)
          if (error) return call.error(error.code, error.message)
          const next = applyUse(skill, input)
          if (next.status !== skill.status || next.accepted !== skill.accepted)
            await save(skills.map((item) => (item.id === next.id ? next : item)))
          return card(next, allowed)
        }),
      read: async ({ id }, call) => {
        const skill = skills.find((item) => item.id === id)
        if (!skill) return call.error("missing", "Skill not found")
        return snapshot(skill, allowed)
      },
      update: (input, call) =>
        write(async () => {
          const previous = skills.find((item) => item.id === input.id)
          if (!previous) return call.error("missing", "Skill not found")
          if (contentVersion(previous) !== input.version)
            return call.error("stale", "The skill changed since it was opened")
          const files = input.files ?? previous.files
          if (files.some((file) => !previous.files.some((saved) => saved.path === file.path)))
            return call.error("invalid", "An edit can change or remove existing references")
          let draft: SkillDraft
          try {
            draft = clean({ ...input, files })
          } catch {
            return call.error("invalid", "Invalid skill instructions")
          }
          const skill: StoredSkill = {
            ...draft,
            id: previous.id,
            origin: previous.origin,
            status: previous.status,
            accepted: previous.accepted,
          }
          const error = input.use && useError(skill, input.use, allowed)
          if (error) return call.error(error.code, error.message)
          const next = input.use ? applyUse(skill, input.use) : skill
          await save(skills.map((item) => (item.id === next.id ? next : item)))
          return card(next, allowed)
        }),
      remove: ({ id }, _call) =>
        write(async () => {
          const next = skills.filter((skill) => skill.id !== id)
          if (next.length !== skills.length) await save(next)
          return {}
        }),
      export: async ({ id }, call) => {
        if (!exportAvailable) return call.error("blocked", "Export is disabled in this network mode")
        const skill = skills.find((item) => item.id === id)
        if (!skill) return call.error("missing", "Skill not found")
        try {
          const draft = clean(skill)
          const locations = skillExportFindings(draft)
          if (locations.length)
            return call.error("sensitive", "Remove credentials and local paths before exporting", { locations })
          return { name: draft.name, content: await packSkill(draft), version: contentVersion(skill) }
        } catch {
          return call.error("invalid", "Invalid skill instructions or files")
        }
      },
    }

    return {
      handlers,
      apply(editor: OwnSkillEditor) {
        for (const skill of skills) {
          if (!allowed(skill.id) || (skill.origin === "file" && !skill.accepted)) {
            editor.remove(skill.id)
            continue
          }
          editor.add(
            Skill.Info.make({
              id: Skill.ID.make(skill.id),
              name: Skill.Name.make(skill.name),
              description: skill.description,
              autoinvoke: skill.status === "enabled",
              path: Skill.Info.fields.path.make(`skill://${skill.id}/SKILL.md`),
              content: skill.instructions,
            }),
            Object.fromEntries(skill.files.map((file) => [file.path, file.text])),
          )
        }
      },
      canInvoke: (id: string, explicitlyAttached = false) => {
        const skill = skills.find((item) => item.id === id)
        return !skill || (allowed(id) && (skill.status === "enabled" || explicitlyAttached))
      },
      watch(reload: () => Promise<void>) {
        listeners.add(reload)
        return () => listeners.delete(reload)
      },
    }
  }
}
