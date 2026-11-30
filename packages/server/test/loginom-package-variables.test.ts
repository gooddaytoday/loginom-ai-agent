import { copyFile, realpath } from "node:fs/promises"
import { join } from "node:path"
import { expect } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { Model } from "@opencode/core/model"
import { Provider } from "@opencode/core/provider"
import { Session } from "@opencode/core/session"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { WorkspaceID } from "@opencode/schema/workspace-id"
import { Context, Effect, Layer } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { createEmbeddedRoutes } from "../src/routes"
import { pluginsLoaded } from "./fixture/routes"

const fixture = new URL("../../../evals/tasks/node-evals/crosstable-local-variable-bindings/reference.lgp", import.meta.url)

it.live("routes the variables RPC only for sessions in the requested Location", Effect.gen(function* () {
  const temp = yield* tmpdirScoped("loginom-package-variables-")
  const directory = yield* Effect.promise(() => realpath(temp.path))
  yield* Effect.promise(() => copyFile(fixture, join(directory, "reference.lgp")))
  const context = yield* Layer.build(createEmbeddedRoutes({
    app: { channel: "dev", version: "test" },
    config: { directory, project: false, content: "{}", claude: false },
    database: { path: ":memory:" },
    models: { fetch: false, snapshot: false },
    fs: { filewatcher: false, fff: false },
  }).pipe(Layer.provide(HttpServer.layerServices)))
  yield* pluginsLoaded(context, directory)
  const location = Location.Ref.make({ directory: AbsolutePath.make(directory) })
  const sessions = Context.get(context, Session.Service)
  const session = yield* sessions.create({
    title: "Saved package variables",
    agent: Agent.ID.make("build"),
    model: { providerID: Provider.ID.make("test"), id: Model.ID.make("fixture") },
    location,
  })
  const handler = Context.get(context, HttpRouter.HttpRouter).asHttpEffect().pipe(HttpEffect.toWebHandlerWith(context))
  const call = (input: Record<string, string>, sessionID = session.id) => Effect.promise(async () => {
    const query = new URLSearchParams({ "location[directory]": directory })
    const response = await handler(new Request(`http://opencode.local/api/rpc/loginom.package-variables/variables?${query}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { sessionID, ...input } }),
    }))
    return { status: response.status, body: await response.json() }
  })
  expect(yield* call({ localPath: "reference.lgp" })).toMatchObject({
    status: 200,
    body: {
      output: {
        snapshot: {
          definitions: [],
          truncated: false,
          usages: [
            { name: "CaptionSeparator", scope: "control", nodeId: "43c6846e-3081-4be7-8bac-3092f35fbecb" },
            { name: "GroupLimit", scope: "control" },
            { name: "CategoryNames", scope: "control" },
          ],
        },
      },
    },
  })
  expect(yield* call({})).toEqual({
    status: 200,
    body: { output: { snapshot: null, reason: "server_snapshot_unavailable" } },
  })
  const foreign = yield* sessions.create({
    title: "Another workspace in the same directory",
    agent: Agent.ID.make("build"),
    model: { providerID: Provider.ID.make("test"), id: Model.ID.make("fixture") },
    location: Location.Ref.make({ directory: location.directory, workspaceID: WorkspaceID.create() }),
  })
  expect((yield* call({}, foreign.id)).body).toMatchObject({ type: "invalid_session" })
}), 30_000)
