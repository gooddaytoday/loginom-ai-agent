import { BuiltinProviderSetup, type ProviderSetupPlacement } from "@opencode/plugin/gui/builtin"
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

    for (const entry of entries()) {
      void entry
        .placement?.(
          () => sdk.api,
          location,
          lifetime.signal,
          (placement) => {
            if (!lifetime.signal.aborted) setPlacements((current) => ({ ...current, [entry.id]: placement }))
          },
          sdk.event.listen,
        )
        .catch(() => undefined)
    }
  })

  return {
    entries,
    visible: () => entries().filter((entry) => !entry.placement || (placements()[entry.id] ?? "hidden") !== "hidden"),
    first: (id: string) => placements()[id] === "first",
  }
}
