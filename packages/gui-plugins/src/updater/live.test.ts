import { expect, test } from "bun:test"
import { createServer, request } from "node:http"
import { once } from "node:events"
import { Effect } from "effect"
import { MachinePolicy } from "@loginom-ai-agent/product/policy"
import type { Snapshot } from "@loginom-ai-agent/product/network-mode"
import { readUpdateBytes, readUpdateSettings } from "../update-feed"
import { live } from "./live"

test.each([
  { change: "invalid file", text: '{' },
  { change: "device", text: '{"network":"device"}' },
  { change: "updates off", text: '{"updates":"off"}' },
])("the Desktop updater aborts an active download and refuses new checks after $change", async ({ text }) => {
  const started = Promise.withResolvers<void>()
  const disconnected = Promise.withResolvers<void>()
  let requests = 0
  let checks = 0
  const server = createServer((_request, reply) => {
    requests++
    reply.once("close", disconnected.resolve)
    reply.write("partial installer")
    started.resolve()
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw Error("No listening address")
  const url = `http://127.0.0.1:${address.port}/installer`

  const file = "policy.json"
  let network: Snapshot = { mode: "online", policy: { kind: "absent", file } }
  try {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const updater = yield* live({
        currentVersion: "1.0.0",
        plan: async () => {
          const sources = network.policy.kind === "invalid" ? [] : (() => {
            const settings = readUpdateSettings({
              policy: network.policy, network: network.mode, s3Path: file,
              feed: "https://updates.example.test/", github: null, preference: null,
            })
            return settings.enabled ? settings.sources : []
          })()
          return { managed: false, organization: false, sources }
        },
        platform: () => Effect.succeed({
          checkForUpdate: Effect.sync(() => {
            checks++
            return { mode: "restart", version: "1.1.0" } as const
          }),
          stageUpdate: () => Effect.tryPromise((signal) => readUpdateBytes(url, request, 10_000, signal)),
          installAndRestart: Effect.die("unexpected install"),
        }),
        restart: (handoff) => handoff,
        persistence: { get: Effect.undefined, set: () => Effect.void, clear: Effect.void },
        changed: () => {},
      })

      yield* updater.check.pipe(Effect.forkScoped)
      yield* Effect.tryPromise(() => started.promise).pipe(Effect.timeout("3 seconds"))
      expect(updater.state().status).toBe("downloading")

      const policy = MachinePolicy.parse(text, file)
      network = { mode: policy.kind === "valid" ? policy.fields.network ?? "online" : "device", policy }
      // The background monitor must cancel an old download even when the user makes no new request.
      yield* Effect.tryPromise(() => disconnected.promise).pipe(Effect.timeout("3 seconds"))
      expect(updater.state()).toMatchObject({ status: "disabled" })
      expect(yield* updater.check).toMatchObject({ status: "disabled" })
      expect(requests).toBe(1)
      expect(checks).toBe(1)
    })))
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
