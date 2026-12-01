import { expect } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { Model } from "@opencode/core/model"
import { Provider } from "@opencode/core/provider"
import { Session } from "@opencode/core/session"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { WorkspaceID } from "@opencode/schema/workspace-id"
import { Context, Effect } from "effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { serveRoutes } from "./fixture/routes"

it.live("routes the variables RPC only for sessions in the requested Location", Effect.gen(function* () {
  const project = yield* tmpdirScoped("loginom-package-variables-scope-")
  const directory = AbsolutePath.make(project.path)
  const routes = yield* serveRoutes({
    app: { channel: "dev", version: "test" },
    config: { directory, project: false, content: "{}", claude: false },
    database: { path: ":memory:" },
    models: { fetch: false, snapshot: false },
    fs: { filewatcher: false, fff: false },
  })
  yield* routes.pluginsLoaded(directory)
  const sessions = Context.get(routes.context, Session.Service)
  const create = (location: Location.Ref) =>
    sessions.create({
      agent: Agent.ID.make("build"),
      model: { providerID: Provider.ID.make("test"), id: Model.ID.make("fixture") },
      location,
    })
  const own = yield* create(Location.Ref.make({ directory }))
  const foreign = yield* create(Location.Ref.make({ directory, workspaceID: WorkspaceID.create() }))
  const call = (sessionID: typeof own.id) => Effect.promise(async () => {
    const query = new URLSearchParams({ "location[directory]": directory })
    const response = await routes.fetch(`http://opencode.local/api/rpc/loginom.package-variables/variables?${query}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { sessionID } }),
    })
    return { status: response.status, body: await response.json() }
  })
  expect(yield* call(own.id)).toEqual({
    status: 200,
    body: { output: { snapshot: null, reason: "server_snapshot_unavailable" } },
  })
  expect(yield* call(foreign.id)).toMatchObject({ status: 400, body: { type: "invalid_session" } })
}), 30_000)
