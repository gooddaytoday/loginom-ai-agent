import { createEffect, createRoot, getOwner, onCleanup } from "solid-js"
import { ServerConnection } from "./server"
import type { ServerScope } from "@/utils/server-scope"

export function createServerScopedStateCache<Ctx extends { sdk: { scope: ServerScope } }, T>(input: {
  name: string
  servers: () => ServerConnection.Any[]
  scope: (key: ServerConnection.Key) => ServerScope
  ensureServerCtx: (conn: ServerConnection.Any) => Ctx
  create: (ctx: Ctx) => T
  onDispose?: (state: T) => void
}) {
  const owner = getOwner()
  const states = new Map<ServerScope, { key: ServerConnection.Key; sdk: Ctx["sdk"]; dispose: () => void; state: T }>()

  const disposeEntry = (scope: ServerScope, entry: { dispose: () => void; state: T }) => {
    entry.dispose()
    states.delete(scope)
    input.onDispose?.(entry.state)
  }

  const ensure = (key: ServerConnection.Key) => {
    const list = input.servers()
    const conn = list.find((item) => ServerConnection.key(item) === key)
    if (!conn) throw new Error(`${input.name} server not found: ${key}`)
    const ctx = input.ensureServerCtx(conn)
    const scope = ctx.sdk.scope
    const existing = states.get(scope)
    if (existing) {
      const existingConn = list.find((item) => ServerConnection.key(item) === existing.key)
      if (existingConn && input.ensureServerCtx(existingConn).sdk === existing.sdk) {
        return existing.state
      }
      disposeEntry(scope, existing)
    }
    const root = createRoot(
      (dispose) => ({
        key,
        sdk: ctx.sdk,
        dispose,
        state: input.create(ctx),
      }),
      owner ?? undefined,
    )
    states.set(scope, root)
    return root.state
  }

  createEffect(() => {
    input.servers().forEach((conn) => ensure(ServerConnection.key(conn)))
  })

  createEffect(() => {
    const list = input.servers()
    const keys = new Set(list.map(ServerConnection.key))
    states.forEach((value, scope) => {
      if (keys.has(value.key)) return
      disposeEntry(scope, value)
      const replacement = list.find((conn) => input.scope(ServerConnection.key(conn)) === scope)
      if (replacement) ensure(ServerConnection.key(replacement))
    })
  })

  onCleanup(() => {
    states.forEach((value, scope) => disposeEntry(scope, value))
  })

  return { ensure }
}
