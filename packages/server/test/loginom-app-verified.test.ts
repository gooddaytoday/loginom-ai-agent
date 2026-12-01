import { expect } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { Database } from "@opencode/core/database/database"
import { Session } from "@opencode/core/session"
import { SessionMessageTable } from "@opencode/core/session/sql"
import { Location } from "@opencode/schema/location"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { AbsolutePath } from "@opencode/schema/schema"
import { SessionMessage } from "@opencode/schema/session-message"
import { Context, DateTime, Effect, Schema } from "effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { serveRoutes } from "./fixture/routes"

it.live("answers a valid application-verified summary request over HTTP", () =>
  Effect.gen(function* () {
    const project = (yield* tmpdirScoped("app-verified-project-")).path
    const routes = yield* serveRoutes({
      app: { channel: "dev", version: "test" },
      database: { path: ":memory:" },
      config: { claude: false },
      models: { fetch: false, snapshot: false },
      fs: { filewatcher: false, fff: false },
    })
    yield* routes.pluginsLoaded(project)
    const session = yield* Context.get(routes.context, Session.Service).create({
      agent: Agent.ID.make("build"),
      location: Location.Ref.make({ directory: AbsolutePath.make(project) }),
    })
    const time = { created: DateTime.makeUnsafe(0) }
    const prompt = SessionMessage.User.make({ type: "user", id: SessionMessage.ID.create(), time, text: "Run it" })
    const evidence = { kind: "executed", executionId: "execution", scope: "activeWorkflow" }
    const step = SessionMessage.Assistant.make({
      type: "assistant",
      id: SessionMessage.ID.create(),
      time,
      agent: Agent.ID.make("build"),
      model: { providerID: Provider.ID.make("test"), id: Model.ID.make("fixture") },
      content: [
        {
          type: "tool",
          id: "launch",
          name: "loginom_dock_node_wait",
          time,
          state: {
            status: "completed",
            input: {},
            metadata: {
              generation: 1,
              loginom: { v: 1, operationId: "launch-op", state: "settled", status: "SUCCEEDED", evidence: [evidence] },
            },
            content: [{ type: "text", text: "Executed" }],
          },
        },
      ],
    })
    yield* Context.get(routes.context, Database.Service)
      .db.insert(SessionMessageTable)
      .values(
        [prompt, step].map((message, index) => {
          const { id, type, ...data } = Schema.encodeSync(SessionMessage.Info)(message)
          return { id: SessionMessage.ID.make(id), session_id: session.id, type, seq: index + 1, time_created: 0, data }
        }),
      )
      .run()
      .pipe(Effect.orDie)
    const call = (input: unknown) =>
      Effect.promise(async () => {
        const response = await routes.fetch(
          `http://opencode.local/api/rpc/loginom.appVerified/summary?location[directory]=${encodeURIComponent(project)}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ input }),
          },
        )
        return { status: response.status, body: await response.json() }
      })

    expect(yield* call({ sessionID: session.id, promptID: prompt.id })).toEqual({
      status: 200,
      body: {
        output: {
          facts: [{ evidence, source: { operationId: "launch-op", messageID: step.id, toolCallID: "launch" } }],
          notVerified: [
            { reason: "noTableReadReceipt", status: "notRequested" },
            { reason: "noSaveReceipt", status: "notRequested" },
            { reason: "noReopenedGraphReadReceipt", status: "notRequested" },
            { reason: "noSavedFileReadReceipt", status: "notRequested" },
            { reason: "noSavedVersionExecutionReceipt", status: "notRequested" },
          ],
        },
      },
    })
    expect(yield* call({ sessionID: "chat", promptID: prompt.id })).toMatchObject({
      status: 400,
      body: { type: "rpc.invalid_input" },
    })
  }),
)
