import { afterEach, expect } from "bun:test"
import { createHash } from "node:crypto"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { OpenCode } from "@opencode/client/promise"
import { NetworkGate, NetworkMode } from "@opencode/util/network-gate"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { FSUtil } from "@opencode/util/fs-util"
import { Effect, Layer, PlatformError, Schedule } from "effect"
import { ServiceHost } from "../../loginom-agent/src/host"
import { ModelServerRpc } from "../../loginom-host/src/model-server-rpc"
import { Definition as NetworkConnectionsRpc } from "../../loginom-host/src/network-connections-rpc"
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

    // The administrator chose the models, so no screen offers to connect another server.
    expect(yield* Effect.promise(() => rpc.catalogAvailable({}, options))).toMatchObject({ connectAllowed: false })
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

type Fields = Extract<NetworkMode.Snapshot["policy"], { state: "present" }>["fields"]

/** A service of the profile that saved `loginom`, on the network its files and `fields` describe. */
const profile = Effect.fnUntraced(function* (input: { loginom?: string; content: object; fields?: Fields }) {
  const { path } = yield* tmpdirScoped("loginom-connections-")
  const files = { config: path, connection: NetworkMode.connectionDirectory(path) }
  yield* Effect.promise(async () => {
    await Bun.write(join(path, "loginom-ai-agent.json"), JSON.stringify(input.content))
    if (!input.loginom) return
    await mkdir(files.connection, { recursive: true })
    await Bun.write(join(files.connection, "connection.json"), JSON.stringify({ url: input.loginom, generation: 1 }))
  })
  const { fields } = input
  const live = NetworkMode.live(
    () =>
      NetworkMode.read(files, async () =>
        fields ? { state: "present", file: "policy.json", fields } : { state: "absent", file: "policy.json" },
      ),
    10,
  )
  yield* Effect.promise(() => live.snapshot())
  const remove = NetworkGate.install(live)
  cleanup.push(() => {
    remove()
    live[Symbol.dispose]()
  })
  yield* Effect.acquireRelease(
    Effect.promise(() => ServiceHost.start({ data: path, network: live, networkProfile: files })),
    () => Effect.promise(() => ServiceHost.close()),
  )
  const routes = yield* serveRoutes({
    database: { path: ":memory:" },
    config: { directory: path, project: false, claude: false },
    fs: { filewatcher: false },
    models: { fetch: false },
  })
  yield* routes.pluginsLoaded(path)
  const client = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: Object.assign((input: RequestInfo | URL, init?: RequestInit) => routes.handler(new Request(input, init)), {
      preconnect: fetch.preconnect,
    }),
  })
  const location = { directory: path }
  return {
    path,
    connections: Effect.promise(() => client.rpc(NetworkConnectionsRpc).status({}, { location })),
    key: (integrationID: string, key: string) =>
      Effect.promise(() => client.integration.connect.key({ integrationID, key, location })),
  }
})

const model = { address: "http://model.example:8000/v1", ids: ["qwen"] }
const server = { package: "@opencode/ai/providers/openai-compatible", models: { qwen: { name: "qwen" } } }

it.live("on the Internet the page learns what the employee's contour would leave", () =>
  Effect.gen(function* () {
    const local = "http://127.0.0.1:1234/v1"
    const { connections, key } = yield* profile({
      loginom: "https://app.loginom.ai/?token=1",
      content: {
        providers: {
          [providerID(model.address)]: { ...server, name: "model.example:8000/v1", settings: { baseURL: model.address } },
          [providerID(local)]: { ...server, name: "127.0.0.1:1234/v1", settings: { baseURL: local } },
          relay: { ...server, name: "Relay", settings: { baseURL: "https://relay.example/v1" } },
          // The employee sent a cloud of the catalog to another address.
          groq: { name: "Groq", settings: { baseURL: "https://groq.example/v1" } },
        },
      },
    })
    yield* key("openai", "sk-fixture-key")
    const found = yield* connections
    expect(found.administrator).toBeUndefined()
    expect(found.loginom).toEqual({
      address: "https://app.loginom.ai/",
      stand: true,
      contour: "leaves",
      administrator: false,
      signedIn: true,
    })
    const rows = found.models.map(({ providerID: _, ...row }) => row).filter((row) => !row.name.startsWith("OpenCode"))
    expect(rows[0]).toEqual({ name: "OpenAI", local: false, contour: "leaves", administrator: false })
    expect(rows.slice(1).toSorted((left, right) => left.name.localeCompare(right.name))).toEqual([
      { name: "127.0.0.1:1234/v1", address: local, local: true, contour: "stays", administrator: false },
      { name: "Groq", address: "https://groq.example/v1", local: false, contour: "leaves", administrator: false },
      { name: "model.example:8000/v1", address: model.address, local: false, contour: "stays", administrator: false },
      { name: "Relay", address: "https://relay.example/v1", local: false, contour: "leaves", administrator: false },
    ])
    expect(JSON.stringify(found)).not.toContain("sk-fixture-key")
  }),
)

it.live("in the employee's contour a saved cloud is named as cut off", () =>
  Effect.gen(function* () {
    const { path, connections, key } = yield* profile({
      loginom: "https://loginom.example/app/",
      content: {
        providers: { [providerID(model.address)]: { ...server, name: "Company", settings: { baseURL: model.address } } },
      },
    })
    yield* key("openai", "sk-fixture-key")
    yield* key("exa", "exa-fixture-key")
    yield* Effect.promise(() => NetworkMode.save(path, "closed"))
    const found = yield* connections.pipe(
      Effect.repeat({
        until: (status) => status.models.length === 2 && status.models[0]?.contour === "leaves",
        times: 100,
        schedule: Schedule.spaced(20),
      }),
    )
    expect(found).toEqual({
      loginom: {
        address: "https://loginom.example/app/",
        stand: false,
        contour: "stays",
        administrator: false,
        signedIn: true,
      },
      models: [
        { providerID: "openai", name: "OpenAI", local: false, contour: "leaves", administrator: false },
        {
          providerID: providerID(model.address),
          name: "Company",
          address: model.address,
          local: false,
          contour: "stays",
          administrator: false,
        },
      ],
    })
  }),
)

it.live("the administrator's connections are named before the employee signs in", () =>
  Effect.gen(function* () {
    const fields = {
      network: "closed",
      loginom: "https://loginom.example/",
      models: [model],
      allowed: ["https://app.loginom.ai"],
    } as const
    const { connections, key } = yield* profile({ loginom: "https://app.loginom.ai/", content: {}, fields })
    const row = {
      providerID: providerID(model.address),
      name: "model.example:8000/v1",
      address: model.address,
      local: false,
      contour: "stays",
      administrator: true,
    } as const
    const loginom = { address: fields.loginom, stand: false, contour: "stays", administrator: true, signedIn: false } as const
    const administrator = { loginom: fields.loginom, models: [model], allowed: fields.allowed }
    expect(yield* connections).toEqual({ loginom, models: [{ ...row, withoutKey: true }], administrator })
    yield* key(row.providerID, "fixture-key")
    expect((yield* connections).models).toEqual([row])
  }),
)
