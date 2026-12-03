import { ResumeWriteCheck, ResumeWriteResult, Step, StepOperationId } from "@loginom-ai-agent/loginom-host/step-state"
import { Rpc } from "@opencode/schema/rpc"
import { Schema } from "effect"

const wire = Schema.toStandardSchemaV1

export const WriteOutcomeRpc = Rpc.define({
  id: "loginom.write-outcome",
  methods: {
    check: {
      input: wire(Schema.Struct({ sessionID: Schema.NonEmptyString, operationId: StepOperationId })),
      output: wire(
        Schema.Struct({
          status: Schema.Literals(["applied", "not_applied", "unknown"]),
          operationId: Schema.optional(StepOperationId),
          step: Schema.optional(Step),
          readback: Schema.optional(Schema.Literals(["unchanged", "changed", "observed", "unavailable"])),
        }),
      ),
    },
    checkBeforeContinue: { input: wire(ResumeWriteCheck), output: wire(ResumeWriteResult) },
  },
  events: {},
})
