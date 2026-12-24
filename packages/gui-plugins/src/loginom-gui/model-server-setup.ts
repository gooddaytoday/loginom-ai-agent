import type { OpenCodeClient, OpenCodeEvent } from "@opencode/client/promise"

export const modelServerSetupID = "loginom-own-model-server"

export type ProviderSetupPlacement = "first" | "normal" | "hidden"

/** Policy-backed placement for setup actions that require a verdict from the server. */
export function builtinProviderSetupPlacement(id: string) {
  return id === modelServerSetupID ? observeModelServerSetup : undefined
}

async function observeModelServerSetup(
  client: () => OpenCodeClient,
  directory: string | undefined,
  signal: AbortSignal,
  report: (placement: ProviderSetupPlacement) => void,
  listen: (handler: (event: OpenCodeEvent) => void) => VoidFunction,
) {
  const { ModelServerRpc } = await import("@loginom-ai-agent/loginom-host/model-server-rpc")
  if (signal.aborted) return

  let revision = 0

  const refresh = async () => {
    const requested = ++revision
    const result = await client().rpc(ModelServerRpc).catalogAvailable(
      {},
      {
        location: directory ? { directory } : undefined,
        signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
      },
    )

    if (!signal.aborted && requested === revision && result.ok)
      report(result.connectAllowed === false ? "hidden" : result.value ? "normal" : "first")
  }

  const unsubscribe = listen((event) => {
    // The setup RPC becomes reachable when the server activates the product plugin for the Location.
    const pluginUpdated =
      event.type === "plugin.updated" && (!directory || !event.location || event.location.directory === directory)

    if (
      pluginUpdated ||
      event.type === "server.connected" ||
      event.type === "config.updated" ||
      // The administrator's file changes with the network, and the providers reload then.
      event.type === "provider.updated" ||
      event.type === `rpc.${ModelServerRpc.id}.catalogAvailabilityChanged`
    )
      void refresh().catch(() => undefined)
  })

  signal.addEventListener("abort", unsubscribe, { once: true })
  await refresh()
}
