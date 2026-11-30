import { expect } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Plugin } from "@opencode/core/plugin"
import { PluginProduct } from "@opencode/core/plugin/product"
import { Rpc } from "@opencode/core/rpc"
import { Session } from "@opencode/core/session"
import { SessionInbox } from "@opencode/core/session/inbox"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { WorkspaceID } from "@opencode/schema/workspace-id"
import { Context, Effect } from "effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServiceHost } from "../../loginom-agent/src/host"
import { scriptedHost } from "./fixture/loginom-dock-host"
import { serveRoutes } from "./fixture/routes"

it.live("serves package state only for a conversation in the requested Location", () =>
  Effect.gen(function* () {
    const project = (yield* tmpdirScoped("package-state-project-")).path
    const otherProject = (yield* tmpdirScoped("package-state-other-")).path
    const data = (yield* tmpdirScoped("package-state-host-")).path
    const snapshot = {
      open: true,
      path: "/user/result.lgp",
      modified: true,
      modifiedDetectedAt: 200,
      lastSave: { path: "/user/result.lgp", confirmedAt: 100 },
      staleForSeconds: 3,
    }
    let current: Omit<typeof snapshot, "staleForSeconds"> & { staleForSeconds: number | null } = snapshot
    const calls: unknown[] = []
    const host = scriptedHost()
    yield* Effect.acquireRelease(
      Effect.promise(() => ServiceHost.start({
        data,
        connect: async () => ({
          ...await host.connect(),
          request: async (method, input) => {
            calls.push({ method, input })
            return current
          },
        }),
      })),
      () => Effect.promise(() => ServiceHost.close()),
    )
    const routes = yield* serveRoutes({
      app: { channel: "dev", version: "test" },
      database: { path: ":memory:" },
      config: { claude: false },
      models: { fetch: false, snapshot: false },
      fs: { filewatcher: false, fff: false },
    })
    yield* routes.pluginsLoaded(project)
    const sessions = Context.get(routes.context, Session.Service)
    const directory = AbsolutePath.make(project)
    const workspace = Location.Ref.make({ directory, workspaceID: WorkspaceID.create() })
    const otherWorkspace = Location.Ref.make({ directory, workspaceID: WorkspaceID.create() })
    const create = (location: Location.Ref) => sessions.create({ agent: Agent.ID.make("build"), location })
    const own = yield* create({ directory })
    const foreign = yield* create({ directory: AbsolutePath.make(otherProject) })
    const workspaceSession = yield* create(workspace)
    const foreignWorkspaceSession = yield* create(otherWorkspace)
    const call = (sessionID: string) => Effect.promise(async () => {
      const response = await routes.fetch(
        `http://opencode.local/api/rpc/loginom.package-state/snapshot?location[directory]=${encodeURIComponent(project)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ input: { sessionID } }),
        },
      )
      return { status: response.status, body: await response.json() }
    })
    expect(yield* call(own.id)).toEqual({ status: 200, body: { output: snapshot } })
    expect((yield* call(foreign.id)).body).toMatchObject({ type: "invalid_session" })
    expect((yield* call(workspaceSession.id)).body).toMatchObject({ type: "invalid_session" })
    expect((yield* call("ses_missing")).body).toMatchObject({ type: "invalid_session" })

    const locations = Context.get(routes.context, LocationServiceMap.Service)
    yield* Effect.gen(function* () {
      yield* Plugin.awaitActivation
      const rpc = yield* Rpc.Service
      const read = (sessionID: string) => rpc.call("loginom.package-state", "snapshot", { sessionID })
      expect(yield* read(workspaceSession.id)).toEqual(snapshot)
      expect(yield* read(foreignWorkspaceSession.id).pipe(Effect.flip)).toMatchObject({ type: "invalid_session" })
    }).pipe(Effect.provide(locations.get(workspace)))

    expect(calls).toEqual([
      { method: "package.state", input: { sessionID: own.id } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
    ])

    const database = Context.get(routes.context, Database.Service).db
    const bus = Context.get(routes.context, Bus.Service)
    const metadata = {
      comments: [{
        type: "note",
        origin: "loginom-gui",
        data: JSON.stringify({ source: { sessionID: own.id }, node: { path: snapshot.path } }),
      }],
    }

    // Use real HTTP editing, the registered Location RPC from LAB-2182, and the same promotion as the runner.
    // The test drives promotion directly so it never starts a model or opens a real Loginom session.
    const saveAndDeliver = Effect.fnUntraced(function* () {
      const queued = yield* sessions.prompt({ sessionID: own.id, text: "Before edit", delivery: "queue", resume: false })
      const edited = yield* Effect.promise(() =>
        routes.fetch(`http://opencode.local/api/session/${own.id}/inbox/${queued.id}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: "Edited node question", metadata }),
        }),
      )

      expect(edited.status).toBe(204)
      expect(yield* sessions.inbox(own.id)).toMatchObject([
        { id: queued.id, delivery: "queue", payload: { text: "Edited node question", metadata } },
      ])

      const rpc = yield* Rpc.Service
      const count = yield* SessionInbox.promote(database, bus, own.id, "input", (value) =>
        PluginProduct.checkPromptDelivery(rpc, own.id, value),
      )
      const messages = yield* sessions.messages({ sessionID: own.id })
      const delivered = messages.find((message) => message.id === queued.id)

      expect(yield* sessions.inbox(own.id)).toEqual([])
      return { id: queued.id, count, delivered }
    })

    yield* Effect.gen(function* () {
      yield* Plugin.awaitActivation

      const rejected = yield* saveAndDeliver()

      expect(rejected).toMatchObject({ count: 0, delivered: undefined })

      current = { ...snapshot, staleForSeconds: null }
      const accepted = yield* saveAndDeliver()

      expect(accepted).toMatchObject({
        count: 1,
        delivered: { id: accepted.id, type: "user", text: "Edited node question", metadata },
      })
    }).pipe(Effect.provide(locations.get(Location.Ref.make({ directory }))))

    expect(calls.slice(2)).toEqual([
      { method: "package.state", input: { sessionID: own.id } },
      { method: "package.state", input: { sessionID: own.id } },
    ])
  }),
)
