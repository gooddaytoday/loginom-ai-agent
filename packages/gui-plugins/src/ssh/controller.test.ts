import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { NodeServices } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { createSshController } from "./controller"

test.skipIf(process.platform === "win32")("the closed contour starts no SSH and ends the one that runs", async () => {
  const contour = { closed: true, listeners: new Set<() => void>() }
  const dir = await mkdtemp(join(tmpdir(), "ssh-contour-"))
  const running = join(dir, "pid")
  const path = process.env.PATH
  // An ssh that holds its connection until somebody ends it.
  await writeFile(join(dir, "ssh"), `#!/bin/sh\necho $$ > "${running}"\nexec sleep 60\n`, { mode: 0o755 })
  process.env.PATH = `${dir}${delimiter}${path}`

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
      expect(existsSync(running)).toBe(false)

      contour.closed = false
      yield* controller.start({ id: "one", target: "user@cloud.example", name: "one", replace: true }, 1)
      yield* Effect.sync(() => existsSync(running)).pipe(
        Effect.delay("10 millis"),
        Effect.repeat({ until: (started) => started, times: 300 }),
      )
      const pid = Number(yield* Effect.promise(() => readFile(running, "utf8")))
      expect(alive(pid)).toBe(true)
      contour.closed = true
      contour.listeners.forEach((listener) => listener())
      expect(yield* failed).toBe("network")
      yield* Effect.sync(() => alive(pid)).pipe(
        Effect.delay("10 millis"),
        Effect.repeat({ until: (left) => !left, times: 300 }),
      )
      expect(alive(pid)).toBe(false)
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer))),
  ).finally(async () => {
    process.env.PATH = path
    await rm(dir, { recursive: true, force: true })
  })
})

function alive(pid: number) {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}
