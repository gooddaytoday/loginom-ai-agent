import type { OwnSkillsRpc, SkillCard, SkillDraft } from "@loginom-ai-agent/loginom-agent/own-skills"
import { isRepeatSkill, repeatSkillPrefix } from "@loginom-ai-agent/product"
import { decodePackageChanges } from "./package-changes-data"
import type { RpcClient, SessionMessageInfo } from "@opencode/client/promise"
import { Option, Schema } from "effect"
import { mainResult } from "./number-facts"

// «Повторять с новым файлом»: the record of one saved calculation, built from the receipts of the conversation.

const named = Schema.Struct({ name: Schema.NonEmptyString })
const step = Schema.Struct({
  state: Schema.Literal("settled"),
  status: Schema.Literal("SUCCEEDED"),
  upload: Schema.optional(named),
  export: Schema.optional(named),
  evidence: Schema.optional(Schema.Array(Schema.Struct({ kind: Schema.String, path: Schema.optional(Schema.String) }))),
})
const decodeStep = Schema.decodeUnknownOption(step)
const dataFile = /\.(?:csv|tsv|txt|xlsx?|lgd)$/i

export type RepeatFacts = {
  packagePath: string
  sourceFiles: string[]
  result?: { node: string; columns: string[] }
  exportName?: string
  /** How the answer read: the headers of its table, never its rows. */
  form?: { bold: boolean; columns: string[] }
}

const loadedSkill = Schema.Struct({ id: Schema.String })

/** The person attached a repeat record, or the agent loaded one by itself. */
function ranRepeat(message: SessionMessageInfo) {
  return loads(message, isRepeatSkill)
}

// A check or an improvement of the scenario asks for a decision again.
const asksDecision = (id: string) => id === "package-review" || id === "workflow-refactor"

function loads(message: SessionMessageInfo, wanted: (id: string) => boolean) {
  if (message.type === "user") return !!message.skills?.some((skill) => wanted(skill.id))

  return (
    message.type === "assistant" &&
    message.content.some(
      (part) =>
        part.type === "tool" &&
        part.name === "skill" &&
        Schema.is(loadedSkill)(part.state.input) &&
        wanted(part.state.input.id),
    )
  )
}

function comparedPaths(message: SessionMessageInfo) {
  if (message.type !== "assistant") return []

  return message.content.flatMap((part) => {
    if (part.type !== "tool" || part.state.status !== "completed") return []
    const review = Option.getOrUndefined(decodePackageChanges(part.state.metadata))?.loginomPackageChanges

    return review ? [review.originalPath, review.copyPath] : []
  })
}

/**
 * Whether a turn's package copy is a repeat's: the turn ran a repeat record, or it goes on with the package an earlier
 * repeat of this conversation saved and nobody has asked to check or improve it since.
 */
export function repeatsCopy(
  promptID: string,
  conversation: readonly SessionMessageInfo[],
  turn: readonly SessionMessageInfo[],
  review: { originalPath: string; copyPath: string },
) {
  const prompt = conversation.findIndex((message) => message.id === promptID)
  const paths = new Set<string>()
  let repeating = false

  for (const message of [...conversation.slice(0, prompt + 1), ...turn]) {
    if (loads(message, isRepeatSkill)) repeating = true
    else if (loads(message, asksDecision)) {
      repeating = false
      paths.clear()
    } else if (message.type === "user") repeating = false

    if (repeating) for (const path of comparedPaths(message)) paths.add(path)
  }

  const inTurn = conversation.some((message) => message.id === promptID && loads(message, isRepeatSkill)) ||
    turn.some((message) => loads(message, isRepeatSkill))

  return inTurn || paths.has(review.originalPath) || paths.has(review.copyPath)
}

/** Undefined unless the conversation has a saved package and a result made from a file. */
export function repeatFacts(messages: readonly SessionMessageInfo[]): RepeatFacts | undefined {
  // A repeat saves its own copy; recording that copy would only make a twin of the record that ran it.
  if (messages.some(ranRepeat)) return

  const steps = messages.flatMap((message) =>
    message.type !== "assistant"
      ? []
      : message.content.flatMap((part) => {
          if (part.type !== "tool" || part.state.status !== "completed" || !part.name.startsWith("loginom_dock_"))
            return []
          const decoded = Option.getOrUndefined(decodeStep(part.state.metadata?.loginom))
          return decoded ? [decoded] : []
        }),
  )
  // A shortened path cannot be opened again.
  const packagePath = steps
    .flatMap((item) => item.evidence ?? [])
    .findLast((evidence) => evidence.kind === "saved" && !evidence.path?.includes("…"))?.path
  // Every data file the person brought or the agent uploaded; a package is uploaded too, so names decide.
  const sourceFiles = [
    ...new Set(
      [
        ...messages.flatMap((message) => (message.type === "user" ? (message.files ?? []) : [])),
        ...steps.flatMap((item) => (item.upload ? [item.upload] : [])),
      ].flatMap((file) => (file.name && dataFile.test(file.name) ? [file.name] : [])),
    ),
  ]
  const table = mainResult(messages)
  const result = table && { node: table.node.label, columns: table.columns }
  const exportName = steps.findLast((item) => item.export)?.export?.name

  if (!packagePath || !sourceFiles.length || (!result && !exportName)) return

  return { packagePath, sourceFiles, result, exportName, form: answerForm(messages) }
}

const divider = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/

/** The shape of the last answer: the headers of its last Markdown table, and whether a figure stood out in bold. */
function answerForm(messages: readonly SessionMessageInfo[]) {
  const lines =
    messages
      .flatMap((message) =>
        message.type === "assistant"
          ? [message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")]
          : [],
      )
      .findLast((text) => text.trim())
      ?.split("\n") ?? []
  const at = lines.findLastIndex(
    (line, index) => line.trim().startsWith("|") && divider.test(lines[index + 1] ?? ""),
  )

  if (at === -1) return

  const columns = lines[at]!
    .split(/(?<!\\)\|/)
    .map((cell) => cell.replace(/[*_`]/g, "").trim().slice(0, 40))
    .filter(Boolean)
    .slice(0, 14)

  if (!columns.length) return

  return { bold: lines.some((line) => !line.trim().startsWith("|") && /\*\*[^*]+\*\*/.test(line)), columns }
}

const plain = (text: string, limit: number) => text.replace(/[\p{Cc}<>]/gu, " ").trim().slice(0, limit)

/** A name taken from the person's files and data, kept as one quoted value in the instructions. */
const quoted = (text: string) => JSON.stringify(text.replace(/\p{Cc}+/gu, " "))

export function repeatDraft(facts: RepeatFacts, describe: (name: string, files: string[]) => string): SkillDraft {
  const name = plain(facts.packagePath.split("/").at(-1)!.replace(/\.lgp$/i, ""), 80)
  const extension = facts.exportName?.split(".").at(-1)
  const several = facts.sourceFiles.length > 1

  return {
    name,
    description: plain(describe(name, facts.sourceFiles), 200),
    instructions: [
      "Repeat one saved calculation on a new data file. Apply when the user gives a new file for this calculation or asks to repeat it.",
      "",
      `Saved package: ${quoted(facts.packagePath)}`,
      `It was built from the ${several ? "files" : "file"}: ${facts.sourceFiles.map(quoted).join(", ")}`,
      ...(facts.result
        ? [
            `Result node: ${quoted(facts.result.node)}. Columns${facts.form ? "" : ", in this order"}: ${facts.result.columns.map(quoted).join(", ")}`,
          ]
        : []),
      "",
      ...[
        several
          ? "If no new file is attached, ask for at least one and stop there. A file that got no new version stays as it was."
          : "If no new file is attached, ask for it and stop there. Never reuse the old file.",
        "Load the `loginom-automation` skill: its tools and rules do the steps below.",
        'Open the saved package: `loginom_dock_prepare` with `intent: "open_package"`, that exact `package_path` and `copy_for_edit: true`. If the copy is refused, say why and leave the original unchanged.',
        several
          ? "Match each new file to one of the old files by its columns, deliver it and replace only that import; keep the other imports as they are. If a new file fits none of them or several, ask one short question. Do not rebuild the scenario."
          : "Deliver the new file and point the existing import of the old file at it. Do not rebuild the scenario; keep every other node and setting. If the new file lacks a column the package needs, name it.",
        "Loginom reads the columns of a new file anew, so the first import request already carries the whole `settings`: source, format and every column (source_name, name, label, type, data_kind, used) as `loginom_package_inspect` shows them. The new path alone is refused.",
        ...(extension ? [`Before running, give every export node a new file name, keeping .${extension}, so earlier files stay.`] : []),
        "If a date or period written into the package (a filter, a formula, a caption) does not fit the dates of the new file, move it in your copy to the same kind of period in that file: a month to its last month with data, an end date to its last date. Say in the first line which period you used.",
        "Run the package and read the result node. Never hand over an empty report: if no rows come out, find the reason and correct it in your copy.",
        'Then save your copy once, so nothing is left unsaved: `package.save_checkpoint` with the path `agent_copy.path` and `conflict_policy: "replace"`.',
        `${
          facts.form
            ? `Answer in the same form as before: ${facts.form.bold ? "first the main figure in bold, then " : ""}a table with these columns: ${facts.form.columns.slice(0, 14).map((column) => quoted(column.slice(0, 40))).join(", ")}. Columns that name periods or categories follow the new data.`
            : "Answer with a table with the same columns, in the same order and with the same meaning."
        }${extension ? " Name the new file." : ""}`,
      ].map((text, index) => `${index + 1}. ${text}`),
      "Never save over the saved package.",
    ].join("\n"),
    files: [],
  }
}

/** The same conversation, package and file always give the same record. */
export function repeatID(sessionID: string, facts: RepeatFacts) {
  const key = JSON.stringify([sessionID, facts.packagePath, ...facts.sourceFiles])
  const hash = (seed: number) =>
    Array.from(key)
      .reduce((value, char) => Math.imul(value ^ char.codePointAt(0)!, 16777619), seed)
      .toString(16)
      .replace("-", "f")
      .padStart(8, "0")
      .slice(-8)

  return repeatSkillPrefix.slice("my.".length) + hash(0x811c9dc5) + hash(0x01000193) + hash(0x5bd1e995)
}

export function isRepeat(skill: Pick<SkillCard, "id" | "origin">) {
  return skill.origin === "conversation" && isRepeatSkill(skill.id)
}

/** The records that are switched on, for the start screen. */
export function repeats(skills: readonly SkillCard[]) {
  return skills.filter((skill) => isRepeat(skill) && skill.status === "enabled" && !skill.blocked)
}

type OwnSkills = RpcClient<typeof OwnSkillsRpc>

/**
 * One press: the record is stored and switched on at once. A record that exists is given a later `revision`, so it
 * carries the current text rather than the one an older build wrote.
 */
export function enableRepeat(
  rpc: Pick<OwnSkills, "create">,
  input: { id: string; draft: SkillDraft; revision?: number },
  options: Parameters<OwnSkills["create"]>[1],
) {
  return rpc.create(
    {
      request: input.id,
      ...(input.revision === undefined ? {} : { revision: input.revision }),
      origin: "conversation",
      draft: input.draft,
      use: { action: "enable", accept: false },
    },
    options,
  )
}
