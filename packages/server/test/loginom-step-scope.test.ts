import { expect } from "bun:test"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { WorkspaceID } from "@opencode/schema/workspace-id"
import { Effect } from "effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { serveStepRpc } from "./fixture/loginom-step-rpc"

const stepOperation = { operationId: "step-fixture" }
const invalidSession = { status: 400, body: { type: "invalid_session" } }
const directoryRoute = (directory: string, method: string) =>
  `/api/rpc/${method}?${new URLSearchParams({ "location[directory]": directory })}`

const setup = (reply?: (method: string, input: unknown) => unknown, busy?: () => unknown) =>
  Effect.gen(function* () {
    const { directory, create, host, routes } = yield* serveStepRpc(reply, busy)
    const request = (route: string, input: unknown, headers?: Record<string, string>) =>
      Effect.promise(async () => {
        const response = await routes.fetch(`http://opencode.local${route}`, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify({ input }),
        })
        return { status: response.status, body: await response.json() }
      })
    return { directory, create, request, host }
  })

const recoveryChecks = [
  {
    route: "loginom.step/checkState",
    method: "checkStepState",
    input: stepOperation,
    output: { state: "busy", retryAvailable: false },
  },
  {
    route: "loginom.write-outcome/check",
    method: "loginom.write-outcome.check",
    input: stepOperation,
    output: { status: "applied", ...stepOperation },
  },
  {
    route: "loginom.write-outcome/accept",
    method: "loginom.write-outcome.accept",
    input: { writeID: "write-fixture" },
    output: { status: "resolved_by_user", writeID: "write-fixture", ...stepOperation },
  },
  {
    route: "loginom.write-outcome/clear",
    method: "loginom.write-outcome.clear",
    input: { writeID: "write-fixture" },
    output: { status: "resolved_by_user", clearedByUser: true, writeID: "write-fixture" },
  },
  {
    route: "loginom.write-outcome/checkBeforeContinue",
    method: "loginom.write-outcome.checkBeforeContinue",
    input: {},
    output: { ready: true },
  },
]

for (const check of recoveryChecks) {
  it.live(`${check.route} checks conversation ownership before calling Host`, () =>
    Effect.gen(function* () {
      const calls: unknown[] = []
      const { directory, create, request } = yield* setup((method, input) => {
        if (method !== check.method) return
        calls.push(input)
        return check.output
      })
      const workspaceID = WorkspaceID.create()
      const own = yield* create(Location.Ref.make({ directory, workspaceID }))
      const other = yield* create(Location.Ref.make({ directory, workspaceID: WorkspaceID.create() }))
      const otherDirectory = AbsolutePath.make((yield* tmpdirScoped("loginom-other-project-")).path)
      const outside = yield* create(Location.Ref.make({ directory: otherDirectory, workspaceID }))
      const local = yield* create(Location.Ref.make({ directory }))
      const sessionRoute = (caller: typeof own.id) => `/api/experimental/rpc/session/${caller}/${check.route}`
      const baseRoute = directoryRoute(directory, check.route)
      const input = (sessionID: string) => ({ sessionID, ...check.input })
      expect(yield* request(sessionRoute(own.id), input("ses_missing"))).toMatchObject(invalidSession)
      expect(yield* request(sessionRoute(other.id), input(own.id))).toMatchObject(invalidSession)
      expect(yield* request(sessionRoute(outside.id), input(own.id))).toMatchObject(invalidSession)
      expect(yield* request(baseRoute, input(own.id))).toMatchObject(invalidSession)
      expect(calls).toEqual([])

      const success = { status: 200, body: { output: check.output } }
      expect(yield* request(sessionRoute(own.id), input(own.id))).toEqual(success)
      expect(yield* request(baseRoute, input(own.id), { "x-opencode-session": own.id })).toEqual(success)
      expect(yield* request(baseRoute, input(local.id))).toEqual(success)
      expect(calls).toEqual([input(own.id), input(own.id), input(local.id)])
    }),
  )
}

it.live("keeps the active work invocation in its workspace", () =>
  Effect.gen(function* () {
    const busy = {
      version: 1,
      windowId: crypto.randomUUID(),
      operationId: "step-fixture",
      active: true,
      invocation: { turn: "turn-fixture", call: "call-fixture" },
    }
    const { directory, create, request, host } = yield* setup(undefined, () => busy)
    const own = yield* create(Location.Ref.make({ directory, workspaceID: WorkspaceID.create() }))
    const other = yield* create(Location.Ref.make({ directory, workspaceID: WorkspaceID.create() }))
    const input = { sessionID: own.id }
    expect(yield* request(`/api/experimental/rpc/session/${other.id}/loginom.work/busy`, input))
      .toMatchObject(invalidSession)
    expect(host.requests("busy")).toEqual([])
    expect(yield* request(directoryRoute(directory, "loginom.work/busy"), input, { "x-opencode-session": own.id }))
      .toEqual({ status: 200, body: { output: { busy } } })
    expect(host.requests("busy").map((request) => request.session)).toEqual([own.id])
  }),
)

it.live("checks diagnostic conversation ownership before reading or checking the Host profile", () =>
  Effect.gen(function* () {
    const calls: string[] = []
    const address = "https://loginom.test/"
    const { directory, create, request } = yield* setup((method) => {
      calls.push(method)
      if (method === "connection.status")
        return {
          revision: 1,
          generation: 1,
          url: address,
          username: "fixture",
          folder: "/fixture",
          hasPassword: false,
          state: "ready",
        }
      if (method === "connection.settings.check")
        return { validationId: "fixture", expiresAt: 0 }
    })
    const workspaceID = WorkspaceID.create()
    const own = yield* create(Location.Ref.make({ directory, workspaceID }))
    const other = yield* create(Location.Ref.make({ directory, workspaceID: WorkspaceID.create() }))
    const otherDirectory = AbsolutePath.make((yield* tmpdirScoped("loginom-other-project-")).path)
    const outside = yield* create(Location.Ref.make({ directory: otherDirectory, workspaceID }))
    yield* create(Location.Ref.make({ directory }))
    const sessionRoute = (caller: typeof own.id, method: string) =>
      `/api/experimental/rpc/session/${caller}/loginom.diagnostics/${method}`
    for (const { method, options } of [
      { method: "status", options: { check: true } },
      { method: "report", options: {} },
    ]) {
      expect(yield* request(sessionRoute(own.id, method), { ...options, sessionID: "ses_missing" }))
        .toMatchObject(invalidSession)
      expect(yield* request(sessionRoute(other.id, method), { ...options, sessionID: own.id }))
        .toMatchObject(invalidSession)
      expect(yield* request(sessionRoute(outside.id, method), { ...options, sessionID: own.id }))
        .toMatchObject(invalidSession)
    }
    expect(calls).toEqual([])

    const statusRoute = directoryRoute(directory, "loginom.diagnostics/status")
    const reportRoute = directoryRoute(directory, "loginom.diagnostics/report")
    const headers = { "x-opencode-session": own.id }
    expect(yield* request(statusRoute, { sessionID: own.id, check: true }, headers))
      .toMatchObject({ status: 200, body: { output: { model: { id: "test/fixture" }, loginom: "ready" } } })
    expect(yield* request(reportRoute, { sessionID: own.id }, headers))
      .toMatchObject({ status: 200, body: { output: expect.stringContaining('"model": "test/fixture"') } })
    expect(yield* request(statusRoute, { check: true }))
      .toMatchObject({ status: 200, body: { output: { address, loginom: "ready" } } })
    expect(yield* request(reportRoute, {}))
      .toMatchObject({ status: 200, body: { output: expect.stringContaining('"loginom": "https://loginom.test"') } })
    expect(calls).toEqual([
      "connection.status", "connection.settings.check", "connection.status",
      "connection.status", "connection.settings.check", "connection.status",
    ])
  }),
)
