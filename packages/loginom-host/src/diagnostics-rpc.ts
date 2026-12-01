import { Rpc } from "@opencode/schema/rpc"
import { Session } from "@opencode/schema/session"
import { Schema } from "effect"

const SessionContext = { sessionID: Schema.optionalKey(Session.ID) }
const Policy = Schema.Union([
  Schema.Struct({ state: Schema.Literals(["absent", "present"]) }),
  Schema.Struct({
    state: Schema.Literal("invalid"),
    issue: Schema.Literals(["syntax", "unreadable", "document", "updates", "channel", "feedUrl"]),
  }),
])

const Status = Schema.Struct({
  loginom: Schema.Literals(["ready", "failed", "unchecked", "starting"]),
  address: Schema.String,
  model: Schema.NullOr(Schema.Struct({ id: Schema.String, available: Schema.Boolean })),
  help: Schema.Boolean,
  catalog: Schema.Struct({ bundled: Schema.Boolean, source: Schema.Literal("notConnected") }),
  policy: Policy,
  policyFile: Schema.String,
  network: Schema.NullOr(Schema.Literals(["online", "device"])),
})

export type DiagnosticsStatus = typeof Status.Type
export const DiagnosticsRpc = Rpc.define({
  id: "loginom.diagnostics",
  methods: {
    status: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ ...SessionContext, check: Schema.Boolean })),
      output: Schema.toStandardSchemaV1(Status),
    },
    report: {
      input: Schema.toStandardSchemaV1(Schema.Struct(SessionContext)),
      output: Schema.toStandardSchemaV1(Schema.String),
    },
  },
  events: {},
})
