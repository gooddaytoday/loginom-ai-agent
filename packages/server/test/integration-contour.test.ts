import { afterEach, expect } from "bun:test"
import { NetworkGate, NetworkMode } from "@opencode/util/network-gate"
import { Effect } from "effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { waitUntil } from "../../core/test/lib/eventually"
import { it } from "../../core/test/lib/effect"
import { serveRoutes } from "./fixture/routes"

// Loginom AI Agent, closed contour: a sign-in or a key is offered only where its service can answer.
// Model services, a search service and the maker of OpenCode.
const outside = ["anthropic", "exa", "google", "opencode"]
const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).reverse().forEach((stop) => stop()))

async function network(first: Partial<NetworkMode.Snapshot>) {
  let snapshot: NetworkMode.Snapshot = {
    mode: "online",
    allowed: [],
    managed: true,
    policy: { state: "absent", file: "" },
    ...first,
  }
  const live = NetworkMode.live(async () => snapshot, 10)
  await live.snapshot()
  const remove = NetworkGate.install(live)
  cleanup.push(() => {
    remove()
    live[Symbol.dispose]()
  })
  return (next: Partial<NetworkMode.Snapshot>) => void (snapshot = { ...snapshot, ...next })
}

const serve = Effect.fnUntraced(function* () {
  const tmp = yield* tmpdirScoped("loginom-integration-contour-")
  const server = yield* serveRoutes({
    password: "secret",
    database: { path: ":memory:" },
    models: { fetch: false },
    fs: { filewatcher: false },
    config: { directory: tmp.path, project: false },
  })
  const request = (method: "GET" | "POST" | "DELETE", route: string, body?: unknown) =>
    Effect.promise(async (signal) => {
      const url = new URL(route, "http://opencode.local")
      url.searchParams.set("location[directory]", tmp.path)
      const response = await server.fetch(url, {
        method,
        headers: { authorization: `Basic ${btoa("loginom-ai-agent:secret")}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      })
      return { status: response.status, body: response.status === 204 ? undefined : await response.json() }
    })
  yield* server.pluginsLoaded(tmp.path)
  const listed = request("GET", "/api/integration").pipe(
    Effect.map(({ body }): { id: string; metadata?: Record<string, unknown> }[] => body.data),
  )
  return { request, listed }
})

it.live("the contour offers only the connections it leaves an address, and refuses to save the others", () =>
  Effect.gen(function* () {
    yield* Effect.promise(() => network({ mode: "closed", allowed: ["https://api.openai.com"] }))
    const { request, listed } = yield* serve()
    const offered = (yield* listed).map((item) => item.id)
    // A program of this computer, such as LM Studio, stays within reach.
    expect(offered).toEqual(expect.arrayContaining(["lmstudio", "openai"]))
    expect(offered.filter((id) => outside.includes(id))).toEqual([])
    for (const [route, body] of [
      ["/api/integration/anthropic/connect/key", { key: "sk-test" }],
      ["/api/credential", { integrationID: "anthropic", value: { type: "key", key: "sk-test" } }],
    ] as const) {
      const refused = yield* request("POST", route, body)
      expect(refused.status).toBe(400)
      expect(refused.body).toMatchObject({
        kind: "integration_policy",
        message: "Недоступно в закрытом контуре: подключение anthropic.",
      })
    }
    expect((yield* request("POST", "/api/integration/openai/connect/key", { key: "sk-test" })).status).toBe(204)
  }),
)

it.live("closing the network takes the offers away at once and leaves a saved connection only to be removed", () =>
  Effect.gen(function* () {
    const change = yield* Effect.promise(() => network({ mode: "online" }))
    const { request, listed } = yield* serve()
    const online = yield* listed
    expect(online.map((item) => item.id)).toEqual(expect.arrayContaining([...outside, "openai"]))
    expect(online.some((item) => item.metadata?.networkClosed)).toBe(false)
    yield* request("POST", "/api/integration/anthropic/connect/key", { key: "sk-test" })
    change({ mode: "closed" })
    const remaining = listed.pipe(Effect.map((items) => items.filter((item) => outside.includes(item.id))))
    yield* waitUntil(remaining.pipe(Effect.map((items) => items.length === 1)))
    expect(yield* remaining).toMatchObject([{ id: "anthropic", metadata: { networkClosed: true } }])
    const saved = (yield* request("GET", "/api/credential")).body.data
    expect((yield* request("DELETE", `/api/credential/${saved[0].id}`)).status).toBe(204)
    expect(yield* remaining).toEqual([])
  }),
)
