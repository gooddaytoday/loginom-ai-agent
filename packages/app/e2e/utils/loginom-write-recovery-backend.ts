import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { Session } from "@opencode/schema/session"
import { WorkspaceID } from "@opencode/schema/workspace-id"
import { Effect } from "effect"
import { tmpdirScoped } from "../../../core/test/fixture/tmpdir"
import { serveStepRpc } from "../../../server/test/fixture/loginom-step-rpc"

const [id, mode] = process.argv.slice(2)
if (!id || (mode !== "workspace" && mode !== "local") || !process.send) throw Error("Expected a browser fixture session")

const disconnected = Promise.withResolvers<void>()
process.once("disconnect", disconnected.resolve)
await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const writeID = crypto.randomUUID()
      const acceptCalls: unknown[] = []
      const { directory, create, routes } = yield* serveStepRpc((method, input) => {
        if (method === "loginom.write-outcome.check")
          return { status: "unknown", operationId: "browser-recovery", writeID, acceptAvailable: true }
        if (method === "loginom.write-outcome.accept") {
          acceptCalls.push(input)
          return { status: "resolved_by_user", operationId: "browser-recovery", writeID }
        }
        if (method === "loginom.write-outcome.checkBeforeContinue") return { ready: true }
      })
      const workspaceID = mode === "workspace" ? WorkspaceID.create() : undefined
      yield* create(Location.Ref.make({ directory, workspaceID }), Session.ID.make(id))
      const outside = AbsolutePath.make((yield* tmpdirScoped("loginom-accept-outside-")).path)
      const otherDirectory = yield* create(Location.Ref.make({ directory: outside, workspaceID }))
      const otherWorkspace = yield* create(Location.Ref.make({ directory, workspaceID: WorkspaceID.create() }))
      const server = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch(request) {
              if (request.method === "GET" && new URL(request.url).pathname === "/fixture/accept-calls")
                return Response.json(acceptCalls)
              return routes.handler(request)
            },
          }),
        ),
        (server) => Effect.promise(() => server.stop(true)),
      )
      process.send?.({
        url: server.url.href,
        directory,
        writeID,
        otherDirectorySessionID: otherDirectory.id,
        otherWorkspaceSessionID: otherWorkspace.id,
      })
      yield* Effect.promise(() => disconnected.promise)
    }),
  ),
)
