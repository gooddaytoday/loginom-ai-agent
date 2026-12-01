import { Session } from "@opencode/schema/session"
import { Context, Schema } from "effect"
import { HttpApiEndpoint, HttpApiMiddleware, OpenApi } from "effect/http-api"
import { RpcError, RpcInternalError } from "../errors.js"
import { ArtifactEndpoints } from "./artifact.js"
import { JobEndpoints } from "./job.js"
import { MediaGetEndpoint } from "./media.js"
import { PersistentPtyGroup } from "./persistent-pty.js"
import { ExperimentalProjectEndpoints } from "./project.js"
import { RpcInput, RpcOutput } from "./rpc.js"
import { ScheduleEndpoints } from "./schedule.js"

/** `server.experimental`: routes under /api/experimental, without compatibility guarantees. */
export const makeExperimentalGroup = <I extends HttpApiMiddleware.AnyId, S>(
  sessionLocationMiddleware: Context.Key<I, S>,
) =>
  PersistentPtyGroup.add(
    MediaGetEndpoint,
    ...ScheduleEndpoints,
    ...ArtifactEndpoints,
    ...JobEndpoints,
    ...ExperimentalProjectEndpoints,
    HttpApiEndpoint.post("rpc.session.call", "/api/experimental/rpc/session/:sessionID/:rpcID/:method", {
      params: { sessionID: Session.ID, rpcID: Schema.String, method: Schema.String },
      payload: RpcInput,
      success: RpcOutput,
      error: [RpcError, RpcInternalError],
    })
      .middleware(sessionLocationMiddleware)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.rpc.session.call",
          summary: "Call a plugin RPC in a session's location",
          description:
            "Experimental: may change without compatibility guarantees. Dispatch a plugin RPC using the session's current location.",
        }),
      ),
  )
