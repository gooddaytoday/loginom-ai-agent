import {
  ResumeWriteCheck,
  ResumeWriteResult,
  WriteAcceptances,
  WriteOutcomeAccept,
  WriteOutcomeClear,
  WriteOutcomeResult,
  StepOperationId,
} from "@loginom-ai-agent/loginom-host/step-state"
import { Rpc } from "@opencode/schema/rpc"
import { Schema } from "effect"

const wire = Schema.toStandardSchemaV1

export const WriteOutcomeRpc = Rpc.define({
  id: "loginom.write-outcome",
  methods: {
    check: {
      input: wire(
        Schema.Union([
          Schema.Struct({ sessionID: Schema.NonEmptyString, operationId: StepOperationId }),
          Schema.Struct({ sessionID: Schema.NonEmptyString, callID: Schema.NonEmptyString }),
        ]),
      ),
      output: wire(WriteOutcomeResult),
    },
    accept: { input: wire(WriteOutcomeAccept), output: wire(WriteOutcomeResult) },
    clear: { input: wire(WriteOutcomeClear), output: wire(WriteOutcomeResult) },
    acceptedCalls: { input: wire(ResumeWriteCheck), output: wire(WriteAcceptances) },
    checkBeforeContinue: { input: wire(ResumeWriteCheck), output: wire(ResumeWriteResult) },
  },
  events: {},
})
