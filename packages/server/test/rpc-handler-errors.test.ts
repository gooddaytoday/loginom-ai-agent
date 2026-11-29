import { expect } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { Plugin } from "@opencode/core/plugin"
import { SdkPlugins } from "@opencode/core/plugin/sdk"
import { LocationServiceMap } from "@opencode/core/location-services"
import { Session } from "@opencode/core/session"
import { define } from "@opencode/plugin/effect/plugin"
import { Location } from "@opencode/schema/location"
import { Rpc } from "@opencode/schema/rpc"
import { AbsolutePath } from "@opencode/schema/schema"
import { WorkspaceID } from "@opencode/schema/workspace-id"
import { Context, Effect, Layer, Schema } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { createEmbeddedRoutes } from "../src/routes"
import { pluginsLoaded, serveRoutes } from "./fixture/routes"

const Broken = Rpc.define({
  id: "broken",
  methods: {
    handler: { input: Schema.String, output: Schema.String },
    schema: {
      input: Schema.String.check(
        Schema.makeFilter(() => {
          throw new Error("private schema detail")
        }),
      ),
      output: Schema.String,
    },
  },
  events: {},
})

it.live("a conversation-scoped RPC uses the workspace owning the conversation", () =>
  Effect.gen(function* () {
    const directory = AbsolutePath.make((yield* tmpdirScoped()).path)
    const foreign = AbsolutePath.make((yield* tmpdirScoped()).path)
    const workspaceID = WorkspaceID.create()
    const location = Location.Ref.make({ directory, workspaceID })
    const routes = yield* serveRoutes({ models: { fetch: false }, fs: { filewatcher: false } })
    const contract = Rpc.define({
      id: "scope-check",
      methods: { read: { input: Schema.Struct({}), output: Schema.NullOr(Schema.String) } },
      events: {},
    })
    const sdk = Context.get(routes.context, SdkPlugins.Service)
    yield* sdk.register(
      define({
        id: "scope-check-plugin",
        effect: (ctx) =>
          ctx.rpc
            .register(contract, { read: () => Effect.succeed(ctx.location.workspaceID ?? null) })
            .pipe(Effect.asVoid, Effect.orDie),
      }),
    )
    const sessions = Context.get(routes.context, Session.Service)
    const session = yield* sessions.create({ agent: Agent.ID.make("build"), location })
    yield* routes.pluginsLoaded(directory)
    const locations = Context.get(routes.context, LocationServiceMap.Service)
    yield* Plugin.awaitActivation.pipe(Effect.provide(locations.get(location)))

    const read = (project: string, sessionID?: string, workspace?: string) =>
      Effect.promise(async () => {
        const url = new URL("/api/rpc/scope-check/read", "http://opencode.local")
        url.searchParams.set("location[directory]", project)
        if (workspace) url.searchParams.set("location[workspaceID]", workspace)
        const headers = new Headers({ "content-type": "application/json" })
        if (sessionID) headers.set("x-opencode-session", sessionID)
        const response = await routes.fetch(url, { method: "POST", headers, body: JSON.stringify({ input: {} }) })
        return { status: response.status, body: await response.json() }
      })

    expect(yield* read(directory)).toEqual({ status: 200, body: { output: null } })
    expect(yield* read(directory, session.id)).toEqual({ status: 200, body: { output: workspaceID } })
    expect(yield* read(directory, session.id, workspaceID)).toEqual({ status: 200, body: { output: workspaceID } })
    expect(yield* read(directory, session.id, WorkspaceID.create())).toMatchObject({ status: 400 })
    expect(yield* read(foreign, session.id)).toMatchObject({ status: 400 })
  }),
)

for (const method of ["handler", "schema"] as const) {
  it.live(`returns HTTP 500 without exposing the ${method} defect`, () =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped()
      const context = yield* Layer.build(
        createEmbeddedRoutes({
          database: { path: ":memory:" },
          models: { fetch: false },
          config: { directory: directory.path, project: false, content: "{}" },
          fs: { filewatcher: false },
        }).pipe(Layer.provide(HttpServer.layerServices)),
      )
      const sdk = Context.get(context, SdkPlugins.Service)
      yield* sdk.register(
        define({
          id: "broken-rpc",
          effect: (ctx) =>
            ctx.rpc
              .register(Broken, {
                handler: () => Effect.die(new Error("private handler detail")),
                schema: Effect.succeed,
              })
              .pipe(Effect.asVoid, Effect.orDie),
        }),
      )
      const handler = Context.get(context, HttpRouter.HttpRouter)
        .asHttpEffect()
        .pipe(HttpEffect.toWebHandlerWith(context))
      yield* pluginsLoaded(context, directory.path)
      const url = new URL(`/api/rpc/broken/${method}`, "http://opencode.local")
      url.searchParams.set("location[directory]", directory.path)
      const response = yield* Effect.promise(() =>
        handler(
          new Request(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ input: "hello" }),
          }),
        ),
      )
      expect(response.status).toBe(500)
      expect(yield* Effect.promise(() => response.json())).toEqual({
        _tag: "RpcInternalError",
        type: "rpc.internal",
        message: "RPC call failed",
      })
    }),
  )
}
