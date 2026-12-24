import { policyIssues } from "@loginom-ai-agent/product/policy-issues"
import { Rpc } from "@opencode/schema/rpc"
import { Schema } from "effect"

export const Port = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 }))
export const ProxySource = Schema.Literals([
  "environment",
  "windows",
  "macos",
  "gnome",
  "kde",
  "chromium",
  "none",
  "bypassed",
  "disabled",
  "unavailable",
])
const ProxyStatus = Schema.Struct({
  source: ProxySource,
  hosts: Schema.Array(Schema.String),
  routeFingerprint: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))),
})
export type ProxyStatus = typeof ProxyStatus.Type

export const Mode = Schema.Literals(["online", "closed"])
export type Mode = typeof Mode.Type
const Network = Schema.Struct({
  /** What the service does now. */
  mode: Mode,
  /** The saved choice. «Интернет» replaces the closed contour only when the service restarts. */
  saved: Mode,
  /** Addresses of the closed contour; in «Интернет», those it would have. */
  allowed: Schema.Array(Schema.String),
  managed: Schema.Boolean,
  /** The choice stays hidden until the closed contour is accepted on installed apps (LOGINOM_AI_AGENT_CLOSED_CONTOUR). */
  selectable: Schema.Boolean,
  policyFile: Schema.String,
  issue: Schema.optionalKey(
    Schema.Struct({ file: Schema.String, reason: Schema.Literals([...policyIssues, "settings"]) }),
  ),
})
export type Network = typeof Network.Type

const Status = Schema.Struct({
  proxy: ProxyStatus,
  network: Schema.optionalKey(Network),
  port: Schema.optionalKey(
    Schema.Struct({
      current: Port,
      saved: Port,
      editable: Schema.Boolean,
      maximum: Port,
      fallback: Schema.optionalKey(Port),
    }),
  ),
})
export type Status = typeof Status.Type

const SaveResult = Schema.Literals(["saved", "invalid", "occupied", "unavailable"])
export type SaveResult = typeof SaveResult.Type
const SaveModeResult = Schema.Literals(["saved", "managed", "unavailable"])
export type SaveModeResult = typeof SaveModeResult.Type

const result = Schema.toStandardSchemaV1
export const Definition = Rpc.define({
  id: "loginom.network",
  methods: {
    status: { input: result(Schema.Struct({})), output: result(Status) },
    saveMode: { input: result(Schema.Struct({ mode: Mode })), output: result(SaveModeResult) },
    savePort: { input: result(Schema.Struct({ port: Port })), output: result(SaveResult) },
  },
  events: {},
})
