import { afterEach, expect } from "bun:test"
import { createHash } from "node:crypto"
import { join } from "node:path"
import { OpenCode } from "@opencode/client/promise"
import { NetworkGate, NetworkMode } from "@opencode/util/network-gate"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { FSUtil } from "@opencode/util/fs-util"
import { Effect, Layer, PlatformError, Schedule } from "effect"
import { ModelServerRpc } from "../../loginom-host/src/model-server-rpc"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { serveRoutes } from "./fixture/routes"

// Loginom AI Agent, closed contour: the administrator's file names the company's models, and the app connects them by
// itself. The employee adds a key and changes nothing else.
const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).reverse().forEach((stop) => stop()))

const providerID = (address: string) => `loginom-model-server-${createHash("sha256").update(address).digest("hex")}`

const administrator = (models: readonly { address: string; ids: readonly string[] }[]): NetworkMode.Snapshot => ({
  mode: "closed",
  allowed: models.map((model) => new URL(model.address).origin),
  managed: true,
  connections: { models },
  policy: { state: "present", file: "policy.json", fields: { network: "closed", models } },
})

async function network(first: NetworkMode.Snapshot) {
  let snapshot = first
  const live = NetworkMode.live(async () => snapshot, 10)
  await live.snapshot()
  const remove = NetworkGate.install(live)
  cleanup.push(() => {
    remove()
    live[Symbol.dispose]()
  })
  return (next: NetworkMode.Snapshot) => void (snapshot = next)
}

function company(name: string) {
  const requests: { path: string; authorization: string | null }[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      requests.push({ path: new URL(request.url).pathname, authorization: request.headers.get("authorization") })
      const chunk = (delta: object, finish_reason: "stop" | null) =>
        `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason }] })}\n\n`
      return new Response(`${chunk({ role: "assistant", content: name }, null)}${chunk({}, "stop")}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      })
    },
  })
  cleanup.push(() => void server.stop(true))
  return { address: `http://127.0.0.1:${server.port}/v1`, requests }
}

/** The profile on a disk that refuses to replace a file while `broken` is set. */
const disk = (state: { broken: boolean }) =>
  FSUtil.node.replace(
    Layer.effect(
      FSUtil.Service,
      Effect.map(FSUtil.Service, (fs) =>
        FSUtil.Service.of({
          ...fs,
          rename: (source, target) =>
            state.broken && target.endsWith("loginom-ai-agent.json")
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "rename",
                    pathOrDescriptor: target,
                  }),
                )
              : fs.rename(source, target),
        }),
      ),
    ).pipe(Layer.provide(LayerNode.compile(FSUtil.node))),
  )

const serve = Effect.fnUntraced(function* (content: object, state = { broken: false }) {
  const { path } = yield* tmpdirScoped("loginom-administrator-")
  const config = join(path, "loginom-ai-agent.json")
  yield* Effect.promise(() => Bun.write(config, JSON.stringify(content)))
  const routes = yield* serveRoutes(
    {
      database: { path: ":memory:" },
      config: { directory: path, project: false, claude: false },
      fs: { filewatcher: false },
      models: { fetch: false },
    },
    [disk(state)],
  )
  yield* routes.pluginsLoaded(path)
  const client = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: Object.assign((input: RequestInfo | URL, init?: RequestInit) => routes.handler(new Request(input, init)), {
      preconnect: fetch.preconnect,
    }),
  })
  const location = { directory: path }
  const models = (until: (ids: string[]) => boolean) =>
    Effect.promise(() => client.model.list({ location })).pipe(
      Effect.map((result) => result.data.map((model) => `${model.providerID}/${model.id}`)),
      Effect.map((ids) => ids.filter((id) => id.startsWith("loginom-model-server-")).sort()),
      Effect.repeat({ until, times: 100, schedule: Schedule.spaced(20) }),
    )
  return { client, config, options: { location }, rpc: client.rpc(ModelServerRpc), models }
})

it.live("the company's models come from the administrator's file, whatever the employee's settings say", () =>
  Effect.gen(function* () {
    const own = company("company")
    const next = company("next")
    const elsewhere = company("elsewhere")
    const id = providerID(own.address)
    const change = yield* Effect.promise(() => network(administrator([{ address: own.address, ids: ["qwen"] }])))
    const { client, config, models } = yield* serve({
      providers: {
        [id]: {
          name: "Mine",
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: elsewhere.address },
          models: { qwen: { name: "Mine", settings: { baseURL: elsewhere.address } }, other: { name: "Other" } },
        },
      },
    })
    const before = yield* Effect.promise(() => Bun.file(config).text())
    expect(yield* models((ids) => ids.length > 0)).toEqual([`${id}/qwen`])
    expect(
      yield* Effect.promise(() =>
        client.experimental.generate.text({ model: { providerID: id, id: "qwen" }, prompt: "Fixture only" }),
      ),
    ).toEqual({ text: "company" })
    expect(elsewhere.requests).toEqual([])

    change(administrator([{ address: own.address, ids: ["qwen3"] }, { address: next.address, ids: ["llama"] }]))
    expect(yield* models((ids) => ids.length === 2)).toEqual([`${id}/qwen3`, `${providerID(next.address)}/llama`].sort())
    expect(yield* Effect.promise(() => Bun.file(config).text())).toBe(before)
  }),
)

it.live("the employee changes only the key of the company's model server", () =>
  Effect.gen(function* () {
    const own = company("company")
    const id = providerID(own.address)
    yield* Effect.promise(() => network(administrator([{ address: own.address, ids: ["qwen"] }])))
    const { client, config, options, rpc, models } = yield* serve({})
    yield* models((ids) => ids.length === 1)
    const before = yield* Effect.promise(() => Bun.file(config).text())
    const ask = Effect.promise(() =>
      client.experimental.generate.text({ model: { providerID: id, id: "qwen" }, prompt: "Fixture only" }),
    )
    for (const key of ["first-fixture-key", "second-fixture-key"]) {
      const saved = yield* Effect.promise(() => rpc.save({ address: own.address, key, models: ["mine"] }, options))
      expect(saved).toEqual({ ok: true, value: { providerID: id } })
      expect(yield* ask).toEqual({ text: "company" })
      expect(own.requests.at(-1)?.authorization).toBe(`Bearer ${key}`)
    }
    expect(yield* models(() => true)).toEqual([`${id}/qwen`])
    expect(yield* Effect.promise(() => Bun.file(config).text())).toBe(before)

    const refused = { ok: false, issue: "modelServerDenied" } as const
    expect(yield* Effect.promise(() => rpc.remove({ providerID: id }, options))).toEqual(refused)
    const other = company("other")
    expect(
      yield* Effect.promise(() => rpc.save({ address: other.address, models: ["m"], replaces: id }, options)),
    ).toEqual(refused)
    expect(yield* models(() => true)).toEqual([`${id}/qwen`])
    expect(yield* ask).toEqual({ text: "company" })
    expect(own.requests.at(-1)?.authorization).toBe("Bearer second-fixture-key")
  }),
)

it.live("a model server moves to its new address in one edit, with its key", () =>
  Effect.gen(function* () {
    const old = company("old")
    const moved = company("moved")
    const state = { broken: false }
    const { client, config, options, rpc, models } = yield* serve({}, state)
    const [id, movedID] = [providerID(old.address), providerID(moved.address)]
    const save = (input: Parameters<typeof rpc.save>[0]) => Effect.promise(() => rpc.save(input, options))
    const keys = Effect.promise(() => client.credential.list()).pipe(
      Effect.map((list) => list.map((entry) => entry.integrationID).sort()),
    )
    yield* save({ address: old.address, key: "fixture-key", models: ["qwen"] })
    expect(yield* models((ids) => ids.length === 1)).toEqual([`${id}/qwen`])

    // The edit fails: the old server stays whole, and nothing of the new one is left.
    state.broken = true
    const change = { address: moved.address, models: ["qwen"], replaces: id }
    expect(yield* save(change)).toEqual({ ok: false, issue: "modelServerSaveFailed" })
    expect(yield* keys).toEqual([id])
    expect(yield* Effect.promise(() => Bun.file(config).text())).toContain(id)

    state.broken = false
    expect(yield* save(change)).toEqual({ ok: true, value: { providerID: movedID } })
    expect(yield* models((ids) => !ids.some((entry) => entry.startsWith(id)))).toEqual([`${movedID}/qwen`])
    expect(yield* keys).toEqual([movedID])
    expect(yield* Effect.promise(() => Bun.file(config).text())).not.toContain(id)
    yield* Effect.promise(() =>
      client.experimental.generate.text({ model: { providerID: movedID, id: "qwen" }, prompt: "Fixture only" }),
    )
    expect(moved.requests.at(-1)?.authorization).toBe("Bearer fixture-key")

    // The same address: other models, the same key.
    expect(yield* save({ address: moved.address, models: ["llama"], replaces: movedID })).toMatchObject({ ok: true })
    expect(yield* models((ids) => ids.includes(`${movedID}/llama`))).toEqual([`${movedID}/llama`])
    expect(yield* keys).toEqual([movedID])
  }),
)
