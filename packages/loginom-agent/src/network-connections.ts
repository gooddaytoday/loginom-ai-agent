import type { NetworkConnections } from "@loginom-ai-agent/loginom-host/network-connections-rpc"
import { settingsAddress } from "@loginom-ai-agent/loginom-host/settings-rpc"
import { Product } from "@loginom-ai-agent/product"
import { NetworkGate } from "@loginom-ai-agent/product/network-gate"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import { modelServerID } from "./model-server-provider"
import { opensAt } from "./network-address"

/** A model provider with a connection; `cloud` when the built-in catalog knows its address. */
export type ConnectedProvider = {
  readonly id: string
  readonly name: string
  readonly package?: string
  readonly settings?: Readonly<Record<string, unknown>>
  readonly cloud: boolean
  readonly key: boolean
}

/** What the agent works with, for the page «Сеть»: a connection is the permission. */
export async function networkConnections(
  network: NetworkMode.Live,
  profile: NetworkMode.Profile,
  providers: readonly ConnectedProvider[],
): Promise<NetworkConnections> {
  const [snapshot, saved] = await Promise.all([network.snapshot(), NetworkMode.savedLoginom(profile)])
  // On the Internet the question is what the employee's contour would leave.
  const contour =
    snapshot.mode === "closed"
      ? snapshot
      : { mode: "closed" as const, allowed: await NetworkMode.savedAddresses(profile) }
  const fields = snapshot.policy.state === "present" ? snapshot.policy.fields : {}
  const administrator = snapshot.managed && snapshot.mode === "closed" && !snapshot.issue ? fields : undefined
  const servers = new Set(administrator?.models?.map((server) => modelServerID(server.address)))
  const address = administrator?.loginom ?? (saved && settingsAddress(saved))
  const models = providers.map(({ id, name, cloud, key, ...provider }) => {
    const baseURL = provider.settings?.baseURL
    const url = typeof baseURL === "string" ? URL.parse(baseURL) : null
    const local = !!url && NetworkMode.isLoopback(url)
    return {
      providerID: id,
      name,
      ...(url && (local || !cloud) ? { address: String(baseURL) } : {}),
      local,
      contour: NetworkGate.outside(contour, { id, ...provider }) ? ("leaves" as const) : ("stays" as const),
      administrator: servers.has(id),
      ...(id === "opencode" && !key ? { free: true as const } : {}),
      ...(servers.has(id) && !key ? { withoutKey: true as const } : {}),
    }
  })
  return {
    ...(address
      ? {
          loginom: {
            address,
            stand: new URL(address).hostname === new URL(Product.connection.url).hostname,
            contour: NetworkMode.allows(contour, address) ? ("stays" as const) : ("leaves" as const),
            administrator: !!administrator?.loginom,
            signedIn: !!saved && opensAt(address, saved),
          },
        }
      : {}),
    // The settings list the clouds first and the servers of the company after them.
    models: models.toSorted((left, right) => Number(!!left.address) - Number(!!right.address)),
    ...(administrator
      ? {
          administrator: {
            ...(administrator.loginom ? { loginom: administrator.loginom } : {}),
            models: administrator.models ?? [],
            allowed: administrator.allowed ?? [],
          },
        }
      : {}),
  }
}
