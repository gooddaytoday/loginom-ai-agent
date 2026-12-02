import { Option, Schema } from "effect"
import { ManualEdits } from "./manual-edits"
import { StepOperationId } from "./step-state"

const Progress = Schema.Struct({
  version: Schema.Literal(1),
  phase: Schema.Literals(["waiting", "configuring", "executing", "reading"]),
  nodeType: Schema.NullOr(Schema.String),
  substep: Schema.NullOr(
    Schema.Struct({ kind: Schema.Literal("fields"), index: Schema.Int, total: Schema.Int }),
  ),
  startedAt: Schema.Int,
  lastReplyAt: Schema.NullOr(Schema.Int),
  stalledSince: Schema.NullOr(Schema.Int),
})

export type StepProgress = typeof Progress.Type
export const decodeStepProgress = (value: unknown) => Option.getOrUndefined(Schema.decodeUnknownOption(Progress)(value))

export const Busy = Schema.Struct({
  version: Schema.Literal(1),
  windowId: Schema.String.check(Schema.isUUID()),
  operationId: StepOperationId,
  active: Schema.Boolean,
})
export const decodeBusy = (value: unknown) => Option.getOrUndefined(Schema.decodeUnknownOption(Busy)(value))
export const Invocation = Schema.Struct({ turn: Schema.NonEmptyString, call: Schema.NonEmptyString })
export const BusySnapshot = Schema.Struct({ ...Busy.fields, invocation: Schema.optional(Invocation) })
export const decodeBusySnapshot = Schema.decodeUnknownOption(BusySnapshot)

const VerifiedUpload = Schema.Struct({ upload: Schema.Unknown, generation: Schema.Int })
export const decodeVerifiedUpload = Schema.decodeUnknownOption(VerifiedUpload)
const ManualEditProgress = Schema.Struct({ manualEdits: ManualEdits, verificationStale: Schema.Literal(true) })
export const decodeManualEditProgress = Schema.decodeUnknownOption(ManualEditProgress)

export type DockProgress =
  | { loginomStep: StepProgress }
  | { loginom: unknown }
  | { loginomFields: typeof ManualEditProgress.Type }
  | typeof VerifiedUpload.Type
