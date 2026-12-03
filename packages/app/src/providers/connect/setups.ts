import { builtinProviderSetupPlacement, type ProviderSetupPlacement } from "@opencode/gui-plugins/provider-setup"
import { BuiltinProviderSetup } from "@opencode/plugin/gui/builtin"
import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js"
import { usePluginHost } from "@/runtime/plugin/host"
import { useServerSDK } from "@/runtime/server/client"

export function useProviderSetups(directory: Accessor<string | undefined>) {
  const host = usePluginHost()
  const sdk = useServerSDK()
  const entries = () => host.list(BuiltinProviderSetup)
  const [placements, setPlacements] = createSignal<Partial<Record<string, ProviderSetupPlacement>>>({})

  createEffect(() => {
    const lifetime = new AbortController()
    const location = directory()
    setPlacements({})
    onCleanup(() => lifetime.abort())

    const client = () => sdk.api

    for (const entry of entries()) {
      const observe = builtinProviderSetupPlacement(entry.id)
      const report = (placement: ProviderSetupPlacement) => {
        if (!lifetime.signal.aborted) setPlacements((current) => ({ ...current, [entry.id]: placement }))
      }

      const pending = observe
        ? observe(client, location, lifetime.signal, report, sdk.event.listen)
        : entry.preferFirst?.(client, location, lifetime.signal, (first) => report(first ? "first" : "normal"), sdk.event.listen)
      void pending?.catch(() => undefined)
    }
  })

  return {
    entries,
    visible: () =>
      entries().filter((entry) => {
        const placement = placements()[entry.id] ?? (builtinProviderSetupPlacement(entry.id) ? "hidden" : "normal")
        return placement !== "hidden"
      }),
    first: (id: string) => placements()[id] === "first",
  }
}
