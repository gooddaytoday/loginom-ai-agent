import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { Session } from "@opencode/schema/session"
import { SessionEvent } from "@opencode/schema/session-event"
import { SessionMessage } from "@opencode/schema/session-message"
import { WorkspaceID } from "@opencode/schema/workspace-id"
import { Context, Effect, Schema } from "effect"
import { Agent } from "../../../core/src/agent"
import { Bus } from "../../../core/src/bus"
import { Model } from "../../../core/src/model"
import { Provider } from "../../../core/src/provider"
import { tmpdirScoped } from "../../../core/test/fixture/tmpdir"
import { WriteOutcomeAccept } from "../../../loginom-host/src/step-state"
import { serveStepRpc } from "../../../server/test/fixture/loginom-step-rpc"

const [id, mode] = process.argv.slice(2)

if (!id || (mode !== "workspace" && mode !== "local") || !process.send) throw Error("Expected a browser fixture session")

const disconnected = Promise.withResolvers<void>()

process.once("disconnect", disconnected.resolve)

await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const writeID = crypto.randomUUID()
      const acceptCalls: (typeof WriteOutcomeAccept.Type)[] = []
      const conflict = { messageID: SessionMessage.ID.make("msg_browser_reaccept"), callID: "prt_browser_reaccept" }

      const { directory, create, routes } = yield* serveStepRpc((method, input) => {
        if (method === "loginom.write-outcome.check")
          return { status: "unknown", operationId: "browser-recovery", writeID, acceptAvailable: true }

        if (method === "loginom.write-outcome.accept") {
          acceptCalls.push(Schema.decodeUnknownSync(WriteOutcomeAccept)(input))

          return { status: "resolved_by_user", operationId: "browser-recovery", writeID }
        }

        const acceptedCalls = acceptCalls.map(({ sessionID, conflict }) => ({
          sessionID,
          ...(conflict ?? { messageID: "msg_browser_recovery", callID: "prt_browser_recovery" }),
        }))

        if (method === "loginom.write-outcome.acceptedCalls") return { acceptedCalls }

        if (method === "loginom.write-outcome.checkBeforeContinue") return { ready: true, acceptedCalls }
      })

      const workspaceID = mode === "workspace" ? WorkspaceID.create() : undefined
      const conversation = yield* create(Location.Ref.make({ directory, workspaceID }), Session.ID.make(id))
      const bus = Context.get(routes.context, Bus.Service)
      const ref = { sessionID: conversation.id, assistantMessageID: conflict.messageID }

      yield* bus.publish(SessionEvent.Step.Started, {
        ...ref,
        agent: Agent.defaultID,
        model: { id: Model.ID.make("fixture"), providerID: Provider.ID.make("test") },
        started: 0,
      })
      yield* bus.publish(SessionEvent.Tool.Input.Started, {
        ...ref,
        id: conflict.callID,
        name: "loginom_dock_action_run",
      })
      yield* bus.publish(SessionEvent.Tool.Called, { ...ref, id: conflict.callID, input: {}, executed: true })
      yield* bus.publish(SessionEvent.Tool.Failed, {
        ...ref,
        id: conflict.callID,
        error: { type: "tool.execution", message: "LOGINOM_ACCEPTED_FILE_CHANGED" },
        executed: true,
        metadata: {
          loginomHostError: "LOGINOM_ACCEPTED_FILE_CHANGED",
          loginomFileConflict: { writeID, contents: "save" },
        },
      })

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
        conflict,
        otherDirectorySessionID: otherDirectory.id,
        otherWorkspaceSessionID: otherWorkspace.id,
      })
      yield* Effect.promise(() => disconnected.promise)
    }),
  ),
)
