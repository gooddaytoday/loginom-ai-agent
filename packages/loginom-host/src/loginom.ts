export * as Loginom from "./loginom"

import { Schema } from "effect"
import { NonNegativeInt, optional } from "@opencode/schema/schema"

export const SecretEdit = Schema.Union([
  Schema.Struct({ operation: Schema.Literal("preserve") }),
  Schema.Struct({ operation: Schema.Literal("replace"), value: Schema.NonEmptyString }),
])
export const PasswordEdit = Schema.Union([SecretEdit, Schema.Struct({ operation: Schema.Literal("empty") })])
export const Candidate = Schema.Struct({
  revision: NonNegativeInt,
  url: Schema.String,
  username: Schema.String,
  // Older clients still send their own MCP key; the built-in key replaced it.
  apiKey: Schema.optionalKey(SecretEdit),
  password: PasswordEdit,
})
export type Candidate = typeof Candidate.Type

export const State = Schema.Literals(["unconfigured", "ready", "pending", "starting", "recoverable-error"])
export const BrowserFailure = Schema.Literals([
  "LOGINOM_LOGIN_REJECTED",
  "LOGINOM_ACCOUNT_MISMATCH",
  "LOGINOM_LOGIN_UNAVAILABLE",
  "LOGINOM_BROWSER_START_FAILED",
  "LOGINOM_LOGOUT_UNCONFIRMED",
])
export const BrowserStatus = Schema.Union([
  Schema.Struct({ state: Schema.Literal("unknown") }),
  Schema.Struct({ state: Schema.Literal("verified"), version: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(110))) }),
  Schema.Struct({ state: Schema.Literal("failed"), failure: BrowserFailure }),
]).annotate({ identifier: "Loginom.BrowserStatus" })
export type BrowserStatus = typeof BrowserStatus.Type
export const ConnectionApplication = Schema.Struct({ revision: NonNegativeInt, generation: NonNegativeInt })
export type ConnectionApplication = typeof ConnectionApplication.Type
export type ConnectionApplicationListener = (outcome: "applied" | "failed" | "ready", event: ConnectionApplication) => void
const Application = Schema.Union([
  Schema.Struct({ state: Schema.Literal("pending"), tasks: NonNegativeInt }),
  Schema.Struct({ state: Schema.Literal("applied") }),
])
export const View = Schema.Struct({
  revision: NonNegativeInt,
  generation: NonNegativeInt,
  // This host has yet to finish its first save and activation.
  setupRequired: optional(Schema.Literal(true)),
  url: Schema.String,
  username: Schema.String,
  folder: Schema.String,
  hasPassword: Schema.Boolean,
  state: State,
  application: Schema.optionalKey(Application),
  browser: optional(BrowserStatus),
  failure: Schema.optionalKey(Schema.String),
  runtimeFailure: Schema.optionalKey(Schema.Literals(["LOGINOM_RUNTIME_START_FAILED", "LOGINOM_RUNTIME_TIMEOUT"])),
  cleanupFailure: Schema.optionalKey(Schema.Literal("LOGINOM_PENDING_CLEAR_FAILED")),
  pendingNotice: Schema.optionalKey(Schema.String),
  recoveries: Schema.optionalKey(Schema.Array(Schema.String)),
})
export type View = typeof View.Type
export const Validation = Schema.Struct({
  validationId: Schema.String,
  expiresAt: Schema.Number,
  browser: optional(BrowserStatus),
})
export const Save = Schema.Struct({ validationId: Schema.String, revision: NonNegativeInt })
export const Cancel = Schema.Struct({ revision: NonNegativeInt })
export const AcknowledgePendingNotice = Schema.Struct({ id: Schema.String })
export const AcknowledgeRecovery = Schema.Struct({ revision: NonNegativeInt, ids: Schema.Array(Schema.String) })

export type API = {
  read(): Promise<View>
  status(): Promise<View>
  check(candidate: Candidate, settings?: boolean, signal?: AbortSignal): Promise<typeof Validation.Type>
  save(input: typeof Save.Type, settings?: boolean): Promise<View>
  cancelPending(input: typeof Cancel.Type): Promise<View>
  acknowledgePendingNotice(input: typeof AcknowledgePendingNotice.Type): Promise<View>
  acknowledgeRecovery(input: typeof AcknowledgeRecovery.Type): Promise<View>
}
