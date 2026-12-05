export * as HostNetwork from "./host-network"

import type { ServiceHost } from "@loginom-ai-agent/loginom-agent/host"
import { Effect } from "effect"

type NetworkHost = Pick<
  typeof ServiceHost,
  "networkSnapshot" | "onlineSignal" | "networkClosed" | "allowsDestination" | "protectModelFetch"
>

let active: { host: NetworkHost } | undefined

export function register(network: NetworkHost) {
  const binding = { host: network }
  active = binding
  return () => {
    if (active === binding) active = undefined
  }
}

export const networkSnapshot: NetworkHost["networkSnapshot"] = async () => active?.host.networkSnapshot()
export const onlineSignal: NetworkHost["onlineSignal"] = async () => active?.host.onlineSignal()
export const networkClosed: NetworkHost["networkClosed"] = (signal) => active?.host.networkClosed(signal) ?? Effect.never
export const allowsDestination: NetworkHost["allowsDestination"] = (network, url) =>
  active?.host.allowsDestination(network, url) ?? false

// Platform layers may be built before the product plugin is loaded.
export const protectModelFetch: NetworkHost["protectModelFetch"] = (send) => (input, init) =>
  (active?.host.protectModelFetch(send) ?? send)(input, init)
