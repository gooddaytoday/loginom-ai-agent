export * as TerminalPolicy from "./terminal-policy.js"

import { ServiceHost } from "@loginom-ai-agent/loginom-agent/host"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import { MachinePolicy } from "@loginom-ai-agent/product/policy"
import { terminalClosedText } from "@loginom-ai-agent/product/permissions"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Global } from "@opencode/util/global"
import { Context, Effect, Layer, Schema } from "effect"

export class DisabledError extends Schema.TaggedError<DisabledError>()("TerminalPolicy.DisabledError", {}) {
  override get message() {
    return terminalClosedText
  }
}

function restriction(policy: MachinePolicy.Result) {
  if (policy.kind === "invalid") return "policy-error"
  const mode = NetworkMode.managedMode(policy)
  if (mode === "intranet" || mode === "device") return "administrator"
}

export class Service extends Context.Service<
  Service,
  {
    readonly source: Effect.Effect<"administrator" | "network" | "policy-error" | undefined>
    readonly assertAllowed: Effect.Effect<void, DisabledError>
  }
>()("@opencode/TerminalPolicy") {}

export function configured(readPolicy = MachinePolicy.read) {
  return makeGlobalNode({
    service: Service,
    layer: Layer.effect(
      Service,
      Effect.gen(function* () {
        const { config } = yield* Global.Service
        const read = Effect.promise(readPolicy)
        const started = ServiceHost.networkSnapshot()
        const startupPolicy = started?.policy ?? (yield* read)
        const startupMode = started?.mode ?? (yield* Effect.promise(() => NetworkMode.read(config, startupPolicy)))
        // The machine file can tighten F1's running mode. Relaxing the startup restriction requires a restart.
        const startupRestriction = startupMode === "online" ? undefined : (restriction(startupPolicy) ?? "network")
        const source = read.pipe(Effect.map((policy) => restriction(policy) ?? startupRestriction))
        return Service.of({
          source,
          assertAllowed: source.pipe(Effect.flatMap((source) => source ? Effect.fail(new DisabledError()) : Effect.void)),
        })
      }),
    ),
    deps: [Global.node],
  })
}

export const node = configured()
