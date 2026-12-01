import { expect } from "bun:test"
import { Database } from "@opencode/core/database/database"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Plugin } from "@opencode/core/plugin"
import { Rpc } from "@opencode/core/rpc"
import { Session } from "@opencode/core/session"
import { SessionMessageTable } from "@opencode/core/session/sql"
import { Agent } from "@opencode/schema/agent"
import { Location } from "@opencode/schema/location"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { AbsolutePath } from "@opencode/schema/schema"
import { SessionMessage } from "@opencode/schema/session-message"
import { WorkspaceID } from "@opencode/schema/workspace-id"
import { Context, DateTime, Effect, Schema } from "effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { AppVerifiedRpc, Report } from "../../loginom-agent/src/app-verified-contract"
import { withLoginomMetadata } from "../../loginom-runtime/client/lib/loginom-feed-metadata.mjs"
import { loginomSaveMetadata } from "../../loginom-runtime/client/lib/user-results.mjs"
import { serveRoutes } from "./fixture/routes"

it.live("the verification RPC links a failed attempt only in its workspace", () =>
  Effect.gen(function* () {
    const directory = AbsolutePath.make((yield* tmpdirScoped("loginom-verified-workspace-")).path)
    const routes = yield* serveRoutes({
      app: { channel: "dev", version: "test" },
      config: { directory, project: false, content: "{}", claude: false },
      database: { path: ":memory:" },
      models: { fetch: false, snapshot: false },
      fs: { filewatcher: false, fff: false },
    })
    const workspace = Location.Ref.make({ directory, workspaceID: WorkspaceID.create() })
    const sessions = Context.get(routes.context, Session.Service)
    const agent = Agent.ID.make("build")
    const model = { providerID: Provider.ID.make("test"), id: Model.ID.make("fixture") }
    const session = yield* sessions.create({ agent, model, location: workspace })
    const time = { created: DateTime.makeUnsafe(0) }
    const prompt = SessionMessage.User.make({
      type: "user",
      id: SessionMessage.ID.create(),
      time,
      text: "Run the node",
    })
    const receipt = { operationId: "run", state: "settled", status: "FAILED" } as const
    const reply = withLoginomMetadata(
      {},
      {
        receipt,
        verificationRequest: { kind: "node", execute: true, tableRead: false },
      },
    )
    const metadata = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))({
      generation: 1,
      loginom: reply._meta?.loginom,
    })
    const step = SessionMessage.Assistant.make({
      type: "assistant",
      id: SessionMessage.ID.create(),
      time,
      agent,
      model,
      content: [
        {
          type: "tool",
          id: "run-tool",
          name: "loginom_dock_node_apply",
          time,
          state: {
            status: "completed",
            input: { finish: "execute" },
            metadata,
            content: [{ type: "text", text: "Loginom refused the run" }],
          },
        },
      ],
    })
    const db = Context.get(routes.context, Database.Service).db
    yield* db
      .insert(SessionMessageTable)
      .values(
        [prompt, step].map((message, index) => {
          const { id, type, ...data } = Schema.encodeSync(SessionMessage.Info)(message)
          return { id: SessionMessage.ID.make(id), session_id: session.id, type, seq: index + 1, time_created: 0, data }
        }),
      )
      .run()
      .pipe(Effect.orDie)

    const locations = Context.get(routes.context, LocationServiceMap.Service)
    const read = Effect.gen(function* () {
      yield* Plugin.awaitActivation
      const rpc = yield* Rpc.Service
      const result = yield* rpc.call(AppVerifiedRpc.id, "summary", { sessionID: session.id, promptID: prompt.id })
      return Schema.decodeUnknownSync(Report)(result)
    })

    const own = yield* read.pipe(Effect.provide(locations.get(workspace)))
    expect(own.facts).toEqual([])
    expect(own.notVerified).toContainEqual({
      reason: "noExecutionReceipt",
      status: "unconfirmed",
      call: { messageID: step.id, toolCallID: "run-tool" },
    })
    const other = Location.Ref.make({ directory, workspaceID: WorkspaceID.create() })
    for (const location of [Location.Ref.make({ directory }), other]) {
      expect(yield* read.pipe(Effect.provide(locations.get(location)))).toEqual({
        facts: [],
        notVerified: [{ reason: "promptUnavailable", status: "unconfirmed" }],
      })
    }
  }),
)

it.live("answers an application-verified Save receipt with a Windows path over HTTP", () =>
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
    const prompt = SessionMessage.User.make({ type: "user", id: SessionMessage.ID.create(), time, text: "Save it" })
    const path = "C:\\Work\\Продажи.lgp"
    const evidence = { kind: "saved", path }
    const start = { runtimeId: "11ee1723-3fb8-4d78-9175-e0ac53bf2af2", documentId: "document", startSequence: 1 }
    const options = {
      knownSecrets: [],
      verificationRequest: { kind: "save", original: true, ...start },
      receiptWindow: { ...start, confirmedSequence: 2 },
    }
    const receipt = loginomSaveMetadata(
      {
        operation_id: "save-op",
        action_key: "package.save_checkpoint",
        status: "SUCCEEDED",
        output: { package_ref: { path, active_identity: path } },
      },
      options,
    )
    const projected = withLoginomMetadata({}, { receipt })
    const metadata = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))({
      generation: 1,
      loginom: projected._meta?.loginom,
    })
    const step = SessionMessage.Assistant.make({
      type: "assistant",
      id: SessionMessage.ID.create(),
      time,
      agent: Agent.ID.make("build"),
      model: { providerID: Provider.ID.make("test"), id: Model.ID.make("fixture") },
      content: [
        {
          type: "tool",
          id: "save",
          name: "loginom_dock_action_run",
          time,
          state: {
            status: "completed",
            input: { action_key: "package.save_checkpoint" },
            metadata,
            content: [{ type: "text", text: "Saved" }],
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
          facts: [{ evidence, source: { operationId: "save-op", messageID: step.id, toolCallID: "save" } }],
          notVerified: [
            {
              reason: "noSavedFileReadReceipt",
              status: "unconfirmed",
              call: { messageID: step.id, toolCallID: "save" },
            },
            { reason: "noTableReadReceipt", status: "notRequested" },
            { reason: "noExecutionReceipt", status: "notRequested" },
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
