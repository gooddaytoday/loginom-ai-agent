import { expect } from "bun:test"
import { randomUUID } from "node:crypto"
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
import { withLoginomMetadata } from "../../loginom-runtime/client/lib/loginom-feed-metadata.mjs"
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
      { kind: "savedFilePresence", fileExists: true },
      {
        kind: "savedFileRead", scope: "package", nodeCount: 2, workflowGuidMatch: true,
        file: { mtime: "2026-11-27T15:00:00.000Z", size: 1024, hash: "b".repeat(64) },
      },
      { kind: "reopenedGraphRead", nodeCount: 2, scope: "activeWorkflow" },
    ]
    const verificationRequest = { kind: "save", original: true, ...admission }
    const receiptWindow = { ...admission, confirmedSequence: 12 }
    let activeSession: string | undefined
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
              if (method === "package.inventory") {
                const { open, path, modified } = snapshot
                return [{ sessionID: activeSession, state: { open, path, modified, targetId: "original" } }]
              }
              if (method === "package.quit.prepare" || method === "package.quit.release") return true
              if (method === "package.action") {
                if (!input || typeof input !== "object") return { status: "blocked" }
                if ("decision" in input && input.decision === "save" && "sessionID" in input && input.sessionID === activeSession) {
                  const receipt = { operationId: "save-operation", state: "settled" as const, status: "SUCCEEDED" }
                  return withLoginomMetadata({ status: "close" in input && input.close ? "closed" : "saved", lastSave: snapshot.lastSave }, {
                    receipt, kind: "save", evidence, verificationRequest, receiptWindow,
                  })
                }
                if ("close" in input && input.close) return { status: "closed" }
                return { status: "not_attempted" }
              }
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
    const workspaceID = WorkspaceID.create()
    const workspace = Location.Ref.make({ directory, workspaceID })
    const otherWorkspace = Location.Ref.make({ directory, workspaceID: WorkspaceID.create() })
    const create = (location: Location.Ref) => sessions.create({ agent: Agent.ID.make("build"), location })
    const own = yield* create({ directory })
    const foreign = yield* create({ directory: AbsolutePath.make(otherProject) })
    const workspaceSession = yield* sessions.create({ agent: Agent.ID.make("build"), location: workspace, title: "Workspace conversation" })
    const foreignWorkspaceSession = yield* create(otherWorkspace)
    const call = (route: string, input: unknown) => Effect.promise(async () => {
      const response = await routes.fetch(`http://opencode.local${route}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input }),
      })
      return { status: response.status, body: await response.json() }
    })
    const directoryQuery = new URLSearchParams({ "location[directory]": project })
    const request = (method: keyof typeof packageStateRpc.methods, input: unknown) =>
      call(`/api/rpc/loginom.package-state/${method}?${directoryQuery}`, input)
    expect(yield* request("snapshot", { sessionID: own.id })).toEqual({ status: 200, body: { output: snapshot } })
    for (const id of [foreign.id, workspaceSession.id, "ses_missing"])
      expect((yield* request("snapshot", { sessionID: id })).body).toMatchObject({ type: "invalid_session" })
    const workspaceQuery = new URLSearchParams(directoryQuery)
    workspaceQuery.set("location[workspaceID]", workspaceID)
    expect((yield* call(`/api/rpc/loginom.package-state/snapshot?${workspaceQuery}`, { sessionID: workspaceSession.id })).body)
      .toMatchObject({ type: "invalid_session" })
    const save = { sessionID: own.id, path: snapshot.path }
    expect((yield* request("save", save)).status).not.toBe(200)
    expect(yield* request("save", { ...save, targetId: "original" }))
      .toEqual({ status: 200, body: { output: { status: "not_attempted" } } })

    // Without a target the Host decides: only a window with an unfinished step closes. Saving always names its window.
    expect((yield* request("close", { ...save, decision: "save" })).body).toMatchObject({ type: "rpc.invalid_input" })
    const ownDiscard = { ...save, decision: "discard" }
    expect((yield* request("close", ownDiscard)).status).toBe(200)
    expect(yield* request("close", { ...ownDiscard, targetId: snapshot.targetId })).toEqual({
      status: 200,
      body: { output: { status: "closed" } },
    })
    expect((yield* sessions.get(own.id)).metadata).toMatchObject({
      loginom: { lastClose: { decision: "discard", sessionID: own.id } },
    })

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

    const sessionRpc = `/api/experimental/rpc/session/${workspaceSession.id}/loginom.package-state/snapshot`
    expect(yield* call(sessionRpc, { sessionID: workspaceSession.id })).toEqual({ status: 200, body: { output: snapshot } })
    expect((yield* call(sessionRpc, { sessionID: foreignWorkspaceSession.id })).body).toMatchObject({ type: "invalid_session" })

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

    const lease = yield* Effect.promise(() => ServiceHost.acquire(workspaceSession.id))
    expect(lease).toBeDefined()
    activeSession = workspaceSession.id
    const active = yield* request("active", {})
    expect(active).toEqual({ status: 200, body: { output: [{
      sessionID: workspaceSession.id,
      directory: project,
      workspaceID: workspace.workspaceID,
      title: workspaceSession.title,
      state: { open: true, path: snapshot.path, modified: true, targetId: "original" },
    }] } })
    const target = { sessionID: workspaceSession.id, path: snapshot.path, targetId: "original" }
    const discard = { ...target, decision: "discard" }
    expect((yield* request("save", target)).body).toMatchObject({ type: "invalid_session" })
    expect((yield* request("close", discard)).body).toMatchObject({ type: "invalid_session" })
    expect((yield* request("close", { ...discard, workspaceID, targetId: "" })).body).toMatchObject({ type: "rpc.invalid_input" })
    expect((yield* request("close", { ...discard, workspaceID: otherWorkspace.workspaceID })).body).toMatchObject({ type: "invalid_session" })
    expect(yield* request("save", { ...target, workspaceID })).toEqual({ status: 200, body: { output: {
      status: "saved",
      lastSave: snapshot.lastSave,
      metadata: { loginom: {
        v: 1, operationId: "save-operation", state: "settled", status: "SUCCEEDED", kind: "save",
        verificationRequest, receiptWindow, evidence,
      } },
    } } })
    expect(yield* request("close", { ...discard, workspaceID })).toEqual({ status: 200, body: { output: { status: "closed" } } })

    expect(yield* request("close", { ...target, decision: "save", workspaceID })).toMatchObject({
      status: 200,
      body: { output: { status: "closed", lastSave: snapshot.lastSave } },
    })
    expect((yield* sessions.get(workspaceSession.id)).metadata).toMatchObject({
      loginom: { lastClose: { decision: "save", path: snapshot.path, sessionID: workspaceSession.id } },
    })
    const emptyWindow = { sessionID: own.id, path: null, decision: "clean", identity: { generation: 1, openedAt: 2 } }
    expect(yield* request("close", { ...emptyWindow, identity: { generation: 1 } }))
      .toMatchObject({ status: 400, body: { type: "rpc.invalid_input" } })
    expect(yield* request("close", emptyWindow)).toEqual({
      status: 200,
      body: { output: { status: "closed" } },
    })

    const attempt = randomUUID()
    const partial = { attempt, uncheckedSessions: [foreign.id] }
    expect(yield* request("prepareQuit", { ...partial, uncheckedSessions: [1] }))
      .toMatchObject({ status: 400, body: { type: "rpc.invalid_input" } })
    expect(yield* request("prepareQuit", partial)).toEqual({ status: 200, body: { output: true } })
    expect(yield* request("releaseQuit", { attempt })).toEqual({ status: 200, body: { output: true } })

    expect(calls.splice(0)).toEqual([
      { method: "package.state", input: { sessionID: own.id } },
      { method: "package.action", input: { ...save, decision: "save", close: false, targetId: "original" } },
      { method: "package.action", input: { ...ownDiscard, close: true, targetId: undefined } },
      { method: "package.action", input: { ...ownDiscard, close: true, targetId: snapshot.targetId } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
      { method: "package.recheck", input: { sessionID: workspaceSession.id, packagePath: snapshot.path } },
      { method: "package.state", input: { sessionID: workspaceSession.id } },
      { method: "package.inventory", input: [workspaceSession.id] },
      { method: "package.action", input: { ...target, decision: "save", close: false } },
      { method: "package.action", input: { ...discard, close: true } },
      { method: "package.action", input: { ...target, decision: "save", close: true } },
      { method: "package.action", input: { ...emptyWindow, close: true, targetId: undefined } },
      { method: "package.quit.prepare", input: partial },
      { method: "package.quit.release", input: attempt },
    ])

    const removed = yield* create(otherWorkspace)
    const ticketRequest = { sessionID: removed.id, path: snapshot.path, targetId: snapshot.targetId }
    expect((yield* request("prepareDiscard", ticketRequest)).body).toMatchObject({ type: "invalid_session" })
    const issued = yield* request("prepareDiscard", { ...ticketRequest, workspaceID: otherWorkspace.workspaceID })
    expect(issued).toEqual({ status: 200, body: { output: expect.any(String) } })
    const ticket = { ticket: issued.body.output }
    expect(yield* request("discardRemoved", ticket)).toEqual({ status: 200, body: { output: { status: "blocked" } } })
    expect(calls.splice(0)).toEqual([])

    const deletion = yield* Effect.promise(() => routes.fetch(`http://opencode.local/api/experimental/session/${removed.id}/tree`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmedSessionIDs: [removed.id] }),
    }))
    expect(deletion.status).toBe(204)
    yield* routes.pluginsLoaded(otherProject)
    const wrongDirectory = new URLSearchParams({ "location[directory]": otherProject })
    expect(yield* call(`/api/rpc/loginom.package-state/discardRemoved?${wrongDirectory}`, ticket))
      .toEqual({ status: 200, body: { output: { status: "blocked" } } })
    expect(yield* request("discardRemoved", ticket)).toEqual({ status: 200, body: { output: { status: "closed" } } })
    expect(yield* request("discardRemoved", ticket)).toEqual({ status: 200, body: { output: { status: "blocked" } } })
    expect(calls.splice(0)).toEqual([
      { method: "package.action", input: { ...ticketRequest, decision: "discard", close: true } },
    ])

    const clean = yield* create(otherWorkspace)
    const cleanTarget = { ...ticketRequest, sessionID: clean.id }
    const cleanIssued = yield* request("prepareDiscard", {
      ...cleanTarget,
      workspaceID: otherWorkspace.workspaceID,
      decision: "clean",
    })
    expect(cleanIssued).toEqual({ status: 200, body: { output: expect.any(String) } })
    const cleanTicket = { ticket: cleanIssued.body.output }
    expect(yield* request("discardRemoved", cleanTicket)).toEqual({ status: 200, body: { output: { status: "blocked" } } })
    expect(calls.splice(0)).toEqual([])
    const cleanDeletion = yield* Effect.promise(() => routes.fetch(`http://opencode.local/api/experimental/session/${clean.id}/tree`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmedSessionIDs: [clean.id] }),
    }))
    expect(cleanDeletion.status).toBe(204)
    expect(yield* request("discardRemoved", cleanTicket)).toEqual({ status: 200, body: { output: { status: "closed" } } })
    expect(calls.splice(0)).toEqual([
      { method: "package.action", input: { ...cleanTarget, decision: "clean", close: true } },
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
