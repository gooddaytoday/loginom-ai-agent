import { expect, test } from "bun:test"
import { NodeServices } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { createSshController } from "./controller"

test("the closed contour starts no SSH and ends an attempt when it closes", async () => {
  const contour = { closed: true, listeners: new Set<() => void>() }

  await Effect.runPromise(
    Effect.gen(function* () {
      const controller = yield* createSshController({
        version: "0.0.0",
        binary: "loginom-ai-agent-cli",
        configs: [],
        save: () => Effect.void,
        contour: {
          closed: () => contour.closed,
          onClosed: (listener) => {
            contour.listeners.add(listener)

            return () => void contour.listeners.delete(listener)
          },
        },
      })

      const failed = Effect.gen(function* () {
        const { servers } = yield* controller.state(1)

        return servers[0]?.stage === "failed" ? servers[0].error : undefined
      }).pipe(Effect.delay("10 millis"), Effect.repeat({ until: (error) => error !== undefined, times: 200 }))

      yield* controller.start({ id: "one", target: "user@cloud.example", name: "one" }, 1)
      expect(yield* failed).toBe("network")

      contour.closed = false
      // 192.0.2.1 never answers, so this attempt is still connecting when the contour closes.
      yield* controller.start({ id: "one", target: "user@192.0.2.1", name: "one", replace: true }, 1)
      yield* Effect.sleep("100 millis")
      expect((yield* controller.state(1)).servers[0]?.stage).toBe("connecting")
      contour.closed = true
      contour.listeners.forEach((listener) => listener())
      expect(yield* failed).toBe("network")
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer))),
  )
})
