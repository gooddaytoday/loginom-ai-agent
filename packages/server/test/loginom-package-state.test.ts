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
import { withLoginomMetadata } from "../../loginom-runtime/client/lib/loginom-feed-metadata.mjs"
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
      targetId: "original",
    }
    let response: typeof PackageSnapshot.Type | null = snapshot
    const calls: unknown[] = []
    const admission = { runtimeId: "6aa3b87c-de7d-44d0-b71d-ad7e980ef09e", documentId: "document", startSequence: 11 }
    const evidence = [
      { kind: "saved", path: snapshot.path },
      { kind: "reopenedGraphRead", nodeCount: 2, scope: "activeWorkflow" },
    ]
    const verificationRequest = { kind: "save", original: true, ...admission }
    const receiptWindow = { ...admission, confirmedSequence: 12 }
    let activeSession: string | undefined
    const host = scriptedHost()
    yield* Effect.acquireRelease(
      Effect.promise(() =>
        ServiceHost.start({
          data,
          connect: async () => ({
            ...(await host.connect()),
            request: async (method, input) => {
              calls.push({ method, input })
              if (method === "package.inventory") {
                const { open, path, modified } = snapshot
                return [{ sessionID: activeSession, state: { open, path, modified, targetId: "original" } }]
              }
              if (method === "package.action") {
                if (!input || typeof input !== "object") return { status: "blocked" }
                if ("decision" in input && input.decision === "discard") return { status: "closed" }
                if ("sessionID" in input && input.sessionID === activeSession) {
                  const receipt = { operationId: "save-operation", state: "settled" as const, status: "SUCCEEDED" }
                  return withLoginomMetadata(
                    { status: "close" in input && input.close ? "closed" : "saved", lastSave: snapshot.lastSave },
                    {
                      receipt,
                      kind: "save",
                      evidence,
                      verificationRequest,
                      receiptWindow,
                    },
                  )
                }
                return { status: "not_attempted" }
              }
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
    const workspaceSession = yield* sessions.create({
      agent: Agent.ID.make("build"),
      location: workspace,
      title: "Workspace conversation",
    })
    const foreignWorkspaceSession = yield* create(otherWorkspace)
    const request = (method: "active" | "snapshot" | "save" | "close", input: unknown) =>
      Effect.promise(async () => {
        const location = new URLSearchParams({ "location[directory]": project })
        const response = await routes.fetch(
          `http://opencode.local/api/rpc/loginom.package-state/${method}?${location}`,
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
    expect(yield* request("save", { ...save, targetId: "original" })).toEqual({
      status: 200,
      body: { output: { status: "not_attempted" } },
    })

    const ownDiscard = { ...save, decision: "discard" }
    expect((yield* request("close", ownDiscard)).status).not.toBe(200)
    expect(yield* request("close", { ...ownDiscard, targetId: snapshot.targetId })).toEqual({
      status: 200,
      body: { output: { status: "closed" } },
    })
    expect((yield* sessions.get(own.id)).metadata).toMatchObject({
      loginom: { lastClose: { decision: "discard", sessionID: own.id } },
    })

    const locations = Context.get(routes.context, LocationServiceMap.Service)
    yield* Effect.gen(function* () {
      yield* Plugin.awaitActivation
      const rpc = yield* Rpc.Service
      const read = (sessionID: string) => rpc.call("loginom.package-state", "snapshot", { sessionID })
      expect(yield* read(workspaceSession.id)).toEqual(snapshot)
      expect(yield* read(foreignWorkspaceSession.id).pipe(Effect.flip)).toMatchObject({ type: "invalid_session" })
    }).pipe(Effect.provide(locations.get(workspace)))

    const lease = yield* Effect.promise(() => ServiceHost.acquire(workspaceSession.id))
    expect(lease).toBeDefined()
    activeSession = workspaceSession.id
    const active = yield* request("active", {})
    expect(active).toEqual({
      status: 200,
      body: {
        output: [
          {
            sessionID: workspaceSession.id,
            directory: project,
            workspaceID: workspace.workspaceID,
            title: workspaceSession.title,
            state: { open: true, path: snapshot.path, modified: true, targetId: "original" },
          },
        ],
      },
    })
    const target = { sessionID: workspaceSession.id, path: snapshot.path, targetId: "original" }
    const discard = { ...target, decision: "discard" }
    expect((yield* request("save", target)).body).toMatchObject({ type: "invalid_session" })
    expect((yield* request("close", discard)).body).toMatchObject({ type: "invalid_session" })
    const workspaceID = workspace.workspaceID
    expect((yield* request("close", { ...discard, workspaceID, targetId: undefined })).status).not.toBe(200)
    expect((yield* request("close", { ...discard, workspaceID: otherWorkspace.workspaceID })).body).toMatchObject({
      type: "invalid_session",
    })
    expect(yield* request("save", { ...target, workspaceID })).toEqual({
      status: 200,
      body: {
        output: {
          status: "saved",
          lastSave: snapshot.lastSave,
          metadata: {
            loginom: {
              v: 1,
              operationId: "save-operation",
              state: "settled",
              status: "SUCCEEDED",
              kind: "save",
              verificationRequest,
              receiptWindow,
              evidence,
            },
          },
        },
      },
    })
    expect(yield* request("close", { ...discard, workspaceID })).toEqual({
      status: 200,
      body: { output: { status: "closed" } },
    })
    expect(yield* request("close", { ...target, decision: "save", workspaceID })).toMatchObject({
      status: 200,
      body: { output: { status: "closed", lastSave: snapshot.lastSave } },
    })
    expect((yield* sessions.get(workspaceSession.id)).metadata).toMatchObject({
      loginom: { lastClose: { decision: "save", path: snapshot.path, sessionID: workspaceSession.id } },
    })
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
      await expect(
        client.rpc(packageStateRpc).snapshot({ sessionID: foreignWorkspaceSession.id }, requests),
      ).rejects.toMatchObject({ type: "rpc.invalid_input" })
      const wrongWorkspace = { ...requests, location: { directory, workspaceID: otherWorkspace.workspaceID } }
      await expect(client.rpc(packageStateRpc).snapshot(target, wrongWorkspace)).rejects.toMatchObject({
        type: "rpc.invalid_input",
      })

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
      { method: "package.action", input: { ...save, decision: "save", close: false, targetId: "original" } },
      { method: "package.action", input: { ...ownDiscard, close: true, targetId: snapshot.targetId } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
      { method: "package.inventory", input: [workspaceSession.id] },
      { method: "package.action", input: { ...target, decision: "save", close: false } },
      { method: "package.action", input: { ...discard, close: true } },
      { method: "package.action", input: { ...target, decision: "save", close: true } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
      { method: "package.recheck", input: { sessionID: workspaceSession.id, packagePath: snapshot.path } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
    ])
  }),
)
