import { Schema } from "effect"
import { stepOperationIdPattern } from "./step-operation-id"

export const StepOperationId = Schema.String.check(Schema.isPattern(stepOperationIdPattern))
export const AcceptedFileConflict = Schema.Struct({
  writeID: Schema.String.check(Schema.isUUID()),
  contents: Schema.Literals(["save", "copy"]),
})
export const ResumeWriteCheck = Schema.Struct({ sessionID: Schema.NonEmptyString })
export const WriteCallRef = Schema.Struct({ messageID: Schema.NonEmptyString, callID: Schema.NonEmptyString })
export const AcceptedWriteCall = Schema.Struct({ ...ResumeWriteCheck.fields, ...WriteCallRef.fields })
const ConfirmedAcceptanceRevision = Schema.Struct({
  writeID: AcceptedFileConflict.fields.writeID,
  acceptedAt: Schema.Finite,
})
// A Save in another conversation confirms the revision without exposing its call.
export const ConfirmedWriteAcceptance = Schema.Union([
  Schema.Struct({ ...ConfirmedAcceptanceRevision.fields, ...WriteCallRef.fields }),
  Schema.Struct({ ...ConfirmedAcceptanceRevision.fields, otherSession: Schema.Literal(true) }),
])
export const WriteAcceptances = Schema.Struct({
  acceptedCalls: Schema.Array(AcceptedWriteCall),
  confirmedAcceptances: Schema.optional(Schema.Array(ConfirmedWriteAcceptance)),
})
export const ResumeWriteResult = Schema.Struct({
  ready: Schema.Boolean,
  blockingFile: Schema.optional(WriteCallRef),
  resolvedByUser: Schema.optional(Schema.Boolean),
  resolvedCopyByUser: Schema.optional(Schema.Boolean),
  acceptedCalls: Schema.optional(Schema.Array(AcceptedWriteCall)),
})
const Label = Schema.String.check(Schema.isMaxLength(240))
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const StepRef = Schema.Struct({ operationId: StepOperationId, label: Label })
const Save = Schema.Struct({ operationId: StepOperationId, path: Schema.String, throughStep: StepRef })
export const Step = Schema.Struct({
  outcome: Schema.Literals(["completed", "not_applied", "released", "check_required"]),
  retryAvailable: Schema.Boolean,
  reason: Schema.optional(Schema.Literals(["unknown_write", "released_unverified", "graph_conflict", "partial_effect", "node_removed", "blocked_write"])),
  manualEditObserved: Schema.optionalKey(Schema.Literal(true)),
  persistence: Schema.Literals(["saved_through", "step_unsaved", "unknown"]),
  save: Schema.NullOr(Save),
})

export const WriteOutcomeInput = Schema.Struct({
  sessionID: Schema.NonEmptyString,
  writeID: Schema.optional(Schema.String),
  callID: Schema.optional(Schema.NonEmptyString),
  operationId: Schema.optional(StepOperationId),
})
export const WriteOutcomeAccept = Schema.Struct({
  ...ResumeWriteCheck.fields,
  writeID: Schema.NonEmptyString,
  conflict: Schema.optional(WriteCallRef),
})
export const WriteOutcomeClear = Schema.Struct({ ...ResumeWriteCheck.fields, writeID: Schema.NonEmptyString })
export const WriteVerdict = Schema.Literals(["applied", "not_applied", "released", "unknown", "resolved_by_user"])
export const SavedCopyReadback = Schema.Literals(["unchanged", "changed", "observed", "unavailable"])
// What the user checks by hand before clearing an unknown write: its packages and when it started.
const WriteSubject = Schema.Struct({ packages: Schema.Array(Schema.String), startedAt: Schema.Finite })
export const BlockingWrite = Schema.Struct({ writeID: Schema.String, ...WriteSubject.fields })
export const WriteOutcomeResult = Schema.Struct({
  status: WriteVerdict,
  writeID: Schema.optional(Schema.String),
  operationId: Schema.optional(StepOperationId),
  step: Schema.optional(Step),
  readback: Schema.optional(SavedCopyReadback),
  acceptAvailable: Schema.optional(Schema.Boolean),
  // Resolved by the user's manual check rather than by an accepted file.
  clearedByUser: Schema.optional(Schema.Literal(true)),
  packages: Schema.optional(WriteSubject.fields.packages),
  startedAt: Schema.optional(WriteSubject.fields.startedAt),
  // Unknown writes of other conversations that block this one, when it has no write of its own to check.
  blockedBy: Schema.optional(Schema.Array(BlockingWrite)),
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

/** D41: the Host refused this call before dispatch because another conversation's unknown write holds its package. */
export const blockedWriteStep = { ...unknownWriteStep, reason: "blocked_write" } as const satisfies typeof Step.Type

export function blockedStep(operationId: string) {
  return StepMetadata.make({ v: 1, operationId, state: "settled", step: blockedWriteStep })
}
