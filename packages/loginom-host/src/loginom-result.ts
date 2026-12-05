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

export const LoginomOperationRecovery = Schema.Struct({
  operationId: StepOperationId,
  required: Schema.Boolean,
})

const receipt = Schema.Struct({
  operation_id: Schema.NonEmptyString,
  status: Schema.optional(Schema.String),
  state: Schema.optional(Schema.String),
  error: Schema.optional(Schema.Unknown),
  outcome: Schema.optional(Schema.NullOr(Schema.Struct({ status: Schema.optional(Schema.String) }))),
})
const recoveryOutcome = Schema.Struct({
  status: receipt.fields.status,
  effect_possible: Schema.optional(Schema.Boolean),
  cleanup_complete: Schema.optional(Schema.Boolean),
  request_rejected: Schema.optional(Schema.Boolean),
  error: receipt.fields.error,
})
const decodeRecovery = Schema.decodeUnknownOption(
  Schema.Struct({
    ...recoveryOutcome.fields,
    operation_id: StepOperationId,
    state: Schema.Literal("settled"),
    outcome: Schema.optional(Schema.NullOr(recoveryOutcome)),
  }),
)
// Synchronous actions return their outcome directly, without the node job's state envelope.
const decodeActionOutcome = Schema.decodeUnknownOption(
  Schema.Struct({
    ...recoveryOutcome.fields,
    operation_id: StepOperationId,
    action_key: Schema.NonEmptyString,
    state: Schema.optional(Schema.Undefined),
  }),
)
const confirmedActionFields = {
  operation_id: StepOperationId,
  status: Schema.Literal("SUCCEEDED"),
  request_rejected: Schema.optional(Schema.Literal(false)),
}
const cleanedOutcomeFields = {
  operation_id: StepOperationId,
  cleanup_complete: Schema.Literal(true),
  request_rejected: Schema.optional(Schema.Literal(false)),
}
const observedAbandonment = Schema.Literal("abandoned_after_observation")
// Abandonment releases the workspace while keeping the original effect unverified.
const abandonedOutcome = Schema.Struct({
  ...cleanedOutcomeFields,
  status: Schema.Literal("AMBIGUOUS"),
  resolution: observedAbandonment,
  goal_verified: Schema.Literal(false),
})
const decodeConfirmedRecovery = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({
      ...confirmedActionFields,
      action_key: Schema.Literal("operation.recover"),
      phase: Schema.Literal("resolved"),
      output: Schema.Union([
        Schema.Struct({
          resolution: Schema.Literal("released_after_proof"),
          original_outcome: Schema.Struct({
            ...cleanedOutcomeFields,
            action_key: Schema.Literal("node.apply"),
            status: Schema.Literal("FAILED"),
          }),
        }),
        Schema.Struct({
          resolution: observedAbandonment,
          goal_verified: Schema.Literal(false),
          original_outcome: abandonedOutcome,
        }),
      ]),
    }),
    Schema.Struct({
      ...confirmedActionFields,
      action_key: Schema.Literal("operation.inspect"),
      output: Schema.Struct({
        state: Schema.Literal("resolved"),
        cleanup_confirmed: Schema.Literal(true),
        outcome: Schema.Union([
          Schema.Struct({
            ...cleanedOutcomeFields,
            status: Schema.Literals(["SUCCEEDED", "FAILED", "NOT_APPLIED"]),
          }),
          abandonedOutcome,
        ]),
      }),
    }),
  ]),
)
const isBusyNodeRefusal = Schema.is(Schema.Struct({ code: Schema.Literal("NODE_OPERATION_RUNNING") }))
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

export function loginomOperationRecovery(
  result: typeof DockReply.Type,
  state: ReturnType<typeof loginomResultState>,
): typeof LoginomOperationRecovery.Type | undefined {
  for (const value of replyReceipts(result)) {
    const action = Option.getOrUndefined(decodeActionOutcome(value))
    // A Save can leave its dialog open even when the write was never submitted.
    if (
      action &&
      ((action.status === "AMBIGUOUS" && action.effect_possible === true) ||
        (action.status === "FAILED" &&
          (action.action_key === "package.save_checkpoint" || action.action_key === "package.save_as") &&
          action.cleanup_complete === false &&
          !action.request_rejected))
    )
      return { operationId: action.operation_id, required: true }
    if (state === "completed") {
      const confirmed = Option.getOrUndefined(decodeConfirmedRecovery(value))
      if (confirmed) {
        const original =
          confirmed.action_key === "operation.inspect" ? confirmed.output.outcome : confirmed.output.original_outcome
        if (original.operation_id === confirmed.operation_id)
          return { operationId: original.operation_id, required: false }
      }
    }
    const item = Option.getOrUndefined(decodeRecovery(value))
    if (!item) continue
    const outcome = item.outcome ?? item
    // Match the retained node job's recovery condition after its worker has settled.
    if (outcome.status === "AMBIGUOUS" || (outcome.effect_possible === true && outcome.cleanup_complete !== true))
      return { operationId: item.operation_id, required: true }
    // Older runtimes use NODE_OPERATION_RUNNING without the explicit rejection flag.
    if (
      item.request_rejected ||
      outcome.request_rejected ||
      isBusyNodeRefusal(outcome.error) ||
      outcome.cleanup_complete !== true
    )
      continue
    if (
      outcome.status === "FAILED" ||
      outcome.status === "NOT_APPLIED" ||
      (outcome.status === "SUCCEEDED" && state === "completed")
    )
      return { operationId: item.operation_id, required: false }
  }
}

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
