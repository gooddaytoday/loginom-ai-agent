// What a Loginom call does, in the words of a person who uses Loginom. The chat's rows and live line and the panel in
// the Loginom window read it from here, so both name the same call the same way. Browser code imports this file too.
import { getFilename } from "@opencode/util/path"
import { Effect, Option, Schema } from "effect"
import type { activity } from "./ru"
import { LoginomEvidence, LoginomMetadata } from "./loginom-metadata"
import { documentsFolder, documentTextFolder } from "./project-documents-contract"

export type ActivityCopy = {
  t: (key: keyof typeof activity, params?: Record<string, string | number>) => string
}

export type ActivityCall = {
  tool: string
  input: Readonly<Record<string, unknown>>
  metadata: Readonly<Record<string, unknown>>
  running: boolean
}

const text = Schema.optionalKey(Schema.String)

// Only the fields that name what a call works on. Anything else in a tool's input is for the model.
const Input = Schema.Struct({
  action_key: text,
  path: text,
  source_path: text,
  file_name: text,
  label: text,
  target: Schema.optionalKey(Schema.Struct({ type: text, label: text })),
  parameters: Schema.optionalKey(
    Schema.Struct({
      settings: Schema.optionalKey(
        Schema.Struct({ source: Schema.optionalKey(Schema.Struct({ source_path: text })) }),
      ),
    }),
  ),
})

const decodeInput = Schema.decodeUnknownOption(Input)

type Named = "load" | "file" | "upload"

type Kind =
  | Named
  | "open" | "join" | "union" | "group" | "calculate" | "filter" | "sort" | "configure" | "add" | "link" | "save" | "block" | "unblock"
  | "find" | "result" | "wait" | "remove" | "stop" | "look" | "check" | "deliver" | "other"

const nodeTypes: Readonly<Record<string, Kind>> = {
  "transform.join_data": "join",
  "transform.union_data": "union",
  "transform.col_union_data": "union",
  "transform.group_data": "group",
  "transform.calculator": "calculate",
  "transform.filter_data": "filter",
  "transform.sorting": "sort",
}

const tools: Readonly<Record<string, Kind>> = {
  "dock_prepare": "open",
  "dock_node_read": "result",
  "dock_node_wait": "wait",
  "dock_node_status": "wait",
  "dock_node_delete": "remove",
  "dock_node_group": "block",
  "dock_node_ungroup": "unblock",
  "dock_node_stop": "stop",
  "dock_node_cancel": "stop",
  "dock_workspace_observe": "look",
  "dock_action_describe": "look",
  "dock_operation_inspect": "check",
  "dock_operation_recover": "check",
  "dock_browser_recovery": "check",
  "dock_diagnostics": "check",
  "dock_artifact_upload": "upload",
  // Delivery sends the person's file to Loginom, whatever its name suggests.
  "dock_artifact_deliver": "upload",
  "dock_artifact_delivery_resume": "upload",
  "dock_artifact_delivery_status": "wait",
  "dock_artifact_delivery_cancel": "stop",
  "package_find": "find",
  "file_admit": "file",
  "file_profile": "file",
  "file_scan": "file",
  "file_sample": "file",
}

const minor: readonly Kind[] = ["open", "look", "wait", "check", "result", "other"]

const documentPath = new RegExp(
  `[\\\\/]${documentsFolder}[\\\\/](?:${documentTextFolder}[\\\\/]([^\\\\/]+)\\.md|([^\\\\/]+\\.[^\\\\/]+))$`,
)

/** The name of the project's document at `path`: the document itself or the text the agent reads instead of it. */
export function documentName(path: unknown) {
  const match = typeof path === "string" ? documentPath.exec(path) : null

  return match?.[1] ?? match?.[2]
}

// Files uploaded to the Loginom server are stored as `<sha256>-<number>-<name>`; a person knows only the name.
const uploadPrefix = /(?<![0-9a-f])[0-9a-f]{64}-\d+-/gi

export function uploadName(text: string) {
  return text.replace(uploadPrefix, "")
}

// A receipt shortens a long caption, which can leave nothing of the name but a piece of the hash.
const brokenHash = /(?<![0-9a-f])(?:[0-9a-f]{8,}(?:-\d*)?-?(?:…|\.{3})|[0-9a-f]{32,})/i

/** A node caption or file name as a person knows it, or nothing when only an upload hash is left of it. */
export function readableName(text: string | undefined) {
  if (!text) return

  const name = uploadName(text).trim()

  if (name && !brokenHash.test(name)) return name
}

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

// Keep independently valid fields readable in older or partially recorded history.
const displayField = <S extends Schema.Constraint>(schema: S) =>
  Schema.catchDecoding<S>(() => Effect.succeed(Option.none()))(schema)

const { v, operationId, state, status, kind, node, attempt, error, ports, files, upload, step } = LoginomMetadata.fields

const Receipt = Schema.Struct({
  v,
  operationId,
  state,
  status: displayField(status),
  kind: displayField(kind),
  node: displayField(node),
  attempt: displayField(attempt),
  error: displayField(error),
  ports: displayField(ports),
  upload: displayField(upload),
  step: displayField(step),
  files: displayField(files),
  manualEdits: displayField(Schema.optional(Schema.Struct({ omitted: count }))),
  evidence: displayField(Schema.optional(Schema.Array(Schema.Unknown))),
})

export const decodeFacts = Schema.decodeUnknownOption(Receipt)

export type Facts = Option.Option.Value<ReturnType<typeof decodeFacts>>

const positive = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

const Progress = Schema.Struct({
  version: Schema.Literal(1),
  phase: Schema.Literals(["waiting", "configuring", "executing", "reading"]),
  startedAt: count,
  lastReplyAt: Schema.NullOr(count),
  stalledSince: Schema.NullOr(count),
  substep: Schema.NullOr(
    Schema.Struct({
      kind: Schema.Literal("fields"),
      index: positive,
      total: positive,
    }),
  ),
})

/** How far a running call has got, from its live progress. */
export const decodeProgress = Schema.decodeUnknownOption(Progress)

export const decodeEvidence = Schema.decodeUnknownOption(LoginomEvidence)

export function savedPackagePath(facts?: Facts) {
  for (const item of facts?.evidence ?? []) {
    const fact = Option.getOrUndefined(decodeEvidence(item))

    if (fact?.kind === "saved") return fact.path
  }
}

export function completedUpload(facts?: Facts) {
  // This field is projected only from a confirmed transfer, independently of the companion operation.
  return facts?.upload
}

export function uploadPhrase(copy: ActivityCopy, upload: NonNullable<Facts["upload"]>) {
  return copy.t("step.upload", { name: uploadName(upload.name), directory: upload.folder })
}

export function operation(facts?: Facts) {
  if (facts?.kind !== "read" && facts?.node?.type.startsWith("imports.") && facts.ports?.length) return "import"

  return facts?.kind
}

export function lowercaseInitial(phrase: string) {
  return phrase.replace(/^\p{Lu}/u, (first) => first.toLowerCase())
}

function nodeKind(type: string) {
  if (type.startsWith("imports.")) return "import"

  if (type.startsWith("exports.")) return "export"

  return Object.hasOwn(nodeKinds, type) ? nodeKinds[type]! : "node"
}

const nodeKinds: Readonly<Record<string, "join" | "union" | "group" | "calculator" | "filter" | "sort">> = {
  "transform.join_data": "join",
  "transform.union_data": "union",
  "transform.col_union_data": "union",
  "transform.group_data": "group",
  "transform.calculator": "calculator",
  "transform.filter_data": "filter",
  "transform.sorting": "sort",
}

/** The title of a confirmed action, when its receipt supplies enough detail. */
export function actionTitle(copy: ActivityCopy, facts: Facts) {
  const name = readableName(facts.node?.label)
  const kind = operation(facts)

  switch (kind) {
    case "upload": {
      const upload = completedUpload(facts)

      if (upload) return uploadPhrase(copy, upload)
      break
    }

    case "import":
      return copy.t("step.import")
    case "save": {
      const path = savedPackagePath(facts)

      if (!path) return

      const separator = path.lastIndexOf("/")

      if (separator < 0 || separator === path.length - 1) return copy.t("step.save.path", { path })

      const directory = path.slice(0, separator || 1)

      return copy.t("step.save", {
        name: path.slice(separator + 1),
        directory,
      })
    }

    case "add":
    case "configure":
    case "execute":
    case "read":
      if (name) return copy.t(`step.${kind}`, { name })

      // A caption that is only a hash says less than the kind of node it names.
      if (facts.node?.label) return copy.t(`step.${kind}.kind`, { kind: copy.t(`kind.${nodeKind(facts.node.type)}`) })
      break
    case "export": {
      const name = readableName(facts.files?.[0]?.name)

      if (name) return copy.t("step.export", { name })
      break
    }
  }
}

/** Names a settled action when the receipt supplies enough detail to fold it into a turn summary. */
export function loginomSummaryPhrase(copy: ActivityCopy, input: ReturnType<typeof decodeFacts>) {
  const facts = Option.getOrUndefined(input)

  if (facts?.state !== "settled" || facts.status !== "SUCCEEDED") return

  const phrase = actionTitle(copy, facts)

  if (phrase) return lowercaseInitial(phrase)
}

/**
 * What a call does: "Соединяю таблицы" while it runs, "Соединил таблицы" after. `minor` marks looking around and
 * waiting, which names a stretch of work only when nothing else does. `confirmed` marks words taken from the receipt.
 */
export function callActivity(
  copy: ActivityCopy,
  call: ActivityCall,
): { text: string; minor?: true; confirmed?: true } | undefined {
  if (call.tool === "read") {
    const name = documentName(call.input.path)

    return name ? { text: copy.t(`activity.${call.running ? "now" : "done"}.document`, { name }) } : undefined
  }

  if (!call.tool.startsWith("loginom_")) return

  if (!call.running) {
    const confirmed = loginomSummaryPhrase(copy, decodeFacts(call.metadata.loginom))

    if (confirmed) return { text: confirmed.replace(/^\p{Ll}/u, (first) => first.toUpperCase()), confirmed: true }
  }

  const input = Option.getOrUndefined(decodeInput(call.input))
  const name = call.tool.slice("loginom_".length)
  const type = input?.target?.type
  const file = readableName(
    getFilename(
      input?.parameters?.settings?.source?.source_path ?? input?.source_path ?? input?.file_name ?? input?.path,
    ),
  )

  const kind = ((): Kind => {
    if (name === "dock_node_apply") {
      if (type?.startsWith("imports.")) return "load"

      if (type?.startsWith("exports.")) return "deliver"

      return type && Object.hasOwn(nodeTypes, type) ? nodeTypes[type]! : "configure"
    }

    if (name === "dock_action_run") {
      if (input?.action_key === "link.create") return "link"

      if (input?.action_key === "node.add") return "add"

      if (input?.action_key?.startsWith("package.save")) return "save"

      return "other"
    }

    if (name.startsWith("dock_storage_download")) return "deliver"

    return Object.hasOwn(tools, name) ? tools[name]! : "other"
  })()

  const tense = call.running ? "now" : "done"
  const named = Boolean(file) && (kind === "load" || kind === "file" || kind === "upload")

  const phrase =
    file && (kind === "load" || kind === "file" || kind === "upload")
      ? copy.t(`activity.${tense}.${kind}.named`, { name: file })
      : copy.t(`activity.${tense}.${kind}`)

  const label = readableName(input?.target?.label ?? (kind === "block" || kind === "unblock" ? input?.label : undefined))
  // Without a name these say only that work went on.
  const vague = minor.includes(kind) || (!label && (kind === "configure" || kind === "add")) || (!file && kind === "file")

  return {
    text: label && !named && (name === "dock_node_apply" || kind === "block" || kind === "unblock") ? copy.t("activity.named", { phrase, name: label }) : phrase,
    ...(vague ? { minor: true as const } : {}),
  }
}
