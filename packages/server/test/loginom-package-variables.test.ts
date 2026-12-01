import { copyFile, readFile, realpath } from "node:fs/promises"
import { join } from "node:path"
import { expect } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { Model } from "@opencode/core/model"
import { Provider } from "@opencode/core/provider"
import { Session } from "@opencode/core/session"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { Context, Effect, Layer } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServiceHost } from "../../loginom-agent/src/host"
import { extractPackageVariables } from "../../loginom-host/src/package-docs/extract"
import { createEmbeddedRoutes } from "../src/routes"
import { scriptedHost } from "./fixture/loginom-dock-host"
import { pluginsLoaded } from "./fixture/routes"

const fixture = new URL("../../../evals/tasks/node-evals/crosstable-local-variable-bindings/reference.lgp", import.meta.url)

it.live("routes local variables, stored variables and the real schema RPC in the same Location", Effect.gen(function* () {
  const temp = yield* tmpdirScoped("loginom-package-variables-")
  const directory = yield* Effect.promise(() => realpath(temp.path))
  yield* Effect.promise(() => copyFile(fixture, join(directory, "reference.lgp")))
  const savedVariables = yield* Effect.promise(async () => extractPackageVariables(await readFile(fixture)))
  const storedReads: unknown[] = []
  const schemaRequests: unknown[] = []
  const schema = {
    source: "window",
    observed_at: "2026-11-30T00:00:00.000Z",
    scope: "active_workflow",
    complete: false,
    limitations: ["active_workflow_only", "no_submodels", "no_node_settings"],
    package: { name: "Fixture package" },
    workflow: { document_id: "document", workflow_id: "workflow", navigation_path: [], nodes: [], links: [] },
  }
  let generation = 7
  let replaceConnectionDuringRead = false
  const host = scriptedHost()
  yield* Effect.acquireRelease(
    Effect.promise(() => ServiceHost.start({
      data: join(temp.path, "profile"),
      connect: async () => ({
        ...await host.connect(),
        request: async (method, input) => {
          if (method === "connection.status") return { url: "https://loginom.test/", generation, state: "ready" }
          if (method === "package.schema") {
            schemaRequests.push(input)
            return { ...schema, generation }
          }
          if (method === "packages.schema") return { source: "saved", scope: "package" }
          expect(method).toBe("packages.variables")
          storedReads.push(input)
          if (replaceConnectionDuringRead) generation++
          return savedVariables
        },
      }),
    })),
    () => Effect.promise(() => ServiceHost.close()),
  )
  const context = yield* Layer.build(createEmbeddedRoutes({
    app: { channel: "dev", version: "test" },
    config: { directory, project: false, content: "{}", claude: false },
    database: { path: ":memory:" },
    models: { fetch: false, snapshot: false },
    fs: { filewatcher: false, fff: false },
  }).pipe(Layer.provide(HttpServer.layerServices)))
  yield* pluginsLoaded(context, directory)
  const location = Location.Ref.make({ directory: AbsolutePath.make(directory) })
  const session = yield* Context.get(context, Session.Service).create({
    title: "Saved package variables",
    agent: Agent.ID.make("build"),
    model: { providerID: Provider.ID.make("test"), id: Model.ID.make("fixture") },
    location,
  })
  const handler = Context.get(context, HttpRouter.HttpRouter).asHttpEffect().pipe(HttpEffect.toWebHandlerWith(context))
  const call = (method: string, input: Record<string, unknown>, status = 200) => Effect.promise(async () => {
    const query = new URLSearchParams({ "location[directory]": directory })
    const response = await handler(new Request(`http://opencode.local/api/rpc/${method}?${query}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input }),
    }))
    expect(response.status).toBe(status)
    return response.json()
  })
  const sessionID = session.id
  expect(yield* call("loginom.package/schema", { sessionID, source: "window" }))
    .toEqual({ output: { snapshot: { ...schema, generation: 7 } } })
  const local = yield* call("loginom.package-variables/variables", { sessionID, localPath: "reference.lgp" })
  expect(local).toMatchObject({
    output: { snapshot: { definitions: [], truncated: false, usages: [
      { name: "CaptionSeparator", scope: "control", nodeId: "43c6846e-3081-4be7-8bac-3092f35fbecb" },
      { name: "GroupLimit", scope: "control" },
      { name: "CategoryNames", scope: "control" },
    ] } },
  })
  expect(yield* call("loginom.package-variables/variables", { sessionID }))
    .toEqual({ output: { snapshot: null, reason: "server_snapshot_unavailable" } })
  const selection = { path: "/common/reference.lgp", generation: 7 }
  expect(yield* call("loginom.package/storedSchema", selection))
    .toMatchObject({ output: { snapshot: { source: "saved", scope: "package" } } })
  expect(yield* call("loginom.package-variables/stored", { ...selection, generation: 6 }, 400))
    .toMatchObject({ type: "unreadable_package" })
  expect(yield* call("loginom.package-variables/stored", { ...selection, path: "/common/../reference.lgp" }, 400))
    .toMatchObject({ type: "rpc.invalid_input" })
  expect(yield* call("loginom.package-variables/stored", selection)).toEqual(local)
  expect(storedReads).toEqual([selection])
  replaceConnectionDuringRead = true
  const stale = yield* call("loginom.package-variables/stored", selection, 400)
  expect(stale).toMatchObject({ type: "unreadable_package" })
  expect(stale).not.toHaveProperty("output")
  expect(storedReads).toEqual([selection, selection])
  expect(yield* call("loginom.package/schema", { sessionID, source: "window" }))
    .toEqual({ output: { snapshot: { ...schema, generation: 8 } } })
  expect(schemaRequests).toEqual([{ sessionID }, { sessionID }])
}), 30_000)
