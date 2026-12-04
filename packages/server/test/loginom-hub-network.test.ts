import { expect, spyOn } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout } from "node:timers/promises"
import { Flag } from "@opencode/core/flag"
import { Effect, Schema } from "effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServiceHost } from "../../loginom-agent/src/host"
import { makeHubBundle, offlineCatalog } from "../../loginom-agent/test/fixture/hub-bundle"
import { testCatalog } from "../../loginom-agent/test/fixture/hub"
import { NetworkMode } from "../../product/src/network-mode"
import { MachinePolicy } from "../../product/src/policy"
import { serveRoutes } from "./fixture/routes"

const community = "community.clean-data"
const readStatus = Schema.decodeUnknownSync(Schema.Struct({ output: Schema.Struct({ status: Schema.String }) }))
const readTicket = Schema.decodeUnknownSync(Schema.Struct({ output: Schema.Struct({ ticket: Schema.String }) }))
const readSession = Schema.decodeUnknownSync(Schema.Struct({ data: Schema.Struct({ id: Schema.String }) }))

const boot = Effect.fnUntraced(function* () {
  const { path: root } = yield* tmpdirScoped("loginom-hub-network-")
  const resources = join(root, "resources")
  const file = join(root, "policy.json")
  let mode: NetworkMode.Mode = "online"
  const network = NetworkMode.live(root, async () => MachinePolicy.parse(JSON.stringify({ network: mode }), file))
  const { online, archive } = yield* Effect.promise(async () => {
    const online = await testCatalog(join(root, "online.sqlite"))(1)
    const offline = await offlineCatalog(join(root, "offline.sqlite"), 20)(1)
    await mkdir(join(resources, "hub"), { recursive: true })
    await writeFile(join(resources, "hub", "root.json"), online.root)
    await writeFile(join(resources, "hub", "offline-root.json"), offline.root)
    const archive = (await makeHubBundle(offline.files, ["clean-data"])).toString("base64")
    return { online, archive }
  })
  const requested = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const requests: string[] = []
  const hub = yield* Effect.acquireRelease(Effect.sync(() => Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname.slice(1)
      requests.push(path)
      if (path === "metadata/timestamp.json") {
        requested.resolve()
        await release.promise
      }
      const bytes = online.files.get(path)
      return bytes ? new Response(Buffer.from(bytes)) : new Response(null, { status: 404 })
    },
  })), (hub) => Effect.promise(async () => {
    release.resolve()
    await hub.stop(true)
  }))
  yield* Effect.acquireRelease(Effect.sync(() => {
    const send = globalThis.fetch
    const fetchHub: typeof fetch = Object.assign((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.origin === "https://hub.loginom.ai") return send(new URL(url.pathname, hub.url), init)
      return Promise.reject(new Error("Unexpected outbound request in Hub network test"))
    }, { preconnect: send.preconnect })
    return spyOn(globalThis, "fetch").mockImplementation(fetchHub)
  }), (mock) => Effect.sync(() => mock.mockRestore()))
  yield* Effect.acquireRelease(Effect.sync(() => {
    const previous = process.env.LOGINOM_AI_AGENT_RESOURCES
    process.env.LOGINOM_AI_AGENT_RESOURCES = resources
    return previous
  }), (previous) => Effect.sync(() => {
    if (previous === undefined) delete process.env.LOGINOM_AI_AGENT_RESOURCES
    else process.env.LOGINOM_AI_AGENT_RESOURCES = previous
  }))
  yield* Effect.acquireRelease(Effect.promise(() => ServiceHost.start({ data: root, liveNetwork: network })),
    () => Effect.promise(() => ServiceHost.close()))

  const server = yield* serveRoutes({
    app: { channel: "dev", version: "0.5.0" },
    config: { project: false, claude: false },
    database: { path: ":memory:" },
    models: { fetch: false, snapshot: false },
    fs: { filewatcher: false, fff: false },
    pluginPackages: false,
    fetch: () => Promise.reject(new Error("Unexpected model or config request in Hub network test")),
  })
  yield* server.pluginsLoaded(root)
  const post = async (path: string, body: object): Promise<unknown> => {
    const url = new URL(path, "http://localhost")
    url.searchParams.set("location[directory]", root)
    const response = await server.fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
    return response.json()
  }
  return {
    archive,
    requested: requested.promise,
    release: release.resolve,
    requests,
    async change(next: NetworkMode.Mode) {
      mode = next
      await network.snapshot()
    },
    rpc: (method: string, input: object = {}) => post(`/api/rpc/loginom.hub-catalog/${method}`, { input }),
    async create() {
      return readSession(await post("/api/session", { location: { directory: root } })).data.id
    },
    invoke: (id: string) => post(`/api/session/${id}/permission`, { action: "skill", resources: [community] }),
  }
})

it.live("Hub stops an in-flight catalog refresh when policy changes from online to device", () =>
  Effect.gen(function* () {
    const hub = yield* boot()
    yield* Effect.promise(async () => {
      const refresh = hub.rpc("list")
      await Promise.race([hub.requested, refresh.then((result) => { throw new Error(JSON.stringify(result)) })])
      await hub.change("device")
      const before = hub.requests.length
      const deadline = new AbortController()
      const cancelledWhileHeld = await Promise.race([
        refresh.then(() => true),
        // Release the fixture if cancellation never arrives, before the catalog's own eight-second timeout.
        setTimeout(3_000, false, { signal: deadline.signal }),
      ]).finally(() => {
        deadline.abort()
        hub.release()
      })
      const { output: { status } } = readStatus(await refresh)
      expect({ cancelledWhileHeld, status, furtherRequests: hub.requests.slice(before) }).toEqual({
        cancelledWhileHeld: true,
        status: "unavailable",
        furtherRequests: [],
      })
      expect(await hub.rpc("list")).toEqual({ output: { status: "disabled" } })
      expect(hub.requests).toHaveLength(before)
      await hub.change("online")
      expect(await hub.rpc("list")).toMatchObject({ output: { status: "ready" } })
    })
  }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, "hub_import")), 30_000)

it.live("offline import and invocation need admin approval after switching to device", () =>
  Effect.gen(function* () {
    const hub = yield* boot()
    yield* Effect.promise(async () => {
      const selection = { archive: hub.archive }
      const ticket = readTicket(await hub.rpc("previewBundle", selection)).output.ticket
      const pending = readTicket(await hub.rpc("previewBundle", selection)).output.ticket
      expect(await hub.rpc("installBundle", { ticket, accepted: true })).toMatchObject({
        output: [{ skillID: community, status: "ready" }],
      })
      const id = await hub.create()
      expect(await hub.invoke(id)).toMatchObject({ data: { effect: "allow" } })

      await hub.change("device")
      const [preview, installation, invocation] = await Promise.all([
        hub.rpc("previewBundle", selection), hub.rpc("installBundle", { ticket: pending, accepted: true }), hub.invoke(id),
      ])
      expect({ preview, installation, invocation }).toMatchObject({
        preview: { output: { items: [{ status: "blocked", reason: "policy" }] } },
        installation: { type: "blocked" },
        invocation: { data: { effect: "deny" } },
      })
      expect(await hub.rpc("installed")).toMatchObject({ output: { skills: [{ skillID: community, status: "blocked" }] } })

      await hub.change("online")
      expect(await hub.invoke(id)).toMatchObject({ data: { effect: "allow" } })
    })
  }).pipe(Effect.scoped, Effect.provideService(Flag.Overrides, "hub_import")), 30_000)
