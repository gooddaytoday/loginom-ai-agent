export * as TelemetryGate from "./telemetry-gate"

import type { NetworkMode } from "@loginom-ai-agent/product/network-mode"

// Loginom AI Agent (closed contour): OTLP is built before the command line is parsed and before the service applies its
// saved environment, which can move the config. An export therefore waits until this process knows its network, and
// each one asks again: the closed contour sends no telemetry, not even to an allowed address.
const decision = Promise.withResolvers<() => Promise<boolean>>()

export const admit = async () => (await decision.promise)().catch(() => false)

/** The first caller decides: the server with its own snapshot, any other command with its profile. */
export function follow(snapshot: () => Promise<Pick<NetworkMode.Snapshot, "mode">>) {
  decision.resolve(async () => (await snapshot()).mode === "online")
}

/** A server that ended before it knew its network sends nothing. */
export function drop() {
  decision.resolve(async () => false)
}
