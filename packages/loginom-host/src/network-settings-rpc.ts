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

export const Mode = Schema.Literals(["online", "intranet", "device"])
export type Mode = typeof Mode.Type
const Network = Schema.Struct({
  mode: Mode,
  preference: Schema.optionalKey(Mode),
  locked: Schema.Boolean,
  policyFile: Schema.optionalKey(Schema.String),
  policyError: Schema.optionalKey(
    Schema.Struct({
      file: Schema.String,
      reason: Schema.Literals(["permissions", "read", "format", "unsupported"]),
    }),
  ),
  updates: Schema.optionalKey(
    Schema.Struct({
      updates: Schema.optionalKey(Schema.Literals(["on", "off"])),
      channel: Schema.optionalKey(Schema.Literals(["stable", "unstable"])),
      customFeed: Schema.Boolean,
    }),
  ),
})
export type Network = typeof Network.Type
export type SaveModeResult = "saved" | "managed" | "unavailable"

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

const result = Schema.toStandardSchemaV1
export const Definition = Rpc.define({
  id: "loginom.network",
  methods: {
    status: { input: result(Schema.Struct({})), output: result(Status) },
    saveMode: {
      input: result(Schema.Struct({ mode: Mode })),
      output: result(Schema.Literals(["saved", "managed", "unavailable"])),
    },
    savePort: { input: result(Schema.Struct({ port: Port })), output: result(SaveResult) },
  },
  events: {},
})
