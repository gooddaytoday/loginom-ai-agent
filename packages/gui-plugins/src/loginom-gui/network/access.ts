import { Definition as Connections, type NetworkConnections } from "@loginom-ai-agent/loginom-host/network-connections-rpc"
import { Definition as Settings, type Network } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
import type { OpenCodeClient, RpcCallOptions } from "@opencode/client/promise"
import { retry } from "@opencode/util/retry"
import { Schema } from "effect"
import { createSignal, onCleanup } from "solid-js"

const isUnavailable = Schema.is(Schema.Struct({ type: Schema.Literal("rpc.unavailable") }))

type Target = { client: OpenCodeClient; location: RpcCallOptions["location"] }

/** What a connection form has to know about the closed network. Each part is absent while its answer is. */
export type NetworkAccess = { network?: Network; connections?: NetworkConnections }

/** Read by `refresh`, when the form opens and again: the administrator's file can change under an open form. */
export function createNetworkAccess(target: (signal: AbortSignal) => Promise<Target | undefined>) {
  const [access, setAccess] = createSignal<NetworkAccess>({})
  const lifetime = new AbortController()
  onCleanup(() => lifetime.abort())

  async function refresh(wait = 12_000) {
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(wait)])
    const current = await target(signal)

    if (!current) return

    // The service refuses its methods while the folder still loads.
    const read = <A,>(call: () => Promise<A>) =>
      retry(call, {
        attempts: 20,
        delay: 100,
        maxDelay: 1_000,
        retryIf: (error) => !signal.aborted && isUnavailable(error),
      }).catch(() => undefined)

    const options = { location: current.location, signal }

    const show = (answer: NetworkAccess) =>
      lifetime.signal.aborted || setAccess((known) => ({ ...known, ...answer }))

    // Neither answer waits for the other.
    await Promise.all([
      read(() => current.client.rpc(Settings).status({}, options)).then((status) => show({ network: status?.network })),
      read(() => current.client.rpc(Connections).status({}, options)).then((connections) => show({ connections })),
    ])
  }

  return { access, refresh }
}

/** Saving a server in the employee's own closed network allows its address. */
export const joins = ({ network }: NetworkAccess) =>
  network?.mode === "closed" && !network.managed && !network.issue
