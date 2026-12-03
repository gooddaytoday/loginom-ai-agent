import { Location } from "@opencode/schema/location"
import { Session } from "@opencode/schema/session"
import { WorkspaceID } from "@opencode/schema/workspace-id"
import { Effect } from "effect"
import { serveStepRpc } from "../../../server/test/fixture/loginom-step-rpc"

const [id, mode] = process.argv.slice(2)
if (!id || (mode !== "workspace" && mode !== "local") || !process.send) throw Error("Expected a browser fixture session")

const disconnected = Promise.withResolvers<void>()
process.once("disconnect", disconnected.resolve)
await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const { directory, create, routes } = yield* serveStepRpc((method) => {
        if (method === "loginom.write-outcome.check") return { status: "applied", operationId: "browser-recovery" }
        if (method === "loginom.write-outcome.checkBeforeContinue") return { ready: true }
      })
      const workspaceID = mode === "workspace" ? WorkspaceID.create() : undefined
      yield* create(Location.Ref.make({ directory, workspaceID }), Session.ID.make(id))
      const server = yield* Effect.acquireRelease(
        Effect.sync(() => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => routes.handler(request) })),
        (server) => Effect.promise(() => server.stop(true)),
      )
      process.send?.({ url: server.url.href, directory })
      yield* Effect.promise(() => disconnected.promise)
    }),
  ),
)
