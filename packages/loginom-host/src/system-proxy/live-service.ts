import type { ProxyStatus } from "../network-settings-rpc"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import { desktopServiceProxy } from "./desktop-service"
import { serviceProxySourceKey, serviceProxyStatus } from "./service-status"

type Snapshot = Awaited<ReturnType<NetworkMode.Live["snapshot"]>>
type Route = { environment: NodeJS.ProcessEnv; status: ProxyStatus }

export function liveServiceProxy(environment: NodeJS.ProcessEnv, configured: NodeJS.ProcessEnv, initial: Snapshot) {
  const startup = { environment, status: serviceProxyStatus(environment, configured) }
  const routes = new WeakMap<AbortSignal, Promise<Route>>()
  return async (network: Snapshot): Promise<Route> => {
    if (network.mode === "online") return startup
    if (network.mode === "device") return { environment: {}, status: { source: "disabled", hosts: [] } }

    // The Desktop resolves PAC through Chromium at startup. Reuse that route
    // only while the same set of destinations is still admitted.
    if (network.outbound === initial.outbound && environment[serviceProxySourceKey] &&
        !["environment", "bypassed", "disabled"].includes(startup.status.source))
      return startup

    const origins = NetworkMode.destinations(network.policy).filter(origin => !NetworkMode.isLoopback(new URL(origin)))
    if (!origins.length) return { environment: {}, status: { source: "none", hosts: [] } }
    let pending = routes.get(network.outbound)
    if (!pending) {
      pending = desktopServiceProxy({ enabled: true, systemOnly: true, environment, signal: network.outbound })
        .then(result => ({
          environment: result.environment,
          status: result.notices.some(code => code === "automatic-unsupported" || code === "socks-only")
            ? { source: "unavailable", hosts: [] }
            : serviceProxyStatus(result.environment),
        }))
      routes.set(network.outbound, pending)
    }
    return pending
  }
}

export type LiveServiceProxy = ReturnType<typeof liveServiceProxy>
