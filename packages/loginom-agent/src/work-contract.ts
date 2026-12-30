import { BusySnapshot } from "@loginom-ai-agent/loginom-host/step-progress"
import { Rpc } from "@opencode/schema/rpc"
import { SessionID } from "@opencode/schema/session-id"
import { Schema } from "effect"

export const RunRecoveryStatus = Schema.Struct({ unsettledWork: Schema.Boolean })

export const LoginomWorkRpc = Rpc.define({
  id: "loginom.work",
  methods: {
    busy: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ sessionID: SessionID })),
      output: Schema.toStandardSchemaV1(Schema.Struct({ busy: Schema.NullOr(BusySnapshot) })),
    },
    recovery: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ sessionID: SessionID })),
      output: Schema.toStandardSchemaV1(RunRecoveryStatus),
    },
  },
  events: {},
})
