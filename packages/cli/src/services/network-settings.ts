import { createServer } from "node:net"
import type { Definition, Network, ProxyStatus, Status } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import type { RpcHandlers } from "@opencode/plugin/promise/rpc"
import { Effect, Semaphore } from "effect"
import { ServiceConfig } from "./service-config"

export const networkSettings = Effect.fnUntraced(function* (input: {
  editable: boolean
  hostname: string
  maximum: number
  proxy: ProxyStatus
  network: { live: NetworkMode.Live; profile: NetworkMode.Profile }
}) {
  const readService = ServiceConfig.read()
  const run = Effect.runPromiseWith(yield* Effect.context<Effect.Services<typeof readService>>())
  const gate = yield* Semaphore.make(1)
  const { maximum } = input
  // Until the closed contour is accepted on installed apps, nobody is offered it (plan of the closed contour, task 11).
  const selectable = process.env.LOGINOM_AI_AGENT_CLOSED_CONTOUR === "1"
  let listening: { current: number; fallback?: number } | undefined

  async function readNetwork(): Promise<Network> {
    const { mode, allowed, managed, issue, restart, policy } = await input.network.live.snapshot()
    return {
      mode,
      saved: restart ? "online" : mode,
      allowed: mode === "online" && !managed ? await NetworkMode.savedAddresses(input.network.profile) : allowed,
      managed,
      selectable,
      policyFile: policy.file,
      ...(issue && { issue }),
    }
  }

  const status = Effect.gen(function* () {
    const network = yield* Effect.promise(readNetwork)
    const port = listening
    if (!port) return { proxy: input.proxy, network }
    const saved = input.editable ? ((yield* readService).port ?? port.current) : port.current
    return { proxy: input.proxy, network, port: { ...port, saved, maximum, editable: input.editable } } satisfies Status
  })

  const handlers: RpcHandlers<typeof Definition> = {
    // After a lost save response, the status read waits for an atomic write already in progress.
    status: (_, { signal }) => run(gate.withPermit(status), { signal }),
    saveMode: ({ mode }, { signal }) =>
      run(
        gate.withPermit(
          Effect.gen(function* () {
            if (!selectable) return "unavailable"
            if ((yield* Effect.promise(input.network.live.snapshot)).managed) return "managed"
            const saved = yield* Effect.tryPromise(() => NetworkMode.save(input.network.profile.config, mode)).pipe(
              Effect.uninterruptible,
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            )
            // The administrator's file may have arrived meanwhile; then the choice does not count.
            const { managed } = yield* Effect.promise(input.network.live.snapshot)
            return managed ? "managed" : saved ? "saved" : "unavailable"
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
