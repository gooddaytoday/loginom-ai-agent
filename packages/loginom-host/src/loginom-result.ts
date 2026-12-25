import { Option, Schema } from "effect"
import { StepOperationId } from "./step-state"

export const DockReply = Schema.Struct({
  content: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
  structuredContent: Schema.optional(Schema.Unknown),
  isError: Schema.optional(Schema.Boolean),
  _meta: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})

export const LoginomReceiptIdentity = Schema.Struct({
  v: Schema.Literal(1),
  operationId: Schema.NonEmptyString,
  state: Schema.Literals(["running", "settled"]),
})

const receipt = Schema.Struct({
  operation_id: Schema.NonEmptyString,
  status: Schema.optional(Schema.String),
  state: Schema.optional(Schema.String),
  error: Schema.optional(Schema.Unknown),
  outcome: Schema.optional(Schema.NullOr(Schema.Struct({ status: Schema.optional(Schema.String) }))),
})
const fromJSON = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))
const decode = Schema.decodeUnknownOption(receipt)
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value)

function replyReceipts(result: typeof DockReply.Type) {
  const first = result.content[0]
  const parsed = first?.type === "text" && typeof first.text === "string" ? fromJSON(first.text) : Option.none()
  return [result.structuredContent, Option.getOrUndefined(parsed)]
}

export function loginomReceiptId(result: typeof DockReply.Type) {
  for (const value of replyReceipts(result)) {
    const item = decode(value)
    if (Option.isSome(item) && Schema.is(StepOperationId)(item.value.operation_id)) return item.value.operation_id
  }
}

/** Whether the runtime refused the request before it ran, whichever shape its reply has. */
export const loginomRequestRejected = (result: typeof DockReply.Type) =>
  replyReceipts(result).some((value) => isRecord(value) && value.request_rejected === true)

// Preserve control information even when a single JSON line containing table
// data exceeds the backend limit. The complete original stays in local output.
export function loginomResultSummary(result: typeof DockReply.Type) {
  const value = replyReceipts(result).find(
    (value) => isRecord(value) && Option.isSome(decode(value)),
  )
  if (!isRecord(value)) return undefined
  return JSON.stringify({
    ...Object.fromEntries(
      [
        "result_version",
        "operation_id",
        "state",
        "status",
        "action_key",
        "phase",
        "effect_possible",
        "cleanup_complete",
        "request_rejected",
        "node",
        "execution",
        "package_saved",
        "error",
        "next_step",
      ]
        .filter((key) => value[key] !== undefined)
        .map((key) => [key, value[key]]),
    ),
    response_summary: true,
    data_delivery: "omitted_by_backend_size_limit",
  })
}

// Dock's receipt is the first text block (or structuredContent for node jobs).
// Do not inspect arbitrary nested output: a table may itself contain status columns.
export function loginomResultState(result: typeof DockReply.Type) {
  if (result.isError === true) return "failed"
  const states = replyReceipts(result).map((value) => {
    const decoded = decode(value)
    if (Option.isNone(decoded)) return "completed"
    const item = decoded.value
    if (
      item.state === "failed" ||
      (item.state === "settled" && item.error != null) ||
      [item.status, item.outcome?.status].some(
        (status) => status === "FAILED" || status === "AMBIGUOUS" || status === "NOT_APPLIED",
      )
    )
      return "failed"
    return item.state === "running" ? "pending" : "completed"
  })
  return states.includes("failed") ? "failed" : states.includes("pending") ? "pending" : "completed"
}
