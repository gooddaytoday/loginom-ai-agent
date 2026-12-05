import { expect } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Plugin } from "@opencode/core/plugin"
import { Rpc } from "@opencode/core/rpc"
import { Session } from "@opencode/core/session"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { WorkspaceID } from "@opencode/schema/workspace-id"
import { Context, Effect } from "effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { Focus } from "../../gui-plugins/src/loginom-gui/contract"
import { windowFeedback } from "../../gui-plugins/src/loginom-gui/window-placement"
import { Placement, requestWindow, windowTarget } from "../../gui-plugins/src/loginom-gui/window-request"
import { ServiceHost } from "../../loginom-agent/src/host"
import { scriptedHost } from "./fixture/loginom-dock-host"
import { serveRoutes } from "./fixture/routes"

it.live("shows and places only conversations in the requested Location", () =>
  Effect.gen(function* () {
    const directory = AbsolutePath.make((yield* tmpdirScoped("window-project-")).path)
    const foreignDirectory = AbsolutePath.make((yield* tmpdirScoped("window-other-")).path)
    const data = (yield* tmpdirScoped("window-host-")).path
    const location = Location.Ref.make({ directory })
    const workspace = Location.Ref.make({ directory, workspaceID: WorkspaceID.make("wrk_window") })
    const otherWorkspace = Location.Ref.make({ directory, workspaceID: WorkspaceID.make("wrk_other") })
    const foreign = Location.Ref.make({ directory: foreignDirectory })
    const bounds = { x: 1280, y: -100, width: 720, height: 900 }
    const identity = { generation: 7, openedAt: 123 }
    const calls: unknown[] = []
    const host = scriptedHost()
    yield* Effect.acquireRelease(
      Effect.promise(() =>
        ServiceHost.start({
          data,
          connect: async () => ({
            ...(await host.connect()),
            async request(method, input) {
              calls.push({ method, input })
              if (method === "window.openPackage") return "session-limit"
              return method === "window.place" ? "moved" : "starting"
            },
          }),
        }),
      ),
      () => Effect.promise(() => ServiceHost.close()),
    )
    const routes = yield* serveRoutes({
      app: { channel: "dev", version: "test" },
      database: { path: ":memory:" },
      config: { claude: false },
      models: { fetch: false, snapshot: false },
      fs: { filewatcher: false, fff: false },
    })
    yield* routes.pluginsLoaded(directory)
    const sessions = Context.get(routes.context, Session.Service)
    const create = (location: Location.Ref) => sessions.create({ agent: Agent.ID.make("build"), location })
    const own = yield* create(location)
    const scoped = yield* create(workspace)
    const outside = yield* create(foreign)
    const call = (method: "show" | "place", sessionID: string, target?: Location.Ref) =>
      Effect.promise(async () => {
        const url = new URL(`/api/rpc/loginom.window/${method}`, "http://opencode.local")
        url.searchParams.set("location[directory]", directory)
        const response = await routes.fetch(url.toString(), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ input: { sessionID, location: target, ...(method === "place" ? { bounds } : {}) } }),
        })
        return { status: response.status, body: await response.json() }
      })

    for (const method of ["place", "show"] as const) {
      expect((yield* call(method, own.id)).body).toMatchObject({ type: "rpc.invalid_input" })
      expect((yield* call(method, "ses_missing", location)).body).toMatchObject({ type: "invalid_session" })
      expect((yield* call(method, outside.id, location)).body).toMatchObject({ type: "invalid_session" })
      expect((yield* call(method, outside.id, foreign)).body).toMatchObject({ type: "invalid_session" })
      expect((yield* call(method, scoped.id, otherWorkspace)).body).toMatchObject({ type: "invalid_session" })
      expect((yield* call(method, own.id, workspace)).body).toMatchObject({ type: "invalid_session" })
      expect(yield* call(method, scoped.id, workspace)).toEqual({
        status: 200,
        body: { output: "workspace-unavailable" },
      })
    }

    const server = yield* Effect.acquireRelease(
      Effect.sync(() => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => routes.handler(request) })),
      (server) => Effect.promise(() => server.stop(true)),
    )
    yield* Effect.promise(async () => {
      const url = new URL(`/api/session/${scoped.id}`, server.url)
      url.searchParams.set("location[directory]", directory)
      const response = await fetch(url)
      expect(response.status).toBe(200)
      const { data } = await response.json()
      expect(data).toMatchObject({ id: scoped.id, location })
      expect(data.location.workspaceID).toBeUndefined()
      const target = windowTarget({ ...data, pending: false })
      if (!target) throw new Error("Desktop could not build a target for the loaded conversation")
      const endpoint = { id: "sidecar", url: server.url.href, headers: {}, sameMachine: true }
      const { signal } = new AbortController()
      expect(await requestWindow(endpoint, "place", { ...target, bounds }, Placement, signal)).toBe(
        "workspace-unavailable",
      )
      const focus = await requestWindow(endpoint, "show", { ...target, identity }, Focus, signal)
      expect(windowFeedback(focus ?? "manual", "layout-unavailable")).toEqual({ focus: "workspace-unavailable" })
      expect(await requestWindow(endpoint, "place", { sessionID: own.id, location, identity, bounds }, Placement, signal)).toBe("moved")
      expect(await requestWindow(endpoint, "show", { sessionID: own.id, location, identity }, Focus, signal)).toBe("starting")
    })

    expect(calls).toEqual([
      { method: "window.place", input: { sessionID: own.id, identity, bounds } },
      { method: "window.show", input: { sessionID: own.id, identity } },
    ])
    expect(yield* call("place", own.id, location)).toEqual({ status: 200, body: { output: "moved" } })
    expect(yield* call("show", own.id, location)).toEqual({ status: 200, body: { output: "starting" } })
    expect(calls).toEqual([
      { method: "window.place", input: { sessionID: own.id, identity, bounds } },
      { method: "window.show", input: { sessionID: own.id, identity } },
      { method: "window.place", input: { sessionID: own.id, bounds } },
      { method: "window.show", input: { sessionID: own.id } },
    ])
    const openPackage = (path: string, generation: number) => Effect.promise(async () => {
      const url = new URL("/api/rpc/loginom.window/openPackage", server.url)
      url.searchParams.set("location[directory]", directory)
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: { path, generation } }),
      })
      return { status: response.status, body: await response.json() }
    })
    const path = "/analyst/Копии агента/Продажи — правка агента.lgp"
    expect((yield* openPackage("/user/../other.lgp", 7)).body).toMatchObject({ type: "rpc.invalid_input" })
    expect((yield* openPackage(path, 0)).body).toMatchObject({ type: "rpc.invalid_input" })
    expect(yield* openPackage(path, 7)).toEqual({ status: 200, body: { output: "session-limit" } })
    expect(calls.slice(4)).toEqual([{ method: "window.openPackage", input: { path, generation: 7 } }])
    yield* Effect.promise(() => ServiceHost.close())
    expect(yield* call("show", own.id, location)).toEqual({ status: 200, body: { output: "no-window" } })
    expect(yield* openPackage(path, 7)).toEqual({ status: 200, body: { output: "unavailable" } })
  }),
)

it.live("lists only windows for existing conversations in the requested Location", () =>
  Effect.gen(function* () {
    const directory = AbsolutePath.make((yield* tmpdirScoped("window-list-project-")).path)
    const foreignDirectory = AbsolutePath.make((yield* tmpdirScoped("window-list-other-")).path)
    const data = (yield* tmpdirScoped("window-list-host-")).path
    const routes = yield* serveRoutes({
      app: { channel: "dev", version: "test" },
      database: { path: ":memory:" },
      config: { claude: false },
      models: { fetch: false, snapshot: false },
      fs: { filewatcher: false, fff: false },
    })
    const sessions = Context.get(routes.context, Session.Service)
    const workspace = Location.Ref.make({ directory, workspaceID: WorkspaceID.create() })
    const otherWorkspace = Location.Ref.make({ directory, workspaceID: WorkspaceID.create() })
    const create = (location: Location.Ref) => sessions.create({ agent: Agent.ID.make("build"), location })
    const row = (sessionID: string, name: string) => ({
      sessionID, generation: 1, openedAt: 123, state: "open",
      package: { name, path: `/user/${name}.lgp` },
    })
    const own = row((yield* create({ directory })).id, "own")
    const foreign = row((yield* create({ directory: foreignDirectory })).id, "other-folder")
    const scoped = row((yield* create(workspace)).id, "workspace")
    const otherScoped = row((yield* create(otherWorkspace)).id, "other-workspace")
    const rows = [own, foreign, scoped, otherScoped, row("ses_missing", "deleted"), row("invalid-id", "invalid")]
    const host = scriptedHost()
    yield* Effect.acquireRelease(
      Effect.promise(() => ServiceHost.start({
        data,
        connect: async () => ({
          ...await host.connect(),
          async request(method) {
            if (method === "windows.list") return rows
            throw Error("Unexpected Host request")
          },
        }),
      })),
      () => Effect.promise(() => ServiceHost.close()),
    )
    yield* routes.pluginsLoaded(directory)
    const list = (directory: AbsolutePath) => Effect.promise(async () => {
      const url = new URL("/api/rpc/loginom.windows/list", "http://opencode.local")
      url.searchParams.set("location[directory]", directory)
      const response = await routes.fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: {} }),
      })
      return { status: response.status, body: await response.json() }
    })
    expect(yield* list(directory)).toEqual({ status: 200, body: { output: [own] } })
    yield* routes.pluginsLoaded(foreignDirectory)
    expect(yield* list(foreignDirectory)).toEqual({ status: 200, body: { output: [foreign] } })

    const locations = Context.get(routes.context, LocationServiceMap.Service)
    yield* Effect.gen(function* () {
      yield* Plugin.awaitActivation
      const rpc = yield* Rpc.Service
      expect(yield* rpc.call("loginom.windows", "list", {})).toEqual([scoped])
    }).pipe(Effect.provide(locations.get(workspace)))
  }),
)
