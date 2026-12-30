import { Rpc } from "@opencode/schema/rpc"
import { Schema } from "effect"
import { ModelID } from "./model-server-rpc"

// What the agent works with, for the page «Сеть» (closed contour): a connection is the permission. Read together with
// `loginom.network`, which knows the mode. No key and no password travels here.

/** Whether the connection stays when the employee closes the network, or stays now if it is closed. */
const Contour = Schema.Literals(["stays", "leaves"])

const Administrator = Schema.Struct({
  loginom: Schema.optionalKey(Schema.String),
  models: Schema.Array(Schema.Struct({ address: Schema.String, ids: Schema.Array(ModelID) })),
  /** Origins besides those of `loginom` and `models`, as the file lists them. */
  allowed: Schema.Array(Schema.String),
})

const Status = Schema.Struct({
  /** Absent while nobody has connected Loginom and the administrator named none. */
  loginom: Schema.optionalKey(
    Schema.Struct({
      address: Schema.String,
      /** The public stand: a server on the Internet. */
      stand: Schema.Boolean,
      contour: Contour,
      /** The administrator named this address, so the employee only signs in. */
      administrator: Schema.Boolean,
      /** A person has signed in there; the server may open Loginom deeper than the administrator's address. */
      signedIn: Schema.Boolean,
    }),
  ),
  /** Connected providers in the order of the settings. A cloud provider has no `address`. */
  models: Schema.Array(
    Schema.Struct({
      providerID: Schema.String,
      name: Schema.String,
      address: Schema.optionalKey(Schema.String),
      /** The server runs on this computer. */
      local: Schema.Boolean,
      contour: Contour,
      administrator: Schema.Boolean,
      /** Offered to everybody without a connection: OpenCode's free catalog. */
      free: Schema.optionalKey(Schema.Literal(true)),
      /** An administrator's server that has no saved key; it may need none. */
      withoutKey: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
  /** The administrator's file, when it closes the network. */
  administrator: Schema.optionalKey(Administrator),
})
export type NetworkConnections = typeof Status.Type

const result = Schema.toStandardSchemaV1
export const Definition = Rpc.define({
  id: "loginom.network-connections",
  methods: { status: { input: result(Schema.Struct({})), output: result(Status) } },
  events: {},
})
