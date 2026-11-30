import { expect } from "bun:test"
import { OpenCode } from "@opencode/client/promise"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Plugin } from "@opencode/core/plugin"
import { SdkPlugins } from "@opencode/core/plugin/sdk"
import { Session } from "@opencode/core/session"
import { define } from "@opencode/plugin/effect/plugin"
import { Agent } from "@opencode/schema/agent"
import { Location } from "@opencode/schema/location"
import { Rpc } from "@opencode/schema/rpc"
import { AbsolutePath } from "@opencode/schema/schema"
import { WorkspaceID } from "@opencode/schema/workspace-id"
import { Context, Effect, Layer, Schema } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { createEmbeddedRoutes } from "../src/routes"

const Journal = Rpc.define({
  id: "test.journal",
  methods: { turn: { input: Schema.Undefined, output: Schema.Struct({ files: Schema.Array(Schema.String) }) } },
  events: {},
})

it.live("routes a session RPC to the workspace that owns the session in a shared directory", () =>
  Effect.gen(function* () {
    const directory = AbsolutePath.make((yield* tmpdirScoped()).path)
    const local = Location.Ref.make({ directory })
    const workspace = Location.Ref.make({ directory, workspaceID: WorkspaceID.make("wrk_export") })
    const context = yield* Layer.build(
      createEmbeddedRoutes({
        database: { path: ":memory:" },
        models: { fetch: false },
        config: { directory, project: false, content: "{}" },
        fs: { filewatcher: false, fff: false },
      }).pipe(Layer.provide(HttpServer.layerServices)),
    )
    const sdk = Context.get(context, SdkPlugins.Service)
    yield* sdk.register(
      define({
        id: "scoped-receipts",
        effect: (ctx) =>
          ctx.rpc
            .register(Journal, {
              turn: () =>
                Effect.succeed({ files: ctx.location.workspaceID === workspace.workspaceID ? ["report.csv"] : [] }),
            })
            .pipe(Effect.asVoid, Effect.orDie),
      }),
    )
    const sessions = Context.get(context, Session.Service)
    const create = (location: Location.Ref) => sessions.create({ agent: Agent.ID.make("build"), location })
    const localSession = yield* create(local)
    const workspaceSession = yield* create(workspace)
    const locations = Context.get(context, LocationServiceMap.Service)
    yield* Plugin.awaitActivation.pipe(Effect.provide(locations.get(local)))
    yield* Plugin.awaitActivation.pipe(Effect.provide(locations.get(workspace)))
    const handler = Context.get(context, HttpRouter.HttpRouter)
      .asHttpEffect()
      .pipe(HttpEffect.toWebHandlerWith(context))
    const server = yield* Effect.acquireRelease(
      Effect.sync(() => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => handler(request) })),
      (server) => Effect.promise(() => server.stop(true)),
    )
    const client = OpenCode.make({ baseUrl: server.url.href })
    const rpc = { rpcID: Journal.id, method: "turn" }

    yield* Effect.promise(async () => {
      expect("callSession" in client.rpc).toBe(false)
      expect((await client.session.get({ sessionID: workspaceSession.id })).location).toEqual({ directory })
      expect(await client.rpc.call({ ...rpc, location: { directory } })).toEqual({ output: { files: [] } })
      expect(await client.experimental.rpc.callSession({ ...rpc, sessionID: localSession.id })).toEqual({
        output: { files: [] },
      })
      expect(await client.experimental.rpc.callSession({ ...rpc, sessionID: workspaceSession.id })).toEqual({
        output: { files: ["report.csv"] },
      })
      await expect(client.experimental.rpc.callSession({ ...rpc, sessionID: "ses_missing" })).rejects.toMatchObject({
        _tag: "SessionNotFoundError",
      })
    })
  }),
)
