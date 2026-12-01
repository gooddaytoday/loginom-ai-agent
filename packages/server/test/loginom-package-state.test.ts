import { expect } from "bun:test"
import { OpenCode } from "@opencode/client/promise"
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

    expect(calls).toEqual([
      { method: "package.state", input: { sessionID: own.id } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
      { method: "package.recheck", input: { sessionID: workspaceSession.id, packagePath: snapshot.path } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
    ])
  }),
)
