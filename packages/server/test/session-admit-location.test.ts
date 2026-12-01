import fs from "fs/promises"
import { expect } from "bun:test"
import { App } from "@opencode/core/app"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { Watcher } from "@opencode/core/filesystem/watcher"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { ModelsDev } from "@opencode/core/models-dev"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionInbox } from "@opencode/core/session/inbox"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { Context, Deferred, Effect, Fiber, Layer, RcMap } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { tempGlobalLayer } from "../../core/test/fixture/global"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { createEmbeddedRoutes } from "../src/routes"

const embedded = Effect.gen(function* () {
  const replacements: LayerNode.Replacements = [
    Global.node.replace(tempGlobalLayer),
    Database.node.replace(Database.node),
    Bus.node.replace(Bus.node),
    App.node.replace(App.node),
    ModelsDev.node.replace(ModelsDev.configured({ fetch: false })),
    Watcher.node.replace(Watcher.configured({ enabled: false })),
    SessionExecution.node.replace(SessionExecution.noopLayer),
  ]
  const context = yield* Layer.build(
    createEmbeddedRoutes({}, replacements).pipe(Layer.provide(HttpServer.layerServices)),
  )
  const handler = Context.get(context, HttpRouter.HttpRouter)
    .asHttpEffect()
    .pipe(HttpEffect.toWebHandlerWith(context))
  const post = (route: string, body: unknown) =>
    Effect.promise(() =>
      handler(
        new Request(`http://opencode.local${route}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      ),
    )
  return { context, post }
})

it.live("admits synthetic messages and compaction requests without booting or requiring the session Location", () =>
  Effect.gen(function* () {
    const activeDir = yield* tmpdirScoped()
    const deletedDir = yield* tmpdirScoped()
    const activeLocation = LocationServiceMap.canonical(
      Location.Ref.make({ directory: AbsolutePath.make(activeDir.path) }),
    )
    const deletedLocation = LocationServiceMap.canonical(
      Location.Ref.make({ directory: AbsolutePath.make(deletedDir.path) }),
    )

    const { context, post } = yield* embedded
    const sessions = Context.get(context, Session.Service)
    const locations = Context.get(context, LocationServiceMap.Service)

    const coldSession = yield* sessions.create({ location: activeLocation, title: "cold" })
    const strandedSession = yield* sessions.create({ location: deletedLocation, title: "stranded" })

    // Remove the worktree directory after session creation to model a pruned worktree.
    yield* Effect.promise(() => fs.rm(deletedDir.path, { recursive: true, force: true }))
    expect(Array.from(yield* RcMap.keys(locations.rcMap))).toEqual([])

    const coldSynthetic = yield* post(`/api/session/${coldSession.id}/synthetic`, {
      text: "background notice",
      resume: false,
    })
    expect(coldSynthetic.status).toBe(200)
    expect(Array.from(yield* RcMap.keys(locations.rcMap))).toEqual([])

    const coldCompact = yield* post(`/api/session/${coldSession.id}/compact`, {})
    expect(coldCompact.status).toBe(200)
    expect(Array.from(yield* RcMap.keys(locations.rcMap))).toEqual([])

    const strandedSynthetic = yield* post(`/api/session/${strandedSession.id}/synthetic`, {
      text: "note on deleted worktree",
      resume: false,
    })
    expect(strandedSynthetic.status).toBe(200)

    const strandedCompact = yield* post(`/api/session/${strandedSession.id}/compact`, {})
    expect(strandedCompact.status).toBe(200)

    expect((yield* sessions.inbox(strandedSession.id)).map((item) => item.type)).toEqual(["synthetic", "compaction"])
  }),
)

it.live("returns a conflict when a synthetic input ID belongs to an existing prompt", () =>
  Effect.gen(function* () {
    const dir = yield* tmpdirScoped()
    const location = LocationServiceMap.canonical(Location.Ref.make({ directory: AbsolutePath.make(dir.path) }))
    const { context, post } = yield* embedded
    const sessions = Context.get(context, Session.Service)
    const session = yield* sessions.create({ location, title: "conflicting synthetic input" })
    const prompt = yield* sessions.prompt({ sessionID: session.id, text: "Original task", resume: false })

    const response = yield* post(`/api/session/${session.id}/synthetic`, {
      id: prompt.id,
      text: "Another task",
      resume: false,
    })

    expect(response.status).toBe(409)
    expect(yield* Effect.promise(() => response.json())).toMatchObject({ _tag: "ConflictError", resource: prompt.id })
    expect((yield* sessions.inbox(session.id)).map(({ id, type }) => ({ id, type }))).toEqual([
      { id: prompt.id, type: "user" },
    ])
  }),
)

it.live("rejects a delayed continuation if a new prompt is waiting or already in the conversation", () =>
  Effect.gen(function* () {
    const dir = yield* tmpdirScoped()
    const location = LocationServiceMap.canonical(Location.Ref.make({ directory: AbsolutePath.make(dir.path) }))
    const { context, post } = yield* embedded
    const sessions = Context.get(context, Session.Service)
    const db = Context.get(context, Database.Service).db
    const bus = Context.get(context, Bus.Service)
    const session = yield* sessions.create({ location, title: "guarded continuation" })
    const route = `/api/session/${session.id}/synthetic`
    const deliver = SessionInbox.promote(db, bus, session.id, "input")
    const original = yield* sessions.prompt({ sessionID: session.id, text: "Original task", resume: false })
    yield* deliver
    const continuation = { text: "Continue the original task", resume: true, ifLastInput: original.id }

    const release = yield* Deferred.make<void>()
    const delayed = yield* Deferred.await(release).pipe(Effect.andThen(post(route, continuation)), Effect.forkChild)
    const newer = yield* sessions.prompt({ sessionID: session.id, text: "New task", resume: false })

    const pending = yield* post(route, continuation)
    expect(pending.status).toBe(409)
    expect((yield* sessions.inbox(session.id)).map((item) => item.id)).toEqual([newer.id])

    yield* deliver
    yield* Deferred.succeed(release, undefined)
    const stale = yield* Fiber.join(delayed)
    expect(stale.status).toBe(409)
    expect(yield* Effect.promise(() => stale.json())).toMatchObject({ _tag: "ConflictError", resource: original.id })
    expect(yield* sessions.inbox(session.id)).toEqual([])

    const accepted = yield* post(route, { ...continuation, ifLastInput: newer.id })
    expect(accepted.status).toBe(200)
    expect((yield* sessions.inbox(session.id)).map((item) => item.type)).toEqual(["synthetic"])
  }),
)
