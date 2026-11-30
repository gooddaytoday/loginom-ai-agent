import { Session } from "@opencode/schema/session"
import { optional } from "@opencode/schema/schema"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { RpcError, RpcInternalError } from "../errors.js"
import { LocationQuery, locationQueryOpenApi } from "./location.js"

export const RpcInput = Schema.Struct({ input: optional(Schema.Unknown) }).annotate({ identifier: "Rpc.Input" })
export const RpcOutput = Schema.Struct({ output: Schema.optionalKey(Schema.Unknown) }).annotate({
  identifier: "Rpc.Output",
})

export const RpcGroup = HttpApiGroup.make("server.rpc")
  .add(
    HttpApiEndpoint.post("rpc.call", "/api/rpc/:rpcID/:method", {
      params: { rpcID: Schema.String, method: Schema.String },
      query: LocationQuery,
      payload: RpcInput,
      success: RpcOutput,
      error: [RpcError, RpcInternalError],
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "rpc.call",
          summary: "Call a plugin RPC",
          description: "Dispatch a method to the currently registered RPC at the requested location.",
        }),
      ),
  )
  .annotateMerge(OpenApi.annotations({ title: "rpc", description: "Plugin RPC routes." }))

export const SessionRpcEndpoint = HttpApiEndpoint.post(
  "experimental.rpc.callSession",
  "/api/experimental/rpc/session/:sessionID/:rpcID/:method",
  {
    params: { sessionID: Session.ID, rpcID: Schema.String, method: Schema.String },
    payload: RpcInput,
    success: RpcOutput,
    error: [RpcError, RpcInternalError],
  },
).annotateMerge(
  OpenApi.annotations({
    identifier: "experimental.rpc.callSession",
    summary: "Call a plugin RPC in a session's instance",
    description:
      "Experimental: may change without compatibility guarantees. Dispatch a method in the server-resolved instance that owns the session.",
  }),
)
