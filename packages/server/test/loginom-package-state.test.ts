import { expect } from "bun:test"
import { OpenCode } from "@opencode/client/promise"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Plugin } from "@opencode/core/plugin"
import { PluginProduct } from "@opencode/core/plugin/product"
import { Rpc } from "@opencode/core/rpc"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionInbox } from "@opencode/core/session/inbox"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { WorkspaceID } from "@opencode/schema/workspace-id"
import { Context, Effect, Layer } from "effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServiceHost } from "../../loginom-agent/src/host"
import { packageAccessRpc } from "../../loginom-agent/src/package-access"
import { PackageSnapshot, packageStateRpc } from "../../loginom-agent/src/package-state-contract"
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
    let response: typeof PackageSnapshot.Type | null = snapshot
    const calls: unknown[] = []
    const wakes: string[] = []
    const host = scriptedHost()
    yield* Effect.acquireRelease(
      Effect.promise(() =>
        ServiceHost.start({
          data,
          connect: async () => ({
            ...(await host.connect()),
            request: async (method, input) => {
              calls.push({ method, input })
              if (method === "package.recheck")
                return { packagePath: snapshot.path, kind: "read_only", lockMarker: "unknown" }
              return response
            },
          }),
        }),
      ),
      () => Effect.promise(() => ServiceHost.close()),
    )
    const execution = Layer.effect(
      SessionExecution.Service,
      Effect.map(SessionExecution.Service, (service) => ({
        ...service,
        wake: (id) => Effect.sync(() => void wakes.push(id)),
      })),
    ).pipe(Layer.provide(SessionExecution.noopLayer))
    const routes = yield* serveRoutes(
      {
        app: { channel: "dev", version: "test" },
        database: { path: ":memory:" },
        config: { claude: false },
        models: { fetch: false, snapshot: false },
        fs: { filewatcher: false, fff: false },
      },
      [SessionExecution.node.replace(execution)],
    )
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
    const call = (route: string, sessionID: string) =>
      Effect.promise(async () => {
        const response = await routes.fetch(`http://opencode.local${route}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ input: { sessionID } }),
        })
        return { status: response.status, body: await response.json() }
      })
    const method = "loginom.package-state/snapshot"
    const directoryRpc = `/api/rpc/${method}?location[directory]=${encodeURIComponent(project)}`
    expect(yield* call(directoryRpc, own.id)).toEqual({ status: 200, body: { output: snapshot } })
    for (const id of [foreign.id, workspaceSession.id, "ses_missing"])
      expect((yield* call(directoryRpc, id)).body).toMatchObject({ type: "invalid_session" })
    expect(
      (yield* call(`${directoryRpc}&location[workspaceID]=${workspace.workspaceID}`, workspaceSession.id)).body,
    ).toMatchObject({ type: "invalid_session" })

    const publicSession = yield* Effect.promise(async () => {
      const response = await routes.fetch(`http://opencode.local/api/session/${workspaceSession.id}`)
      expect(response.status).toBe(200)
      return response.json()
    })
    expect(publicSession).toEqual({ data: expect.objectContaining({ location: { directory } }) })

    const locations = Context.get(routes.context, LocationServiceMap.Service)
    yield* Effect.gen(function* () {
      yield* Plugin.awaitActivation
      const rpc = yield* Rpc.Service
      const read = (sessionID: string) => rpc.call("loginom.package-state", "snapshot", { sessionID })
      expect(yield* read(workspaceSession.id)).toEqual(snapshot)
      expect(yield* read(foreignWorkspaceSession.id).pipe(Effect.flip)).toMatchObject({ type: "invalid_session" })
    }).pipe(Effect.provide(locations.get(workspace)))

    const sessionRpc = `/api/experimental/rpc/session/${workspaceSession.id}/${method}`
    expect(yield* call(sessionRpc, workspaceSession.id)).toEqual({ status: 200, body: { output: snapshot } })
    expect((yield* call(sessionRpc, foreignWorkspaceSession.id)).body).toMatchObject({ type: "invalid_session" })

    const server = yield* Effect.acquireRelease(
      Effect.sync(() => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => routes.handler(request) })),
      (server) => Effect.promise(() => server.stop(true)),
    )
    yield* Effect.promise(async () => {
      const client = OpenCode.make({ baseUrl: server.url.href })
      const requests = { location: { directory }, headers: { "x-opencode-session": workspaceSession.id } }
      const target = { sessionID: workspaceSession.id }
      const read = () => client.rpc(packageStateRpc).snapshot(target, requests)
      expect(await read()).toEqual(snapshot)
      await expect(client.rpc(packageStateRpc).snapshot({ sessionID: foreignWorkspaceSession.id }, requests))
        .rejects.toMatchObject({ type: "rpc.invalid_input" })
      const wrongWorkspace = { ...requests, location: { directory, workspaceID: otherWorkspace.workspaceID } }
      await expect(client.rpc(packageStateRpc).snapshot(target, wrongWorkspace))
        .rejects.toMatchObject({ type: "rpc.invalid_input" })

      response = {
        ...snapshot,
        modified: false,
        modifiedDetectedAt: null,
        lastSave: { path: snapshot.path, confirmedAt: 300 },
        staleForSeconds: null,
      }
      expect(await read()).toEqual(response)
      expect(await client.rpc(packageAccessRpc).recheck({ ...target, packagePath: snapshot.path }, requests)).toEqual({
        packagePath: snapshot.path,
        kind: "read_only",
        lockMarker: "unknown",
      })

      response = null
      expect(await read()).toEqual({
        open: null,
        path: null,
        modified: null,
        modifiedDetectedAt: null,
        lastSave: null,
        staleForSeconds: null,
      })
    })

    expect(calls.splice(0)).toEqual([
      { method: "package.state", input: { sessionID: own.id } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
      { method: "package.recheck", input: { sessionID: workspaceSession.id, packagePath: snapshot.path } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
    ])

    response = snapshot

    const database = Context.get(routes.context, Database.Service).db
    const bus = Context.get(routes.context, Bus.Service)
    const metadata = {
      comments: [
        {
          type: "note",
          origin: "loginom-gui",
          data: JSON.stringify({ source: { sessionID: own.id }, node: { path: snapshot.path } }),
        },
      ],
    }

    const promote = (delivery: "input" | "steer") =>
      Effect.flatMap(Rpc.Service, (rpc) =>
        SessionInbox.promote(database, bus, own.id, delivery, (value) =>
          PluginProduct.checkPromptDelivery(rpc, own.id, value),
        ),
      )

    // Use real HTTP editing, the registered Location RPC from LAB-2182, and the same promotion as the runner.
    // The test drives promotion directly so it never starts a model or opens a real Loginom session.
    const saveAndDeliver = Effect.fnUntraced(function* (delivery?: "steer") {
      const queued = yield* sessions.prompt({
        sessionID: own.id,
        text: "Before edit",
        delivery: "queue",
        resume: false,
      })
      const edited = yield* Effect.promise(() =>
        routes.fetch(`http://opencode.local/api/session/${own.id}/inbox/${queued.id}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: "Edited node question", metadata, delivery }),
        }),
      )

      expect(edited.status).toBe(204)
      expect(yield* sessions.inbox(own.id)).toMatchObject([
        { id: queued.id, delivery: delivery ?? "queue", payload: { text: "Edited node question", metadata } },
      ])

      const count = yield* promote(delivery ?? "input")
      const messages = yield* sessions.messages({ sessionID: own.id })
      const delivered = messages.find((message) => message.id === queued.id)

      expect(yield* sessions.inbox(own.id)).toEqual([])
      return { id: queued.id, count, delivered }
    })

    yield* Effect.gen(function* () {
      yield* Plugin.awaitActivation

      const rejected = yield* saveAndDeliver()

      expect(rejected).toMatchObject({ count: 0, delivered: undefined })

      response = { ...snapshot, staleForSeconds: null }
      expect(wakes).toEqual([])
      const accepted = yield* saveAndDeliver("steer")

      expect(accepted).toMatchObject({
        count: 1,
        delivered: { id: accepted.id, type: "user", text: "Edited node question", metadata },
      })
      expect(wakes).toEqual([own.id])

      const text = "First node question"
      const submitted = yield* Effect.promise(() =>
        routes.fetch(`http://opencode.local/api/session/${own.id}/prompt`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text, metadata, delivery: "queue", resume: false }),
        }),
      )
      expect(submitted.status).toBe(200)
      const pending = yield* sessions.inbox(own.id)
      expect(pending).toMatchObject([{ delivery: "queue", payload: { text, metadata } }])

      response = { ...snapshot, path: "/user/other.lgp", staleForSeconds: null }
      expect(yield* promote("input")).toBe(0)
      expect(yield* sessions.inbox(own.id)).toEqual([])
      const messages = yield* sessions.messages({ sessionID: own.id })
      expect(messages.some((message) => message.id === pending[0].id)).toBe(false)
    }).pipe(Effect.provide(locations.get(Location.Ref.make({ directory }))))

    expect(calls).toEqual([
      { method: "package.state", input: { sessionID: own.id } },
      { method: "package.state", input: { sessionID: own.id } },
      { method: "package.state", input: { sessionID: own.id } },
    ])
  }),
)
