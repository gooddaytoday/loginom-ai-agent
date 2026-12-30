import { afterEach, expect, mock, spyOn, test } from "bun:test"
import { networkInterfaces } from "node:os"
import { NetworkGate } from "@loginom-ai-agent/product/network-gate"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import { Effect } from "effect"

// The company's model is allowed by its name, while the transport finds the address itself and connects to that one.
const address = Object.values(networkInterfaces())
  .flatMap((entries) => entries ?? [])
  .find((entry) => entry.family === "IPv4" && !entry.internal)?.address
const asked: string[] = []
mock.module("node:dns/promises", () => ({
  lookup: async (name: string) => {
    asked.push(name)
    return [{ address, family: 4 }]
  },
}))
const { modelServerFetch } = await import("../src/model-server-network")
const { modelServerHandlers } = await import("../src/model-server")
const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach((stop) => stop()))

test.skipIf(!address)("the closed contour reaches the company's model by name and asks DNS for nothing else", async () => {
  const hosts: (string | null)[] = []
  const server = Bun.serve({
    hostname: "0.0.0.0",
    port: 0,
    fetch: (request) => {
      hosts.push(request.headers.get("host"))
      return new Response("answer")
    },
  })
  const allowed = [`http://model.example:${server.port}`]
  const live = NetworkMode.live(async () => ({
    mode: "closed",
    allowed,
    managed: true,
    policy: { state: "absent", file: "" },
  }))
  await live.snapshot()
  const remove = NetworkGate.install(live)
  cleanup.push(() => {
    remove()
    live[Symbol.dispose]()
    void server.stop(true)
  })
  expect(await (await modelServerFetch(`${allowed[0]}/v1/models`)).text()).toBe("answer")
  await expect(modelServerFetch(`http://cloud.example:${server.port}/v1/models`)).rejects.toBeInstanceOf(
    NetworkMode.ClosedError,
  )
  expect(asked).toEqual(["model.example"])
  expect(hosts).toEqual([`model.example:${server.port}`])
})

const discover = (address: string) =>
  Effect.runPromise(
    modelServerHandlers({
      catalogAvailable: Effect.succeed(false),
      allowed: () => Effect.succeed(true),
      save: () => Effect.succeed(undefined),
      remove: () => Effect.succeed(undefined),
    }).discover({ address }),
  )

test.skipIf(!address)("an employee in the contour finds the models of a new address, which opens nothing by itself", async () => {
  const server = Bun.serve({ hostname: "0.0.0.0", port: 0, fetch: () => Response.json({ data: [{ id: "qwen" }] }) })
  const live = NetworkMode.live(async () => ({
    mode: "closed",
    allowed: [],
    collects: true,
    managed: false,
    policy: { state: "absent", file: "" },
  }))
  await live.snapshot()
  const remove = NetworkGate.install(live)
  cleanup.push(() => {
    remove()
    live[Symbol.dispose]()
    void server.stop(true)
  })
  const target = `http://new.example:${server.port}/v1`
  expect(await discover(target)).toEqual({ ok: true, value: ["qwen"] })
  await expect(modelServerFetch(`${target}/models`)).rejects.toBeInstanceOf(NetworkMode.ClosedError)
})

test("a model server that never answers is called silent", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Promise<Response>(() => undefined) })
  const timeout = AbortSignal.timeout
  const short = spyOn(AbortSignal, "timeout").mockImplementation(() => timeout(50))
  cleanup.push(() => {
    short.mockRestore()
    void server.stop(true)
  })
  expect(await discover(`http://127.0.0.1:${server.port}/v1`)).toEqual({ ok: false, issue: "modelServerUnreachable" })
})
