export * as TerminalPolicy from "./terminal-policy.js"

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
        // F1 applies a saved profile mode on restart. The machine policy can tighten that mode in this process.
        const preference = yield* Effect.promise(() => NetworkMode.read(config, { kind: "absent", file: "" }))
        const source = Effect.promise(readPolicy).pipe(
          Effect.map((policy) => {
            if (policy.kind === "invalid") return "policy-error"
            const managed = NetworkMode.managedMode(policy)
            if (managed !== undefined) return managed === "online" ? undefined : "administrator"
            return preference === "online" ? undefined : "network"
          }),
        )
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
