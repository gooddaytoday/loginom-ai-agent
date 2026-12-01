import { Effect, Option, Schema } from "effect"
import type { Plugin } from "@opencode/plugin/gui"
import type { LoginomMetadata } from "../../../loginom-agent/src/loginom-metadata"
import type definition from "./index"

type Copy = Pick<Parameters<Plugin.Setup<typeof definition>>[0], "t">

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

const positive = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

const text = Schema.NonEmptyString

const displayField = <S extends Schema.Constraint>(schema: S) =>
  Schema.catchDecoding<Schema.optional<S>>(() => Effect.succeed(Option.none()))(Schema.optional(schema))

type ReceiptFields = Pick<
  LoginomMetadata,
  "v" | "operationId" | "state" | "status" | "kind" | "node" | "attempt" | "error" | "ports" | "files" | "upload"
>

type Evidence = NonNullable<LoginomMetadata["evidence"]>[number]

// Keep the browser decoder limited to display fields. The producer enforces the full receipt and its byte budget.
const Receipt = Schema.Struct({
  v: Schema.Literal(1),
  operationId: text,
  state: Schema.Literals(["running", "settled"]),
  status: displayField(Schema.Literals(["SUCCEEDED", "FAILED", "NOT_APPLIED", "AMBIGUOUS"])),
  kind: displayField(Schema.Literals(["add", "configure", "execute", "export", "read", "save", "upload"])),
  upload: displayField(Schema.Struct({
    operationId: text,
    runtimeId: displayField(Schema.String.check(Schema.isUUID())),
    name: text,
    folder: text,
    destination: text,
    issue: displayField(Schema.Literals(["open_unconfirmed", "response_budget"])),
  })),
  node: displayField(Schema.Struct({ guid: text, label: Schema.String, type: text })),
  attempt: displayField(positive),
  error: displayField(
    Schema.Struct({
      code: Schema.String,
      message: Schema.String,
      source: Schema.Literals(["loginom", "runtime", "host"]),
    }),
  ),
  ports: displayField(
    Schema.Array(
      Schema.Struct({
        guid: text,
        index: count,
        rowCount: count,
        columnCount: count,
      }),
    ),
  ),
  files: displayField(Schema.Array(Schema.Struct({ artifactId: text, name: Schema.String, bytes: count }))),
  manualEdits: displayField(Schema.Struct({ omitted: count })),
  evidence: displayField(Schema.Array(Schema.Unknown)),
}) satisfies Schema.Decoder<ReceiptFields>

const Saved = Schema.Struct({
  kind: Schema.Literal("saved"),
  path: text,
}) satisfies Schema.Decoder<Extract<Evidence, { kind: "saved" }>>

const TableRead = Schema.Struct({
  kind: Schema.Literal("tableRead"),
  port: count,
  portGuid: text,
  rowsRead: count,
  rowCount: count,
  executionId: Schema.optional(text),
}).check(Schema.makeFilter((read) => read.rowsRead <= read.rowCount)) satisfies Schema.Decoder<
  Extract<Evidence, { kind: "tableRead" }>
>

const ReopenedGraphRead = Schema.Struct({
  kind: Schema.Literal("reopenedGraphRead"),
  nodeCount: count,
  scope: Schema.Literals(["activeWorkflow", "package"]),
}) satisfies Schema.Decoder<Extract<Evidence, { kind: "reopenedGraphRead" }>>

export const decodeTableRead = Schema.decodeUnknownOption(TableRead)

const decodeSaved = Schema.decodeUnknownOption(Saved)

const decodeDetailEvidence = Schema.decodeUnknownOption(Schema.Union([TableRead, ReopenedGraphRead]))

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

export const decodeFacts = Schema.decodeUnknownOption(Receipt)

export const decodeProgress = Schema.decodeUnknownOption(Progress)

type Facts = Option.Option.Value<ReturnType<typeof decodeFacts>>

function savedPath(facts?: Facts) {
  for (const item of facts?.evidence ?? []) {
    const saved = decodeSaved(item)

    if (Option.isSome(saved)) return saved.value.path
  }
}

export function completedUpload(facts?: Facts) {
  // This field is projected only from a confirmed transfer, independently of the companion operation.
  return facts?.upload
}

export function uploadPhrase(copy: Copy, upload: NonNullable<Facts["upload"]>) {
  return copy.t("step.upload", { name: upload.name, directory: upload.folder })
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

  return options?.lowercase ? phrase.replace(/^\p{Lu}/u, (first) => first.toLowerCase()) : phrase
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

  const name = facts.node?.label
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
      const path = savedPath(facts)

      if (!path) return copy.t("step.save.unnamed")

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
      break
    case "export": {
      const name = facts.files?.[0]?.name

      if (name) return copy.t("step.export", { name })
      break
    }
  }

  return copy.t("step.done")
}

export function failureReason(copy: Copy, facts?: Facts) {
  const error = facts?.error

  const message = error?.message.trim().split(/\r?\n/, 1)[0]?.trim()

  const summary =
    message && !message.startsWith("{") && !message.startsWith("[") ? [...message].slice(0, 240).join("") : undefined

  const code = error?.code && /^[A-Z][A-Z0-9_.:-]{0,79}$/.test(error.code) ? error.code : undefined

  return code && summary ? copy.t("failure.codeAndMessage", { code, summary }) : (code ?? summary)
}

export function failureTitle(copy: Copy, facts?: Facts) {
  const action = (() => {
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
  })()

  const reason = failureReason(copy, facts)
  const attempt = facts?.attempt ? copy.t("failure.attempt", { attempt: facts.attempt }) : undefined

  if (reason && attempt) return copy.t("failure.withReasonAndAttempt", { action, reason, attempt })

  if (reason) return copy.t("failure.withReason", { action, reason })

  if (attempt) return copy.t("failure.withAttempt", { action, attempt })

  return action
}

export function stepDetails(copy: Copy, facts?: Facts, shownPorts?: ReadonlySet<string>) {
  if (!facts) return []

  const path = savedPath(facts)
  const omittedEdits = facts.manualEdits?.omitted

  const evidence = (facts.evidence ?? []).flatMap((entry) => {
    const decoded = decodeDetailEvidence(entry)

    if (Option.isNone(decoded)) return []

    const fact = decoded.value

    if (fact.kind === "tableRead") {
      if (shownPorts?.has(fact.portGuid)) return []

      return [copy.t("field.tableRead", { port: fact.port + 1, read: fact.rowsRead, total: fact.rowCount })]
    }

    return [copy.t(`field.reopenedGraphRead.${fact.scope}`, { count: fact.nodeCount })]
  })

  return [
    ...(facts.node?.label ? [copy.t("field.node", { name: facts.node.label })] : []),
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
    ...(facts.files ?? []).map((file) => copy.t("field.file", file)),
  ]
}
