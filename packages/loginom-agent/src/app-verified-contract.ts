import { Rpc } from "@opencode/schema/rpc"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Schema } from "effect"
import { LoginomEvidence } from "./loginom-metadata"

export const request = Schema.Struct({ sessionID: Session.ID, promptID: SessionMessage.ID })
const source = Schema.Struct({
  operationId: Schema.NonEmptyString,
  attempt: Schema.optional(Schema.Int),
  messageID: Schema.String,
  toolCallID: Schema.String,
  nodeGuid: Schema.optional(Schema.String),
})
export const summaryFact = Schema.Struct({
  evidence: LoginomEvidence,
  source,
  savePathConfirmed: Schema.optional(Schema.Literal(true)),
  saveConfirmedLater: Schema.optional(Schema.Literal(true)),
  relativeToSave: Schema.optional(
    Schema.Struct({
      timing: Schema.Literals(["before", "after"]),
      source,
    }),
  ),
})
const reason = Schema.Literals([
  "promptUnavailable",
  "noTableReadReceipt",
  "unreadTableRows",
  "noExecutionReceipt",
  "noSaveReceipt",
  "noReopenedGraphReadReceipt",
  "noSavedFileReadReceipt",
  "noSavedVersionExecutionReceipt",
])
export const call = Schema.Struct({ messageID: Schema.String, toolCallID: Schema.String })
export const gap = Schema.Struct({
  reason,
  status: Schema.Literals(["notRequested", "unconfirmed"]),
  call: Schema.optional(call),
})
export const Report = Schema.Struct({ facts: Schema.Array(summaryFact), notVerified: Schema.Array(gap) })
export const AppVerifiedRpc = Rpc.define({
  id: "loginom.appVerified",
  methods: {
    summary: {
      input: Schema.toStandardSchemaV1(request),
      output: Schema.toStandardSchemaV1(Report),
    },
  },
  events: {},
})
