import { expect } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { Database } from "@opencode/core/database/database"
import { Session } from "@opencode/core/session"
import { SessionMessageTable, SessionPartTable } from "@opencode/core/session/sql"
import { AbsolutePath } from "@opencode/schema/schema"
import { SessionMessage } from "@opencode/schema/session-message"
import { WorkspaceID } from "@opencode/schema/workspace-id"
import { Context, Effect } from "effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { LoginomHost } from "../../loginom-host/src/adapter"
import { serveRoutes } from "./fixture/routes"

it.live("samples the exact stored tool message after compaction and rejects receipts from other sessions and Locations", () =>
  Effect.gen(function* () {
    const project = (yield* tmpdirScoped("node-output-project-")).path
    const routes = yield* serveRoutes({
      app: { channel: "dev", version: "test" },
      database: { path: ":memory:" },
      config: { claude: false },
      models: { fetch: false, snapshot: false },
      fs: { filewatcher: false, fff: false },
    })
    yield* routes.pluginsLoaded(project)
    const sessions = Context.get(routes.context, Session.Service)
    const { db } = Context.get(routes.context, Database.Service)
    const directory = AbsolutePath.make(project)
    const agent = Agent.ID.make("build")
    const own = yield* sessions.create({ agent, location: { directory } })
    const other = yield* sessions.create({ agent, location: { directory } })
    const foreign = yield* sessions.create({ agent, location: { directory, workspaceID: WorkspaceID.create() } })
    const toolCallID = "completed-node-call"
    const receipt = { generation: 1, operationId: "operation", executionId: "execution", portGuid: "unique-port" }
    const tableRead = { kind: "tableRead", port: 0, portGuid: receipt.portGuid, rowsRead: 1, rowCount: 1,
      executionId: receipt.executionId }
    const seed = (sessionID: Session.ID) => Effect.gen(function* () {
      const promptID = SessionMessage.ID.create()
      const messageID = SessionMessage.ID.create()
      yield* db.insert(SessionMessageTable).values([
        { id: promptID, session_id: sessionID, seq: 0, type: "user", data: { text: "Read output", time: { created: 0 } } },
        { id: messageID, session_id: sessionID, seq: 1, type: "assistant",
          data: { agent, model: { id: "fixture", providerID: "test" }, time: { created: 0, completed: 1 } } },
        { id: SessionMessage.ID.create(), session_id: sessionID, seq: 2, type: "compaction",
          data: { status: "completed", reason: "manual", summary: "Summary", time: { created: 2 } } },
      ]).run()
      yield* db.insert(SessionPartTable).values({
        message_id: messageID, session_id: sessionID, ordinal: 0, type: "tool", call_id: toolCallID,
        data: { type: "tool", id: toolCallID, name: "loginom_dock_node_wait", time: { created: 0 },
          state: { status: "completed", input: {}, content: [{ type: "text", text: "delivered" }],
            metadata: { generation: receipt.generation, loginom: {
              v: 1, operationId: receipt.operationId, state: "settled", status: "SUCCEEDED",
              executionId: receipt.executionId, executionStatus: "completed", cleanupComplete: true,
              ports: [{ index: 0, guid: receipt.portGuid, rowCount: 1, columnCount: 1 }],
              evidence: [tableRead],
            } },
          },
        },
      }).run()
      return { messageID, promptID }
    })
    const { messageID: message, promptID } = yield* seed(own.id)
    const { messageID: foreignMessage } = yield* seed(foreign.id)
    expect((yield* sessions.context(own.id)).map((item) => item.type)).toEqual(["compaction"])

    const calls: unknown[] = []
    const rows = [[{ value: "on demand" }]]
    let receive: (event: { data: unknown }) => void = () => {}
    yield* Effect.acquireRelease(Effect.sync(() => LoginomHost.connect({
      on: (_name, listener) => { receive = listener },
      start: () => {},
      postMessage: (request) => {
        calls.push(request)
        if (request && typeof request === "object" && "id" in request)
          receive({ data: { id: request.id, result: { rows } } })
      },
    })), () => Effect.sync(LoginomHost.disconnect))

    const call = (sessionID: string, messageID: string) => Effect.promise(async () => {
      const response = await routes.fetch(
        `http://opencode.local/api/rpc/loginom.node-output/sample?location[directory]=${encodeURIComponent(project)}`,
        { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ input: { sessionID, messageID, toolCallID, port: 0 } }) },
      )
      expect(response.status).toBe(200)
      return response.json()
    })
    expect(yield* call(own.id, message)).toEqual({ output: { kind: "available", rows } })
    const unavailable = { output: { kind: "unavailable", reason: "historical_only" } }
    expect(yield* call(other.id, message)).toEqual(unavailable)
    expect(yield* call(foreign.id, foreignMessage)).toEqual(unavailable)
    const summarize = (sessionID: string) => Effect.promise(() => routes.fetch(
      `http://opencode.local/api/rpc/loginom.appVerified/summary?location[directory]=${encodeURIComponent(project)}`,
      { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: { sessionID, promptID } }) },
    ))
    const summary = yield* summarize(own.id)
    expect({ status: summary.status, body: yield* Effect.promise(() => summary.json()) }).toMatchObject({
      status: 200,
      body: { output: { facts: [{ evidence: tableRead, source: { operationId: receipt.operationId, messageID: message, toolCallID } }] } },
    })
    const invalidSummary = yield* summarize("invalid-session")
    expect({ status: invalidSummary.status, body: yield* Effect.promise(() => invalidSummary.json()) }).toMatchObject({
      status: 400,
      body: { type: "rpc.invalid_input" },
    })
    expect(calls).toEqual([{ id: expect.any(String), method: "nodeOutput", input: {
      run: expect.any(String), session: own.id, receipt,
    } }])
  }),
)
