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
      targetId: "original",
    }
    const calls: unknown[] = []
    const host = scriptedHost()
    yield* Effect.acquireRelease(
      Effect.promise(() => ServiceHost.start({
        data,
        connect: async () => ({
          ...await host.connect(),
          request: async (method, input) => {
            calls.push({ method, input })
            return method === "package.action" ? { status: "not_attempted" } : snapshot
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
    const request = (method: "snapshot" | "save" | "close", input: unknown) => Effect.promise(async () => {
      const response = await routes.fetch(
        `http://opencode.local/api/rpc/loginom.package-state/${method}?location[directory]=${encodeURIComponent(project)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ input }),
        },
      )
      return { status: response.status, body: await response.json() }
    })
    const call = (sessionID: string) => request("snapshot", { sessionID })
    expect(yield* call(own.id)).toEqual({ status: 200, body: { output: snapshot } })
    expect((yield* call(foreign.id)).body).toMatchObject({ type: "invalid_session" })
    expect((yield* call(workspaceSession.id)).body).toMatchObject({ type: "invalid_session" })
    expect((yield* call("ses_missing")).body).toMatchObject({ type: "invalid_session" })
    const save = { sessionID: own.id, path: snapshot.path }
    expect((yield* request("save", save)).status).not.toBe(200)
    expect(yield* request("save", { ...save, targetId: "original" }))
      .toEqual({ status: 200, body: { output: { status: "not_attempted" } } })

    const discard = { ...save, decision: "discard" }
    expect((yield* request("close", discard)).status).not.toBe(200)
    expect(yield* request("close", { ...discard, targetId: snapshot.targetId }))
      .toEqual({ status: 200, body: { output: { status: "not_attempted" } } })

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
      { method: "package.action", input: { ...save, decision: "save", close: false, targetId: "original" } },
      { method: "package.action", input: { ...discard, close: true, targetId: snapshot.targetId } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
    ])
  }),
)
