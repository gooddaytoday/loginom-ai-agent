import { Agent } from "@opencode/core/agent"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { Provider } from "@opencode/core/provider"
import { Session } from "@opencode/core/session"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { Context, Effect } from "effect"
import { tmpdirScoped } from "../../../core/test/fixture/tmpdir"
import { ServiceHost } from "../../../loginom-agent/src/host"
import { scriptedHost } from "./loginom-dock-host"
import { serveRoutes } from "./routes"

export const serveStepRpc = (reply?: (method: string, input: unknown) => unknown, busy?: () => unknown) =>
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
    const create = (location: Location.Ref, id?: Session.ID) =>
      Effect.gen(function* () {
        const session = yield* sessions.create({
          ...(id && { id }),
          agent: Agent.ID.make("build"),
          model: { providerID: Provider.ID.make("test"), id: Model.ID.make("fixture") },
          location,
        })
        yield* Plugin.awaitActivation.pipe(Effect.provide(locations.get(location)))
        return session
      })
    return { directory, create, host, routes }
  })
