import {
  isSkillReference,
  skillFileCount,
  skillFileLimit,
  skillImportLimit,
  type SkillDraft,
} from "@loginom-ai-agent/loginom-agent/own-skills"
import type { Kind, Tab, Tier } from "./catalog"
import { removeSkillDetail, type SkillDetail } from "./conversation-skill-details"

export type CatalogFilters = { tab: Tab; tier?: Tier; kind?: Kind; query: string }

export function catalogFilters(tab: Tab): CatalogFilters {
  return { tab, query: "" }
}

type Source = "scratch" | "file"

type Fields = Pick<SkillDraft, "name" | "description" | "instructions">

type Selection = { draft: SkillDraft; skipped: readonly string[]; accepted: boolean }

export type SkillForm =
  | { source: "scratch" | "conversation"; draft: SkillDraft; saving: boolean; saved?: true; issue?: "save" }
  | { source: "file"; phase: "choose" | "reading"; issue?: "file" }
  | ({ source: "file"; phase: "edit"; saving: boolean; saved?: true; issue?: "save" } & Selection)

export type FormEvent =
  | { type: "source"; source: Source }
  | { type: "conversation"; draft: Fields }
  | { type: "remove-detail"; detail: SkillDetail }
  | { type: "read" }
  | { type: "read-failed" }
  | ({ type: "read-done" } & Omit<Selection, "accepted">)
  | { type: "accept"; value: boolean }
  | { type: "edit"; field: keyof Fields; value: string }
  | { type: "save" }
  | { type: "save-failed" }
  | { type: "saved" }

export function skillForm(source: Source = "scratch"): SkillForm {
  return source === "scratch"
    ? { source, draft: { name: "", description: "", instructions: "", files: [] }, saving: false }
    : { source, phase: "choose" }
}

export function conversationSkillForm(draft: Fields): SkillForm {
  return { source: "conversation", draft: { ...draft, files: [] }, saving: false }
}

export function canSave(form: SkillForm) {
  return (
    "draft" in form &&
    !form.saving &&
    !form.saved &&
    [form.draft.name, form.draft.description, form.draft.instructions].every((field) => field.trim().length > 0)
  )
}

export function transitionSkill(form: SkillForm, event: FormEvent): SkillForm {
  if ("saving" in form && form.saving) {
    if (event.type === "saved") return { ...form, saving: false, saved: true }

    if (event.type === "save-failed") return { ...form, saving: false, issue: "save" }

    return form
  }

  if (event.type === "source") return event.source === form.source ? form : skillForm(event.source)

  if (event.type === "conversation") return conversationSkillForm(event.draft)

  if (event.type === "read" && form.source === "file") return { source: "file", phase: "reading" }

  if (form.source === "file" && form.phase === "reading") {
    if (event.type === "read-done")
      return {
        draft: event.draft,
        skipped: event.skipped,
        accepted: false,
        source: "file",
        phase: "edit",
        saving: false,
      }

    if (event.type === "read-failed") return { source: "file", phase: "choose", issue: "file" }
  }

  if (!("draft" in form)) return form

  if (event.type === "remove-detail" && form.source === "conversation")
    return { ...form, draft: { ...removeSkillDetail(form.draft, event.detail), files: [] }, issue: undefined }

  if (event.type === "accept" && form.source === "file") return { ...form, accepted: event.value }

  if (event.type === "edit") return { ...form, draft: { ...form.draft, [event.field]: event.value }, issue: undefined }

  if (event.type === "save" && canSave(form)) return { ...form, saving: true, issue: undefined }

  return form
}

export async function readSkillSelection(input: readonly File[], directory: boolean) {
  const relative = (file: File) =>
    directory ? file.webkitRelativePath.slice(file.webkitRelativePath.indexOf("/") + 1) : file.name

  const main = input.find((file) => relative(file) === "SKILL.md")

  if (!main || (!directory && input.length !== 1)) throw new Error("Missing SKILL.md")

  const entries = input.filter((file) => file !== main)
  const references = entries.filter((file) => isSkillReference(relative(file)))
  const accepted = [main, ...references]

  if (
    references.length > skillFileCount ||
    accepted.some((file) => file.size > skillFileLimit) ||
    accepted.reduce((size, file) => size + file.size, 0) > skillImportLimit
  )
    throw new Error("Skill files exceed the size limit")

  return {
    markdown: await main.text(),
    files: await Promise.all(references.map(async (file) => ({ path: relative(file), text: await file.text() }))),
    skipped: entries.flatMap((file) => {
      const name = relative(file)

      return isSkillReference(name) ? [] : [name]
    }),
  }
}

export type SkillAction = "try" | "enable" | "disable"

export type CatalogOperation = { type: "idle" } | { type: "pending" | "failed"; id: string }
