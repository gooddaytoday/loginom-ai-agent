import { Context, type Effect } from "effect"
import type { NetworkMode } from "./network-mode"

export type WithStartupTelemetry = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  network?: NetworkMode.Mode,
) => Effect.Effect<A, E, R>

export const StartupTelemetry = Context.Reference<WithStartupTelemetry>("@opencode/cli/StartupTelemetry", {
  defaultValue: () => (effect) => effect,
})
