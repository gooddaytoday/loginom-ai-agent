import { createServer } from "node:net"
import type { Definition, Network, ProxyStatus, Status } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import { MachinePolicy } from "@loginom-ai-agent/product/policy"
import type { RpcHandlers } from "@opencode/plugin/promise/rpc"
import { Effect, Semaphore } from "effect"
import { ServiceConfig } from "./service-config"

export const networkSettings = Effect.fnUntraced(function* (input: {
  editable: boolean
  hostname: string
  maximum: number
  proxy: ProxyStatus
  config: string
  mode: NetworkMode.Mode
  policy: MachinePolicy.Result
}) {
  const readService = ServiceConfig.read()
  const run = Effect.runPromiseWith(yield* Effect.context<Effect.Services<typeof readService>>())
  const gate = yield* Semaphore.make(1)
  const { config, mode, policy, maximum, proxy } = input
  const locked = NetworkMode.managedMode(policy) !== undefined
  let listening: { current: number; fallback?: number } | undefined

  const status = Effect.gen(function* () {
    const admin = policy.kind === "valid" ? policy.fields : {}
    const network: Network = {
      mode,
      locked,
      ...(!locked && { preference: yield* Effect.promise(() => NetworkMode.read(config, policy)) }),
      ...(policy.kind === "valid" && { policyFile: policy.file }),
      ...(policy.kind === "invalid" && { policyError: { file: policy.file, reason: policy.reason } }),
      ...(MachinePolicy.updateManaged(admin) && {
        updates: {
          ...(admin.updates && { updates: admin.updates }),
          ...(admin.channel && { channel: admin.channel }),
          customFeed: admin.feedUrl !== undefined,
        },
      }),
    }
    const port = listening
    if (!port) return { proxy, network }
    const saved = input.editable ? ((yield* readService).port ?? port.current) : port.current
    return { proxy, network, port: { ...port, saved, maximum, editable: input.editable } } satisfies Status
  })

  const handlers: RpcHandlers<typeof Definition> = {
    // After a lost save response, the status read waits for an atomic write already in progress.
    status: (_, { signal }) => run(gate.withPermit(status), { signal }),
    saveMode: ({ mode }, { signal }) =>
      run(
        gate.withPermit(
          Effect.gen(function* () {
            if (locked) return "managed" as const
            const currentPolicy = yield* Effect.promise((signal) => MachinePolicy.read(signal))
            if (NetworkMode.managedMode(currentPolicy) !== undefined) return "managed" as const
            return yield* Effect.tryPromise(() => NetworkMode.save(config, mode)).pipe(
              Effect.as("saved" as const),
              Effect.orElseSucceed(() => "unavailable" as const),
              Effect.uninterruptible,
            )
          }),
        ),
        { signal },
      ),
    savePort: ({ port }, { signal }) => {
      if (port > maximum) return Promise.resolve("invalid")
      return run(
        gate.withPermit(
          Effect.gen(function* () {
            if (!input.editable || !listening) return "unavailable"
            if (port !== listening.current) {
              const result = yield* Effect.promise(() => checkPort(input.hostname, port))
              if (result !== "free") return result
            }
            // Once the write starts, finish its atomic rename even if the client goes away.
            yield* ServiceConfig.savePort(port).pipe(Effect.uninterruptible)
            return "saved"
          }),
        ),
        { signal },
      )
    },
  }

  return {
    handlers,
    listening(current: number, fallback?: number) {
      listening = fallback === undefined ? { current } : { current, fallback }
    },
  }
})

function checkPort(host: string, port: number): Promise<"free" | "occupied" | "unavailable"> {
  return new Promise((resolve) => {
    const server = createServer()
    server.once("error", (error) =>
      resolve("code" in error && error.code === "EADDRINUSE" ? "occupied" : "unavailable"),
    )
    server.listen({ host, port, exclusive: true }, () =>
      server.close((error) => resolve(error ? "unavailable" : "free")),
    )
  })
}
