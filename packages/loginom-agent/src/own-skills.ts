import { isReservedSkillName } from "@loginom-ai-agent/product/skills"
import { Skill } from "@opencode/plugin"
import type { Context } from "@opencode/plugin/promise/plugin"
import type { RpcHandlers } from "@opencode/plugin/promise/rpc"
import type { SkillEditor } from "@opencode/plugin/promise/skill"
import { Schema } from "effect"
import { parseDocument } from "yaml"
import {
  InspectSkill,
  isSkillReference,
  OwnSkillsRpc,
  skillFileLimit,
  skillImportLimit,
  SkillDraft,
  SkillSaveIntent,
  StoredSkills,
  type SkillCard,
} from "./own-skills-contract"

type StoredSkill = (typeof StoredSkills.Type)[number]
type Access = (id: string) => boolean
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
    /[\p{Cc}<>]/u.test(name) ||
    /[\p{Cc}<>]/u.test(description) ||
    /\u0000|\ufffd/u.test(instructions) ||
    paths.size !== draft.files.length
  )
    throw new Error("Invalid skill")

  const instructionBytes = utf8.encode(instructions).length
  if (instructionBytes > skillFileLimit) throw new Error("Skill instructions exceed the size limit")

  const referenceBytes = draft.files.reduce((sum, file) => {
    const bytes = utf8.encode(file.text).length
    if (!isSkillReference(file.path) || bytes > skillFileLimit || /\u0000|\ufffd/u.test(file.text))
      throw new Error("Invalid skill reference")
    return sum + bytes
  }, 0)
  if (instructionBytes + referenceBytes > skillImportLimit) throw new Error("Skill exceeds the size limit")
  return { name, description, instructions, files: draft.files }
}

function inspect(input: typeof InspectSkill.Type) {
  const header = /^\ufeff?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(input.markdown)
  if (!header || utf8.encode(input.markdown).length > skillFileLimit) throw new Error("Invalid SKILL.md")
  const document = parseDocument(header[1])
  if (document.errors.length) throw new Error("Invalid skill frontmatter")
  const fields = frontmatter(document.toJS({ maxAliasCount: 0 }))
  return clean(
    SkillDraft.make({
      name: fields.name.trim(),
      description: fields.description.trim().replace(/\s+/gu, " "),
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

/** One copy of the user's profile per server, shared by every active Location. */
export function ownSkillsProfile() {
  const listeners = new Set<() => Promise<void>>()
  let skills: readonly StoredSkill[] = []
  let loaded: Promise<void> | undefined
  let writes = Promise.resolve()

  return async function bind(ctx: Context, allowed: Access) {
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
      }),
      inspect: async (input, call) => {
        if (!allowed("file.*")) return call.error("blocked", "Imported skills are disabled")
        try {
          return inspect(input)
        } catch {
          return call.error("invalid", "Invalid SKILL.md or skill references")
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
          if (previous && (previous.origin !== input.origin || revision < savedRevision))
            return call.error("stale", "A different or newer save already exists for this skill")
          if ((input.origin === "file" || input.use) && !allowed(id))
            return call.error("blocked", "The skill source is disabled")
          if (input.origin === "file" && input.use && !input.use.accept)
            return call.error("consent", "The user must accept the imported skill")
          if (input.origin === "scratch" && input.draft.files.length)
            return call.error("invalid", "Only imported skills have references")
          const draft = (() => {
            try {
              return clean(input.draft)
            } catch {
              return undefined
            }
          })()
          if (!draft) return call.error("invalid", "Invalid skill instructions")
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
          if (input.action !== "disable" && !allowed(skill.id))
            return call.error("blocked", "The skill source is disabled")
          if (input.action !== "disable" && skill.origin === "file" && !skill.accepted && !input.accept)
            return call.error("consent", "The user must accept the imported skill")
          const next: StoredSkill = {
            ...skill,
            status: input.action === "try" ? skill.status : input.action === "enable" ? "enabled" : "disabled",
            accepted: skill.accepted || (skill.origin === "file" && input.action !== "disable" && input.accept),
          }
          if (next.status !== skill.status || next.accepted !== skill.accepted)
            await save(skills.map((item) => (item.id === next.id ? next : item)))
          return card(next, allowed)
        }),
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
