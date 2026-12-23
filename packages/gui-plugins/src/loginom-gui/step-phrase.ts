import { LoginomEvidence, LoginomMetadata } from "@loginom-ai-agent/loginom-agent/loginom-metadata"
import { Effect, Function, Option, Schema } from "effect"
import type { Plugin } from "@opencode/plugin/gui"
import type definition from "./index"
import { readableName, uploadName } from "./import-source-label"
import { guid, type StepNode } from "./package-schema/contract"

type Copy = Pick<Parameters<Plugin.Setup<typeof definition>>[0], "t">

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

const positive = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

// Keep independently valid fields readable in older or partially recorded history.
const displayField = <S extends Schema.Constraint>(schema: S) =>
  Schema.catchDecoding<S>(() => Effect.succeed(Option.none()))(schema)

const { v, operationId, state, status, kind, node, attempt, error, ports, files, busy, upload, step } = LoginomMetadata.fields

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

// The live progress producer also sends the busy field before a terminal receipt exists.
export const busySnapshot = Function.flow(
  Schema.decodeUnknownOption(Schema.Struct({ busy })),
  Option.getOrUndefined,
  (metadata) => metadata?.busy,
)

export const decodeFacts = Schema.decodeUnknownOption(Receipt)

export const decodeProgress = Schema.decodeUnknownOption(Progress)

type Facts = Option.Option.Value<ReturnType<typeof decodeFacts>>

type Evidence = typeof LoginomEvidence.Type

const decodeEvidence = Schema.decodeUnknownOption(LoginomEvidence)

export const decodeTableRead = Function.flow(decodeEvidence, (evidence) =>
  Option.filter(evidence, (fact) => fact.kind === "tableRead"),
)

export function savedPackagePath(facts?: Facts) {
  for (const item of facts?.evidence ?? []) {
    const fact = Option.getOrUndefined(decodeEvidence(item))

    if (fact?.kind === "saved") return fact.path
  }
}

export function confirmedSavedPackagePath(facts: Facts) {
  const evidence = facts.evidence?.flatMap((item) => Option.toArray(decodeEvidence(item))) ?? []
  const presence = evidence.findLast((item) => item.kind === "savedFilePresence")

  if (presence?.fileExists === true && evidence.some((item) => item.kind === "reopenedGraphRead"))
    return savedPackagePath(facts)
}

export function nativeFailure(facts?: Facts) {
  const error = facts?.error

  if (
    facts?.state !== "settled" ||
    facts.status === "SUCCEEDED" ||
    error?.source !== "loginom" ||
    error.code !== "NODE_EXECUTION_FAILED"
  )
    return

  const message = errorMessage(error)

  if (error.attribution === "after_launch") return { kind: "post_launch_message", message } as const

  if (error.attribution === "verified_node") return { kind: "node_failed", message, node: error.node } as const
}

export function verifiedFailureNode(failure: ReturnType<typeof nativeFailure>): StepNode | undefined {
  if (failure?.kind !== "node_failed" || !failure.node) return
  const node_id = guid(failure.node.node_id)

  if (node_id) return { ...failure.node, node_id }
}

export function completedUpload(facts?: Facts) {
  // This field is projected only from a confirmed transfer, independently of the companion operation.
  return facts?.upload
}

export function uploadPhrase(copy: Copy, upload: NonNullable<Facts["upload"]>) {
  return copy.t("step.upload", { name: uploadName(upload.name), directory: upload.folder })
}

function operation(facts?: Facts) {
  if (facts?.kind !== "read" && facts?.node?.type.startsWith("imports.") && facts.ports?.length) return "import"

  return facts?.kind
}

/** Formats the outcome of a completed call, for either a step row or a turn summary. */
export function loginomStepPhrase(
  copy: Copy,
  input: ReturnType<typeof decodeFacts> | Evidence,
  options?: { pending?: boolean; lowercase?: boolean; savePathConfirmed?: true },
) {
  const phrase =
    "kind" in input ? evidenceTitle(copy, input, options?.savePathConfirmed) : completedTitle(copy, input, options?.pending)

  return options?.lowercase ? lowercaseInitial(phrase) : phrase
}

/** Names a settled action when the receipt supplies enough detail to fold it into a turn summary. */
export function loginomSummaryPhrase(copy: Copy, input: ReturnType<typeof decodeFacts>) {
  const facts = Option.getOrUndefined(input)

  if (facts?.state !== "settled" || facts.status !== "SUCCEEDED") return

  const phrase = actionTitle(copy, facts)

  if (phrase) return lowercaseInitial(phrase)
}

function lowercaseInitial(phrase: string) {
  return phrase.replace(/^\p{Lu}/u, (first) => first.toLowerCase())
}

function evidenceTitle(copy: Copy, evidence: Evidence, savePathConfirmed?: true) {
  switch (evidence.kind) {
    case "tableRead":
      return copy.t(evidence.executionId ? "verified.resultRead" : "verified.tableRead", {
        rowsRead: evidence.rowsRead,
        rowCount: evidence.rowCount,
      })
    case "executed":
      return copy.t(`verified.executed.${evidence.scope}`)
    case "saved":
      return savePathConfirmed ? copy.t("verified.saved", { path: evidence.path }) : copy.t("verified.saveCompleted")
    case "reopenedGraphRead":
      return copy.t(`verified.reopenedGraphRead.${evidence.scope}`, { nodeCount: evidence.nodeCount })
    case "savedFilePresence":
      if (evidence.fileExists === null) return copy.t("verified.savedFilePresence.unknown")

      return copy.t(evidence.fileExists ? "verified.savedFilePresence.found" : "verified.savedFilePresence.missing")
    case "savedFileRead":
      return copy.t("verified.savedFileRead", { nodeCount: evidence.nodeCount })
  }
}

function completedTitle(copy: Copy, input: ReturnType<typeof decodeFacts>, pending = false) {
  const facts = Option.getOrUndefined(input)

  if (pending || facts?.state === "running") return copy.t("step.pending")

  if (facts?.status !== "SUCCEEDED") return copy.t("step.done")

  return actionTitle(copy, facts) ?? copy.t(facts.kind === "save" ? "step.save.unnamed" : "step.done")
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

function actionTitle(copy: Copy, facts: Facts) {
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

export function hostFailureTitle(copy: Copy, error?: string) {
  switch (error) {
    case "LOGINOM_CALL_UNCERTAIN":
      return copy.t("failure.host.uncertain")
    case "LOGINOM_ACCEPTED_FILE_CHANGED":
      return copy.t("failure.host.fileChanged")
    case "LOGINOM_CALL_BUSY":
      return copy.t("failure.host.busy")
    case "LOGINOM_HOST_CLOSED":
    case "LOGINOM_HOST_NOT_READY":
    case "LOGINOM_RUNTIME_UNAVAILABLE":
      return copy.t("failure.host.unavailable")
    case "LOGINOM_HOST_REQUEST_FAILED":
    case "LOGINOM_REPLY_INVALID":
      return copy.t("failure.host.request")
  }
}

function manualEdit(facts?: Facts) {
  return facts?.state === "settled" && facts.step?.outcome !== "completed" && facts.step?.manualEditObserved === true
}

export function failureCode(code?: string) {
  if (code && /^[A-Z][A-Z0-9_.:-]{0,79}$/.test(code)) return code
}

function errorMessage(error: NonNullable<Facts["error"]>) {
  const message = error.message.trim()
  const code = failureCode(error.code)

  if (!code || !message.startsWith(code)) return message

  const detail = message.slice(code.length)

  if (detail && !/^(?:[\s:—–]|-\s)/.test(detail)) return message

  return detail.replace(/^[\s:—–-]+/, "")
}

function errorSummary(error: Facts["error"]) {
  if (!error || error.source === "host") return

  const firstLine = errorMessage(error).split(/\r?\n/, 1)[0]?.trim()

  if (!firstLine || firstLine.startsWith("{") || firstLine.startsWith("[")) return

  return [...firstLine].slice(0, 240).join("")
}

function localizedFailureReason(copy: Copy, facts?: Facts) {
  if (manualEdit(facts)) return copy.t("failure.manualEdit")

  if (facts?.step?.reason === "unknown_write") return copy.t("failure.host.uncertain")

  const error = facts?.error

  if (error?.code === "NODE_GRAPH_CONFLICT") return copy.t("failure.graphConflict")

  if (error?.source === "host" || error?.code === "LOGINOM_CALL_UNCERTAIN" || error?.code === "LOGINOM_ACCEPTED_FILE_CHANGED")
    return hostFailureTitle(copy, error.code)
}

// Loginom's own messages are in the person's language; a tool's English text is an instruction to the model. Quoted
// names do not count: an English sentence may name a Russian node.
export function readableMessage(message?: string) {
  if (message && /\p{Script=Cyrillic}{2}/u.test(message.replace(/«[^»]*»|"[^"]*"|'[^']*'|“[^”]*”/g, "")))
    return uploadName(message)
}

export function failureReason(copy: Copy, facts?: Facts) {
  return localizedFailureReason(copy, facts) ?? readableMessage(errorSummary(facts?.error))
}

function failureAction(copy: Copy, facts?: Facts) {
  const kind = operation(facts)

  switch (kind) {
    case "import":
    case "save":
    case "configure":
    case "execute":
    case "export":
    case "read":
      return copy.t(`failure.${kind}`)
    default:
      return copy.t("failure.generic")
  }
}

export function stepErrorCopy(copy: Copy, facts?: Facts, hostCode?: string) {
  const code = failureCode(hostCode) ?? failureCode(facts?.error?.code)

  if (!code) return

  const localized = hostFailureTitle(copy, hostCode) ?? localizedFailureReason(copy, facts)

  if (localized) return `${localized}\n${code}`

  const action = failureAction(copy, facts)
  const reason = errorSummary(facts?.error)
  const text = reason ? copy.t("failure.withReason", { action, reason }) : action

  return `${text}\n${code}`
}

export function failureTitle(copy: Copy, facts?: Facts) {
  if (manualEdit(facts)) return copy.t("failure.manualEdit")

  if (facts?.error?.source === "host" || facts?.step?.reason === "unknown_write")
    return failureReason(copy, facts) ?? copy.t("failure.generic")

  const action = failureAction(copy, facts)
  const reason = failureReason(copy, facts)
  const attempt = facts?.attempt ? copy.t("failure.attempt", { attempt: facts.attempt }) : undefined

  if (reason && attempt) return copy.t("failure.withReasonAndAttempt", { action, reason, attempt })

  if (reason) return copy.t("failure.withReason", { action, reason })

  if (attempt) return copy.t("failure.withAttempt", { action, attempt })

  return action
}

export function stepDetails(copy: Copy, facts?: Facts, shownPorts?: ReadonlySet<string>, graphEditsShown = false) {
  if (!facts) return []

  const path = savedPackagePath(facts)
  const omittedEdits = graphEditsShown ? undefined : facts.manualEdits?.omitted
  // The text the step's line leaves out stays one click away.
  const raw = errorSummary(facts.error)

  const evidence = (facts.evidence ?? []).flatMap((item) => {
    const fact = Option.getOrUndefined(decodeEvidence(item))

    switch (fact?.kind) {
      case "tableRead":
        if (shownPorts?.has(fact.portGuid)) return []

        return [copy.t("field.tableRead", { port: fact.port + 1, read: fact.rowsRead, total: fact.rowCount })]
      case "reopenedGraphRead":
        return [copy.t(`field.reopenedGraphRead.${fact.scope}`, { count: fact.nodeCount })]
      default:
        return []
    }
  })

  return [
    ...(readableName(facts.node?.label) ? [copy.t("field.node", { name: readableName(facts.node?.label)! })] : []),
    ...(path ? [copy.t("field.package", { path })] : []),
    ...(facts.ports ?? [])
      .filter((port) => !shownPorts?.has(port.guid))
      .map(({ index, rowCount, columnCount }) =>
        copy.t("field.port", {
          port: index + 1,
          rows: rowCount,
          columns: columnCount,
        }),
      ),
    ...evidence,
    ...(omittedEdits ? [copy.t("field.manualEdits.omitted", { count: omittedEdits })] : []),
    ...(facts.files ?? []).map((file) => copy.t("field.file", { ...file, name: uploadName(file.name) })),
    ...(raw && !readableMessage(raw) ? [raw] : []),
  ]
}

/** A table's size as a person writes it: "3 669 строк". */
export function rowsPhrase(copy: { plural: (key: "output.rows", count: number) => string }, locale: string, count: number) {
  return copy.plural("output.rows", count).replace(String(count), new Intl.NumberFormat(locale).format(count))
}

/** The rows of a step's first output: the number its line shows. The other outputs stay inside the opened step. */
export function tableRows(tables: readonly { index?: number; port?: number; rowCount: number }[]) {
  return tables.toSorted((a, b) => (a.index ?? a.port ?? 0) - (b.index ?? b.port ?? 0))[0]?.rowCount
}
