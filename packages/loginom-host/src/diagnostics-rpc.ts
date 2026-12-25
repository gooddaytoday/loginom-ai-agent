import { Rpc } from "@opencode/schema/rpc"
import { Session } from "@opencode/schema/session"
import { policyIssues } from "@loginom-ai-agent/product/policy-issues"
import { Schema } from "effect"

const ModelChoice = Schema.Struct({ providerID: Schema.NonEmptyString, modelID: Schema.NonEmptyString })
const ReportInput = Schema.Struct({ sessionID: Schema.optionalKey(Session.ID), model: Schema.optionalKey(ModelChoice) })
const Policy = Schema.Union([
  Schema.Struct({ state: Schema.Literals(["absent", "present"]) }),
  Schema.Struct({
    state: Schema.Literal("invalid"),
    issue: Schema.Literals(policyIssues),
  }),
])

const Status = Schema.Struct({
  loginom: Schema.Literals(["ready", "failed", "unchecked", "starting", "unavailable"]),
  address: Schema.String,
  model: Schema.NullOr(Schema.Struct({ id: Schema.String, available: Schema.Boolean })),
  help: Schema.Boolean,
  catalog: Schema.Struct({ bundled: Schema.Boolean, source: Schema.Literal("notConnected") }),
  policy: Policy,
  policyFile: Schema.String,
  network: Schema.NullOr(Schema.Literals(["online", "closed"])),
})

export type DiagnosticsStatus = typeof Status.Type
export type DiagnosticsInput = typeof ReportInput.Type
export const DiagnosticsRpc = Rpc.define({
  id: "loginom.diagnostics",
  methods: {
    status: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ ...ReportInput.fields, check: Schema.Boolean })),
      output: Schema.toStandardSchemaV1(Status),
    },
    report: {
      input: Schema.toStandardSchemaV1(ReportInput),
      output: Schema.toStandardSchemaV1(Schema.String),
    },
  },
  events: {},
})
