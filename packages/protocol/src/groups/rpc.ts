import { Session } from "@opencode/schema/session"
import { optional } from "@opencode/schema/schema"
import { type Context, Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi, type HttpApiMiddleware } from "effect/http-api"
import { RpcError, RpcInternalError } from "../errors.js"
import { LocationQuery, locationQueryOpenApi } from "./location.js"

export const RpcInput = Schema.Struct({ input: optional(Schema.Unknown) }).annotate({ identifier: "Rpc.Input" })
export const RpcOutput = Schema.Struct({ output: Schema.optionalKey(Schema.Unknown) }).annotate({
  identifier: "Rpc.Output",
})

const RpcParams = { rpcID: Schema.String, method: Schema.String }
const rpcResponse = { payload: RpcInput, success: RpcOutput, error: [RpcError, RpcInternalError] }

export const makeRpcGroup = <
  LocationId extends HttpApiMiddleware.AnyId,
  LocationService,
  SessionLocationId extends HttpApiMiddleware.AnyId,
  SessionLocationService,
>(
  locationMiddleware: Context.Key<LocationId, LocationService>,
  sessionLocationMiddleware: Context.Key<SessionLocationId, SessionLocationService>,
) =>
  HttpApiGroup.make("server.rpc")
    .add(
      HttpApiEndpoint.post("rpc.call", "/api/rpc/:rpcID/:method", {
        ...rpcResponse,
        params: RpcParams,
        query: LocationQuery,
      })
        .middleware(locationMiddleware)
        .annotateMerge(locationQueryOpenApi)
        .annotateMerge(
          OpenApi.annotations({
            identifier: "rpc.call",
            summary: "Call a plugin RPC",
            description: "Dispatch a method to the currently registered RPC at the requested location.",
          }),
        ),
    )
    .add(
      HttpApiEndpoint.post("rpc.callSession", "/api/session/:sessionID/rpc/:rpcID/:method", {
        ...rpcResponse,
        params: { sessionID: Session.ID, ...RpcParams },
      })
        .middleware(sessionLocationMiddleware)
        .annotateMerge(
          OpenApi.annotations({
            identifier: "rpc.callSession",
            summary: "Call a plugin RPC in a session's instance",
            description: "Dispatch a method in the server-resolved instance that owns the session.",
          }),
        ),
    )
    .annotateMerge(OpenApi.annotations({ title: "rpc", description: "Plugin RPC routes." }))
