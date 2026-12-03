import { Schema } from "effect"
import { stepOperationIdPattern } from "./step-operation-id"

export const StepOperationId = Schema.String.check(Schema.isPattern(stepOperationIdPattern))
export const WriteVerdict = Schema.Literals(["applied", "not_applied", "released", "unknown"])
export const ResumeWriteCheck = Schema.Struct({ sessionID: Schema.NonEmptyString })
export const ResumeWriteResult = Schema.Struct({ ready: Schema.Boolean })
const Label = Schema.String.check(Schema.isMaxLength(240))
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const StepRef = Schema.Struct({ operationId: StepOperationId, label: Label })
const Save = Schema.Struct({ operationId: StepOperationId, path: Schema.String, throughStep: StepRef })
export const Step = Schema.Struct({
  outcome: Schema.Literals(["completed", "not_applied", "released", "check_required"]),
  retryAvailable: Schema.Boolean,
  reason: Schema.optional(Schema.Literals(["unknown_write", "released_unverified", "graph_conflict", "partial_effect", "node_removed"])),
  manualEditObserved: Schema.optionalKey(Schema.Literal(true)),
  persistence: Schema.Literals(["saved_through", "step_unsaved", "unknown"]),
  save: Schema.NullOr(Save),
})

export const StepFields = Schema.Struct({
  operationId: StepOperationId,
  state: Schema.Literal("settled"),
  step: Step,
})

export const StepMetadata = Schema.Struct({ v: Schema.Literal(1), ...StepFields.fields })

export const StepCheckRequest = Schema.Struct({
  sessionID: Schema.NonEmptyString,
  operationId: StepOperationId,
})

export const StepCheckResult = Schema.Union([
  Schema.Struct({
    state: Schema.Literals(["unavailable", "busy"]),
    retryAvailable: Schema.Literal(false),
  }),
  Schema.Struct({
    state: Schema.Literal("observed"),
    retryAvailable: Schema.Boolean,
    resumeAvailable: Schema.optional(Schema.Literal(true)),
    window: Schema.Struct({
      path: Schema.NullOr(Schema.String),
      modified: Schema.NullOr(Schema.Boolean),
      // The bound node can be observed while its graph is hidden.
      nodeCount: Schema.NullOr(Count),
      linkCount: Schema.NullOr(Count),
    }),
    lastConfirmedStep: Schema.NullOr(StepRef),
    graphSinceLastConfirmedStep: Schema.Literals(["same", "changed", "unknown"]),
    step: Step,
  }),
])

export const unknownWriteStep = {
  outcome: "check_required",
  reason: "unknown_write",
  retryAvailable: false,
  persistence: "unknown",
  save: null,
} as const satisfies typeof Step.Type

export function uncertainStep(operationId: string) {
  return StepMetadata.make({ v: 1, operationId, state: "settled", step: unknownWriteStep })
}
