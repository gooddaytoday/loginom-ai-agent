import { Instance } from "@opencode/core/instance/service"
import { LocationServiceMap } from "@opencode/core/location-services"
import { PluginProduct } from "@opencode/core/plugin/product"
import { Rpc } from "@opencode/core/rpc"
import { Session } from "@opencode/core/session"
import { RpcError, RpcInternalError } from "@opencode/protocol/errors"
import { Effect, Predicate } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { locationErrors, requestRef, sessionInfo } from "../location"

export const callRpc = ({
  params,
  payload,
}: {
  params: { rpcID: string; method: string; sessionID?: string }
  payload: { input?: unknown }
}) =>
  Effect.gen(function* () {
    if (
      PluginProduct.requiresSessionRpcLocation(params.rpcID, params.method) &&
      (params.sessionID === undefined ||
        !Predicate.hasProperty(payload.input, "sessionID") ||
        payload.input.sessionID !== params.sessionID)
    )
      return yield* new RpcError({ type: "rpc.invalid_input", message: "The conversation must match the session route" })

    const rpc = yield* Rpc.Service
    const output = yield* rpc.call(params.rpcID, params.method, payload.input)
    return output === undefined ? {} : { output }
  }).pipe(
    Effect.mapError((error) =>
      error.type === "rpc.invalid_output" || error.type === "rpc.internal"
        ? new RpcInternalError({ type: error.type, message: error.message })
        : new RpcError({
            type: error.type,
            message: error.message,
            ...(error.data === undefined ? {} : { data: error.data }),
          }),
    ),
    // Defects outside handler execution are still logged, never echoed to the client.
    Effect.catchDefect((defect) =>
      Effect.logError("rpc call failed", { rpc: params.rpcID, method: params.method, defect }).pipe(
        Effect.andThen(Effect.fail(new RpcInternalError({ type: "rpc.internal", message: "RPC call failed" }))),
      ),
    ),
  )

export const RpcHandler = HttpApiBuilder.group(Api, "server.rpc", (handlers) =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const instances = yield* Instance.Service

    return handlers.handle("rpc.call", ({ params, payload, request }) => {
      const call = callRpc({ params, payload })
      const sessionID = request.headers["x-opencode-session"]
      if (sessionID === undefined || !PluginProduct.usesSessionRpcLocation(params.rpcID, params.method)) return call

      const invalid = new RpcError({
        type: "rpc.invalid_input",
        message: "The conversation is unavailable in this location",
      })
      if (!Predicate.hasProperty(payload.input, "sessionID") || payload.input.sessionID !== sessionID)
        return Effect.fail(invalid)
      return Effect.gen(function* () {
        const ref = LocationServiceMap.canonical(requestRef(request))
        const session = yield* sessionInfo(sessions, sessionID).pipe(Effect.mapError(() => invalid))
        const target = LocationServiceMap.canonical(session.location)
        const workspaceID = new URL(request.url, "http://localhost").searchParams.get("location[workspaceID]")
        if (target.directory !== ref.directory || (workspaceID !== null && target.workspaceID !== workspaceID))
          return yield* invalid
        return yield* call.pipe(instances.provide(session), locationErrors)
      })
    })
  }),
)
