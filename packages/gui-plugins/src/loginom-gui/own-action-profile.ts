import { OwnActionsRpc, type OwnActionChange, type OwnActionInventory } from "@loginom-ai-agent/loginom-agent/own-actions"
import type { Plugin } from "@opencode/plugin/gui"
import { retry } from "@opencode/util/retry"
import { Schema } from "effect"
import { createMemo, createResource, onCleanup } from "solid-js"
import type definition from "./index"
import { catalogProfileService, profileDirectory } from "./profile-service"

const isStarting = Schema.is(Schema.Struct({ type: Schema.Literal("rpc.unavailable") }))

export function ownActionProfile(ctx: Parameters<Plugin.Setup<typeof definition>>[0]) {
  const source = createMemo(() => {
    const server = catalogProfileService(ctx)

    return server && { server, client: server.client }
  })

  type Target = NonNullable<ReturnType<typeof source>>

  type Snapshot = { target: Target; result: OwnActionInventory; legacy: "pending" | "imported" }

  const [inventory, { refetch }] = createResource<Snapshot | undefined, Target>(source, async (target, { value }) => {
    try {
      const request = await connection(target, ctx.signal)

      const result = await retry(() => request.rpc.list({}, request.options), {
        attempts: 8,
        delay: 100,
        maxDelay: 750,
        retryIf: (error) => !request.options.signal.aborted && isStarting(error),
      })

      const snapshot: Snapshot = { target, result, legacy: value?.target === target ? value.legacy : "pending" }

      if (!result.enabled || snapshot.legacy === "imported" || target !== source()) return snapshot

      // Older builds stored presets for the Desktop sidecar or the renderer's origin. A remote fallback has no owner key.
      const owner = ctx.desktop
        ? target.server.builtin
        : target.server.id === location.origin && target.server.url === location.origin

      if (!owner) return snapshot

      const legacy = ctx.stores.ownActions.value.actions

      if (!legacy.length) return snapshot

      request.options.signal.throwIfAborted()
      const imported = await request.rpc.change({ type: "import", actions: legacy }, request.options)

      return { target, result: imported, legacy: "imported" }
    } catch {
      return value?.target === target ? value : undefined
    }
  })

  const current = () => {
    if (inventory.state !== "ready" && inventory.state !== "refreshing") return
    const value = inventory.latest

    return value?.target === source() ? value?.result : undefined
  }

  // Refetch the profile when returning from another window that may have changed it.
  const refresh = () => void refetch()
  window.addEventListener("focus", refresh)
  onCleanup(() => window.removeEventListener("focus", refresh))

  async function connection(target: Target, cancellation: AbortSignal) {
    const signal = AbortSignal.any([ctx.signal, cancellation, AbortSignal.timeout(10_000)])
    const directory = await profileDirectory(target.server, signal)

    if (!directory || target !== source()) throw new Error("Action profile is unavailable")
    signal.throwIfAborted()

    return { rpc: target.client.rpc(OwnActionsRpc), options: { location: { directory }, signal } }
  }

  async function change(input: OwnActionChange, signal = ctx.signal) {
    const target = source()

    if (!target || !current()?.enabled) return false

    try {
      const request = await connection(target, signal)

      await request.rpc.change(input, request.options)

      if (target === source() && !ctx.signal.aborted) await refetch()

      return !signal.aborted && target === source()
    } catch {
      if (target === source() && !ctx.signal.aborted) refresh()

      return false
    }
  }

  return {
    enabled: () => current()?.enabled === true,
    serverID: () => (current()?.enabled ? source()?.server.id : undefined),
    loading: () => inventory.loading && current() === undefined,
    actions: () => {
      const state = current()

      return state?.enabled ? state.actions : []
    },
    change,
  }
}
