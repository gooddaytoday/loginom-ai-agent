import type { Context } from "effect"
import type { HttpApiMiddleware } from "effect/http-api"
import { ArtifactEndpoints } from "./artifact.js"
import { JobEndpoints } from "./job.js"
import { MediaGetEndpoint } from "./media.js"
import { PersistentPtyGroup } from "./persistent-pty.js"
import { SessionRpcEndpoint } from "./rpc.js"
import { ScheduleEndpoints } from "./schedule.js"

/** `server.experimental`: routes under /api/experimental, without compatibility guarantees. */
export const makeExperimentalGroup = <Id extends HttpApiMiddleware.AnyId, Service>(
  sessionLocationMiddleware: Context.Key<Id, Service>,
) =>
  PersistentPtyGroup.add(
    MediaGetEndpoint,
    ...ScheduleEndpoints,
    ...ArtifactEndpoints,
    ...JobEndpoints,
    SessionRpcEndpoint.middleware(sessionLocationMiddleware),
  )
