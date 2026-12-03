import { expect } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { Provider } from "@opencode/core/provider"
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

const stepOperation = { operationId: "step-fixture" }
const invalidSession = { status: 400, body: { type: "invalid_session" } }
const directoryRoute = (directory: string, method: string) =>
  `/api/rpc/${method}?${new URLSearchParams({ "location[directory]": directory })}`

const setup = (reply?: (method: string, input: unknown) => unknown, busy?: () => unknown) =>
  Effect.gen(function* () {
    const directory = AbsolutePath.make((yield* tmpdirScoped("loginom-step-project-")).path)
    const data = (yield* tmpdirScoped("loginom-step-host-")).path
    const host = scriptedHost({ busy })
    yield* Effect.acquireRelease(
      Effect.promise(() =>
        ServiceHost.start({
          data,
          connect: async () => ({
            ...(await host.connect()),
            request: async (method, input) => reply?.(method, input),
          }),
        }),
      ),
      () => Effect.promise(() => ServiceHost.close()),
    )
    const routes = yield* serveRoutes({
      app: { channel: "dev", version: "test" },
      config: { directory, project: false, content: "{}", claude: false },
      database: { path: ":memory:" },
      models: { fetch: false, snapshot: false },
      fs: { filewatcher: false, fff: false },
    })
    const sessions = Context.get(routes.context, Session.Service)
    const locations = Context.get(routes.context, LocationServiceMap.Service)
    const create = (location: Location.Ref) =>
      Effect.gen(function* () {
        const session = yield* sessions.create({
          agent: Agent.ID.make("build"),
          model: { providerID: Provider.ID.make("test"), id: Model.ID.make("fixture") },
          location,
        })
        yield* Plugin.awaitActivation.pipe(Effect.provide(locations.get(location)))
        return session
      })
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

it.live("reports the saved diagnostic model only in the conversation's workspace", () =>
  Effect.gen(function* () {
    const { directory, create, request } = yield* setup()
    const own = yield* create(Location.Ref.make({ directory, workspaceID: WorkspaceID.create() }))
    const other = yield* create(Location.Ref.make({ directory, workspaceID: WorkspaceID.create() }))
    const input = { sessionID: own.id, check: false }
    expect(yield* request(`/api/experimental/rpc/session/${other.id}/loginom.diagnostics/status`, input))
      .toMatchObject({ status: 200, body: { output: { model: null } } })
    expect(yield* request(directoryRoute(directory, "loginom.diagnostics/status"), input, { "x-opencode-session": own.id }))
      .toMatchObject({ status: 200, body: { output: { model: { id: "test/fixture" } } } })
  }),
)
