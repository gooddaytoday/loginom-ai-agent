import { Rpc } from "@opencode/schema/rpc"
import { Schema, Struct } from "effect"
import { Loginom } from "./loginom"

export const connectionRequiredTool = "loginom_connection_required"

export const Status = Loginom.View.mapFields((fields) => ({
  ...Struct.pick(fields, [
    "revision", "generation", "url", "username", "folder", "hasPassword", "state", "application", "browser", "pendingNotice",
  ]),
  failed: Schema.Boolean,
  browserFailed: Schema.optionalKey(Schema.Literal(true)),
  publicStandDisabled: Schema.optionalKey(Schema.Literal(true)),
  /** The administrator's addresses; the form accepts no other while they are set. */
  allowedAddresses: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Loginom the administrator connected for everybody: the form shows it and asks only for the sign-in. */
  administratorAddress: Schema.optionalKey(Schema.String),
  recoveryPending: Schema.optionalKey(Schema.Boolean),
  recoveryToken: Schema.optionalKey(Schema.String),
  secretServiceKeyMissing: Schema.optionalKey(Schema.Literal(true)),
  keychainKeyMissing: Schema.optionalKey(Schema.Literal(true)),
  pendingCleanupFailed: Schema.optionalKey(Schema.Literal(true)),
  pendingOutcome: Schema.optionalKey(Schema.Literals([
    "pendingResumeFailed", "pendingNotApplied", "pendingWriteFailed", "pendingCleanupFailed",
  ])),
}))
export const Address = Schema.String.check(
  Schema.makeFilter((value) => {
    if (!URL.canParse(value)) return "Invalid Loginom address"
    const url = new URL(value)
    return (
      (["http:", "https:"].includes(url.protocol) && url.href === settingsAddress(value)) || "Invalid Loginom address"
    )
  }),
)
export function settingsAddress(value: string) {
  const url = new URL(value)
  url.username = ""
  url.password = ""
  url.search = ""
  url.hash = ""
  return url.href
}

const Candidate = Loginom.Candidate.mapFields((fields) => Struct.omit(fields, ["apiKey"]))
const Validation = Loginom.Validation.mapFields((fields) => Struct.pick(fields, ["validationId", "expiresAt"]))
const Recovery = Loginom.AcknowledgeRecovery.mapFields((fields) => ({
  revision: fields.revision,
  token: Schema.String,
}))
const applicationEvent = { schema: Schema.toStandardSchemaV1(Loginom.ConnectionApplication) }
export type Status = typeof Status.Type
export type Candidate = typeof Candidate.Type
export type Validation = typeof Validation.Type
export type Recovery = typeof Recovery.Type

export const Issue = Schema.Literals([
  "unavailable",
  "invalidAddress",
  "addressNotAllowed",
  "publicStandClosed",
  "invalidUsername",
  "passwordRequired",
  "knowledgeAuthFailed",
  "credentialsRejected",
  "loginUnavailable",
  "networkClosed",
  "logoutUnconfirmed",
  "checkFailed",
  "changed",
  "expired",
  "saveFailed",
  "secretServiceUnavailable",
  "keychainUnavailable",
  "acknowledgeFailed",
  "recoverFailed",
])
export type Issue = typeof Issue.Type

const failure = Schema.Struct({ ok: Schema.Literal(false), issue: Issue })
const result = <S extends Schema.ConstraintDecoder<unknown>>(value: S) =>
  Schema.Union([Schema.Struct({ ok: Schema.Literal(true), value }), failure])
const statusResult = result(Status)
export const ConnectionProbe = Schema.Struct({ reachable: Schema.Boolean })
const hostStarting = Schema.Struct({ ok: Schema.Literal(true), state: Schema.Literal("starting") })
const hostUnavailable = Schema.Struct({ ok: Schema.Literal(false), issue: Schema.Literal("unavailable"), reason: Schema.String })
const safeInput = {
  "~standard": Schema.toStandardSchemaV1(Candidate, {
    leafHook: () => "Invalid Loginom connection fields",
    checkHook: () => "Invalid Loginom connection fields",
  })["~standard"],
}

export const ConnectionSettingsRpc = Rpc.define({
  id: "loginom.connection",
  methods: {
    status: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ retryProfile: Schema.optionalKey(Schema.Literal(true)) })),
      output: Schema.toStandardSchemaV1(Schema.Union([hostUnavailable, statusResult, hostStarting])),
    },
    probe: {
      input: Schema.toStandardSchemaV1(Schema.Struct({})),
      output: Schema.toStandardSchemaV1(ConnectionProbe),
    },
    check: { input: safeInput, output: Schema.toStandardSchemaV1(result(Validation)) },
    save: { input: Schema.toStandardSchemaV1(Loginom.Save), output: Schema.toStandardSchemaV1(statusResult) },
    acknowledgePendingNotice: {
      input: Schema.toStandardSchemaV1(Loginom.AcknowledgePendingNotice),
      output: Schema.toStandardSchemaV1(result(Status)),
    },
    recover: {
      input: Schema.toStandardSchemaV1(Recovery),
      output: Schema.toStandardSchemaV1(statusResult),
    },
  },
  events: { applied: applicationEvent, failed: applicationEvent, ready: applicationEvent },
})

export type StatusResult = typeof ConnectionSettingsRpc.methods.status.output.Type
export type CheckResult = typeof ConnectionSettingsRpc.methods.check.output.Type

const instructions = Schema.toStandardSchemaV1(Schema.Struct({ text: Schema.String }))
export const instructionsMaxBytes = 16 * 1024
export const instructionsBytes = (text: string) => new TextEncoder().encode(text).byteLength
const saveInstructions = Schema.toStandardSchemaV1(
  Schema.Struct({
    text: Schema.String.check(
      Schema.makeFilter(
        (text) => instructionsBytes(text) <= instructionsMaxBytes || "Instructions must not exceed 16 KiB (UTF-8)",
      ),
    ),
  }),
)

export const InstructionsDefinition = Rpc.define({
  id: "loginom.instructions",
  methods: {
    read: { input: Schema.toStandardSchemaV1(Schema.Struct({})), output: instructions },
    save: { input: saveInstructions, output: instructions },
  },
  events: {},
})

export const TerminalPolicyRpc = Rpc.define({
  id: "loginom.permission",
  methods: {
    terminalPolicy: {
      input: Schema.toStandardSchemaV1(Schema.Struct({})),
      output: Schema.toStandardSchemaV1(Schema.Struct({ disabled: Schema.Boolean })),
    },
  },
  events: {},
})
