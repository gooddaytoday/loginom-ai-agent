import type { OwnSkillsRpc, SkillCard, SkillDraft } from "@loginom-ai-agent/loginom-agent/own-skills"
import { isRepeatSkill, repeatSkillPrefix } from "@loginom-ai-agent/product"
import type { RpcClient, SessionMessageInfo } from "@opencode/client/promise"
import { Option, Schema } from "effect"

// «Повторять с новым файлом»: the record of one saved calculation, built from the receipts of the conversation.

const named = Schema.Struct({ name: Schema.NonEmptyString })
const step = Schema.Struct({
  state: Schema.Literal("settled"),
  status: Schema.Literal("SUCCEEDED"),
  upload: Schema.optional(named),
  export: Schema.optional(named),
  node: Schema.optional(Schema.Struct({ label: Schema.String, type: Schema.String })),
  evidence: Schema.optional(Schema.Array(Schema.Struct({ kind: Schema.String, path: Schema.optional(Schema.String) }))),
  ports: Schema.optional(
    Schema.Array(
      Schema.Struct({
        preview: Schema.optional(
          Schema.Struct({
            schema: Schema.Array(Schema.Struct({ name: Schema.String, label: Schema.optional(Schema.String) })),
          }),
        ),
      }),
    ),
  ),
})
const decodeStep = Schema.decodeUnknownOption(step)
const dataFile = /\.(?:csv|tsv|txt|xlsx?|lgd)$/i

export type RepeatFacts = {
  packagePath: string
  sourceFiles: string[]
  result?: { node: string; columns: string[] }
  exportName?: string
}

/** Undefined unless the conversation has a saved package and a result made from a file. */
export function repeatFacts(messages: readonly SessionMessageInfo[]): RepeatFacts | undefined {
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
  const result = steps
    .flatMap((item) => {
      const columns = item.ports?.[0]?.preview?.schema.map((column) => column.label || column.name)
      return item.node && !item.node.type.startsWith("imports.") && columns?.length
        ? [{ node: item.node.label, columns }]
        : []
    })
    .at(-1)
  const exportName = steps.findLast((item) => item.export)?.export?.name

  if (!packagePath || !sourceFiles.length || (!result && !exportName)) return

  return { packagePath, sourceFiles, result, exportName }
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
        ? [`Result node: ${quoted(facts.result.node)}. Columns, in this order: ${facts.result.columns.map(quoted).join(", ")}`]
        : []),
      "",
      several
        ? "1. If no new file is attached, ask for at least one and stop there. A file that got no new version stays as it was."
        : "1. If no new file is attached, ask for it and stop there. Never reuse the old file.",
      "2. Load the `loginom-automation` skill: its tools and rules do the steps below.",
      '3. Open the saved package: `loginom_dock_prepare` with `intent: "open_package"`, that exact `package_path` and `copy_for_edit: true`. If the copy is refused, say why and leave the original unchanged.',
      several
        ? "4. Match each new file to one of the old files by its columns, deliver it and replace only that import; keep the other imports as they are. If a new file fits none of them or several, ask one short question. Do not rebuild the scenario."
        : "4. Deliver the new file and point the existing import of the old file at it. Do not rebuild the scenario; keep every other node and setting. If the new file lacks a column the package needs, name it.",
      ...(extension ? [`5. Before running, give every export node a new file name, keeping .${extension}, so earlier files stay.`] : []),
      `${extension ? 6 : 5}. Run the package and read the result node.`,
      `${extension ? 7 : 6}. Answer with a table with the same columns, in the same order and with the same meaning${extension ? ", and name the new file" : ""}.`,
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

/** One press: the record is stored and switched on at once. `stored` names one that already exists. */
export function enableRepeat(
  rpc: Pick<OwnSkills, "create" | "use">,
  input: { id: string; draft: SkillDraft; stored?: string },
  options: Parameters<OwnSkills["use"]>[1],
) {
  if (input.stored) return rpc.use({ id: input.stored, action: "enable", accept: false }, options)

  return rpc.create(
    { request: input.id, origin: "conversation", draft: input.draft, use: { action: "enable", accept: false } },
    options,
  )
}
