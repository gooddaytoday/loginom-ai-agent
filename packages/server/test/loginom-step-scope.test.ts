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

it.live("checks step state only for a conversation in the caller's Location", () =>
  Effect.gen(function* () {
    const directory = AbsolutePath.make((yield* tmpdirScoped("loginom-step-project-")).path)
    const data = (yield* tmpdirScoped("loginom-step-host-")).path
    const host = scriptedHost()
    const calls: unknown[] = []
    const result = { state: "busy", retryAvailable: false }
    yield* Effect.acquireRelease(
      Effect.promise(() =>
        ServiceHost.start({
          data,
          connect: async () => ({
            ...(await host.connect()),
            request: async (method, input) => {
              if (method !== "checkStepState") return
              calls.push(input)
              return result
            },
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
    const own = yield* create(Location.Ref.make({ directory, workspaceID: WorkspaceID.create() }))
    const other = yield* create(Location.Ref.make({ directory, workspaceID: WorkspaceID.create() }))

    const operationId = "step-fixture"
    const request = (route: string, sessionID: string, headers?: Record<string, string>) =>
      Effect.promise(async () => {
        const response = await routes.fetch(`http://opencode.local${route}`, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify({ input: { sessionID, operationId } }),
        })
        return { status: response.status, body: await response.json() }
      })
    const sessionRoute = (caller: typeof own.id) =>
      `/api/experimental/rpc/session/${caller}/loginom.step/checkState`
    const invalid = { status: 400, body: { type: "invalid_session" } }
    expect(yield* request(sessionRoute(own.id), "ses_missing")).toMatchObject(invalid)
    expect(yield* request(sessionRoute(other.id), own.id)).toMatchObject(invalid)
    expect(calls).toEqual([])

    const success = { status: 200, body: { output: result } }
    expect(yield* request(sessionRoute(own.id), own.id)).toEqual(success)
    const query = new URLSearchParams({ "location[directory]": directory })
    expect(yield* request(`/api/rpc/loginom.step/checkState?${query}`, own.id, { "x-opencode-session": own.id }))
      .toEqual(success)
    expect(calls).toEqual([
      { sessionID: own.id, operationId },
      { sessionID: own.id, operationId },
    ])
  }),
)
