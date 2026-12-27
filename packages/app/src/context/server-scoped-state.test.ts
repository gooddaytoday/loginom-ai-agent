import { describe, expect, test } from "bun:test"
import { createRoot, createSignal, onCleanup } from "solid-js"
import { createServerScopedStateCache } from "./server-scoped-state"
import { ServerConnection } from "./server"
import { ServerScope } from "@/utils/server-scope"

type FakeSdk = {
  id: string
  scope: ServerScope
  emit: (event: string) => void
  listen: (fn: (event: string) => void) => () => void
}

function makeFakeCtx(id: string, scope: ServerScope) {
  const listeners = new Set<(event: string) => void>()
  const sdk: FakeSdk = {
    id,
    scope,
    emit(event) {
      listeners.forEach((fn) => fn(event))
    },
    listen(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
  return { sdk }
}

describe("createServerScopedStateCache", () => {
  test("disposes and rebinds cached state when ensureServerCtx replaces sdk for the same server key", () => {
    const key = ServerConnection.Key.make("https://server.example.test")
    const scope = key as unknown as ServerScope
    const ctx1 = makeFakeCtx("sdk-1", scope)
    const ctx2 = makeFakeCtx("sdk-2", scope)
    const conn1: ServerConnection.Http = { type: "http", http: { url: key, username: "u1", password: "synthetic-1" } }
    const conn2: ServerConnection.Http = { type: "http", http: { url: key, username: "u2", password: "synthetic-2" } }

    const events: string[] = []
    const disposed: string[] = []
    const onDisposeCalls: string[] = []

    const finish = createRoot((dispose) => {
      const [servers, setServers] = createSignal<ServerConnection.Any[]>([conn1])
      const [activeCtx, setActiveCtx] = createSignal(ctx1)

      const cache = createServerScopedStateCache({
        name: "Test",
        servers,
        scope: (k) => k as unknown as ServerScope,
        ensureServerCtx: () => activeCtx(),
        create(ctx) {
          const unsub = ctx.sdk.listen((event) => events.push(`${ctx.sdk.id}:${event}`))
          onCleanup(() => {
            disposed.push(ctx.sdk.id)
            unsub()
          })
          return { sdkId: ctx.sdk.id }
        },
        onDispose(state) {
          onDisposeCalls.push(state.sdkId)
        },
      })

      expect(cache.ensure(key).sdkId).toBe("sdk-1")
      ctx1.sdk.emit("before")
      expect(events).toEqual(["sdk-1:before"])

      // Replace context for the same server key (credentials changed)
      setActiveCtx(ctx2)
      setServers([conn2])

      // Flush effect/ensure path
      expect(cache.ensure(key).sdkId).toBe("sdk-2")
      expect(disposed).toEqual(["sdk-1"])
      expect(onDisposeCalls).toEqual(["sdk-1"])

      ctx1.sdk.emit("stale")
      ctx2.sdk.emit("fresh")
      expect(events).toEqual(["sdk-1:before", "sdk-2:fresh"])

      dispose()
      expect(disposed).toEqual(["sdk-1", "sdk-2"])
      expect(onDisposeCalls).toEqual(["sdk-1", "sdk-2"])
      return true
    })

    expect(finish).toBe(true)
  })

  test("does not thrash cached state when two distinct server keys share the same scope", () => {
    const keyA = ServerConnection.Key.make("https://a.example.test")
    const keyB = ServerConnection.Key.make("https://b.example.test")
    const sharedScope = ServerScope.local
    const ctxA = makeFakeCtx("sdk-a", sharedScope)
    const ctxB = makeFakeCtx("sdk-b", sharedScope)
    const connA: ServerConnection.Http = { type: "http", http: { url: keyA } }
    const connB: ServerConnection.Http = { type: "http", http: { url: keyB } }
    const ctxByUrl = new Map([
      [keyA, ctxA],
      [keyB, ctxB],
    ])

    let creates = 0
    let disposes = 0

    createRoot((dispose) => {
      const [servers] = createSignal<ServerConnection.Any[]>([connA, connB])
      const cache = createServerScopedStateCache({
        name: "Test",
        servers,
        scope: () => sharedScope,
        ensureServerCtx: (conn) => ctxByUrl.get(ServerConnection.key(conn))!,
        create(ctx) {
          creates += 1
          onCleanup(() => {
            disposes += 1
          })
          return { sdkId: ctx.sdk.id }
        },
      })

      expect(cache.ensure(keyA).sdkId).toBe("sdk-a")
      expect(cache.ensure(keyB).sdkId).toBe("sdk-a")
      expect(creates).toBe(1)
      expect(disposes).toBe(0)
      dispose()
      expect(disposes).toBe(1)
    })
  })

  test("disposes state when cached key is removed and rebinds to remaining server in same scope", () => {
    const keyA = ServerConnection.Key.make("https://a.example.test")
    const keyB = ServerConnection.Key.make("https://b.example.test")
    const sharedScope = ServerScope.local
    const ctxA = makeFakeCtx("sdk-a", sharedScope)
    const ctxB = makeFakeCtx("sdk-b", sharedScope)
    const connA: ServerConnection.Http = { type: "http", http: { url: keyA } }
    const connB: ServerConnection.Http = { type: "http", http: { url: keyB } }
    const ctxByUrl = new Map([
      [keyA, ctxA],
      [keyB, ctxB],
    ])
    const disposed: string[] = []

    createRoot((dispose) => {
      const [servers, setServers] = createSignal<ServerConnection.Any[]>([connA, connB])
      const cache = createServerScopedStateCache({
        name: "Test",
        servers,
        scope: () => sharedScope,
        ensureServerCtx: (conn) => ctxByUrl.get(ServerConnection.key(conn))!,
        create(ctx) {
          onCleanup(() => disposed.push(ctx.sdk.id))
          return { sdkId: ctx.sdk.id }
        },
      })

      expect(cache.ensure(keyA).sdkId).toBe("sdk-a")
      setServers([connB])
      expect(cache.ensure(keyB).sdkId).toBe("sdk-b")
      expect(disposed).toEqual(["sdk-a"])
      dispose()
      expect(disposed).toEqual(["sdk-a", "sdk-b"])
    })
  })
})
