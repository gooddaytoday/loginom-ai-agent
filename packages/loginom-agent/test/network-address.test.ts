import { afterEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import type { MachinePolicy } from "@loginom-ai-agent/product/policy"
import { Effect } from "effect"
import { connectionSettings } from "../src/connection-settings"
import { ServiceHost } from "../src/host"
import { modelServerHandlers } from "../src/model-server"
import { networkConnections } from "../src/network-connections"

const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run()
})

/** The two address forms of a server whose administrator's file holds `fields`, with a Host that accepts everything. */
async function forms(fields?: MachinePolicy.Fields, choice?: NetworkMode.Mode) {
  const data = await mkdtemp(join(tmpdir(), "network-address-"))
  cleanup.push(() => rm(data, { recursive: true, force: true }))
  if (choice) await NetworkMode.save(data, choice)
  const file = "policy.json"
  let current = fields
  const network = NetworkMode.live(() =>
    NetworkMode.read({ config: data }, async () =>
      current ? { state: "present", file, fields: current } : { state: "absent", file },
    ),
  )
  await network.snapshot()
  const checked: unknown[] = []
  const saved: string[] = []
  await ServiceHost.start({
    data,
    network,
    connect: async () => ({
      port: { postMessage() {}, on() {}, start() {} },
      close: async () => {},
      request: async (method, input) => {
        if (method === "connection.settings.check") checked.push(input)
        if (method === "connection.settings.check") return { validationId: "validation", expiresAt: 1 }
        return {
          revision: 1,
          generation: 1,
          url: "https://loginom.example/app/",
          username: "analyst",
          folder: "/analyst",
          hasPassword: false,
          state: "ready",
        }
      },
    }),
  })
  cleanup.push(async () => {
    network[Symbol.dispose]()
    await ServiceHost.close()
  })
  const settings = connectionSettings(undefined, { publicStandDisabled: () => network.current()?.mode === "closed" })
  const servers = modelServerHandlers({
    catalogAvailable: Effect.succeed(false),
    allowed: () => Effect.succeed(true),
    save: (id, provider) =>
      Effect.sync(() => {
        saved.push(String(provider.settings?.baseURL))
        return id
      }),
    remove: () => Effect.succeed(undefined),
  })
  const signal = AbortSignal.timeout(5_000)
  return {
    checked,
    saved,
    status: () => settings.status({}),
    use: () => settings.save({ validationId: "validation", revision: 1 }),
    change: (next: MachinePolicy.Fields) => {
      current = next
      return network.snapshot()
    },
    check: (url: string) =>
      settings.check({ revision: 1, url, username: "analyst", password: { operation: "empty" } }, { signal }),
    discover: (address: string) => Effect.runPromise(servers.discover({ address })),
    save: (address: string) => Effect.runPromise(servers.save({ address, models: ["model"] })),
  }
}

test("the administrator's list holds both address forms and is named in the refusal", async () => {
  const allowed = ["https://loginom.example", "http://127.0.0.2:1"]
  const form = await forms({ network: "closed", allowed })
  expect(await form.check("https://other.example/app/")).toEqual({ ok: false, issue: "addressNotAllowed" })
  expect(form.checked).toEqual([])
  expect(await form.check("https://loginom.example/app/")).toMatchObject({ ok: true })
  const refusal = { ok: false, issue: "modelServerAddressNotAllowed", allowed } as const
  expect(await form.discover("http://model.example:8000/v1")).toEqual(refusal)
  expect(await form.save("http://192.0.2.1:8000/v1")).toEqual(refusal)
  expect(form.saved).toEqual([])
  expect(await form.save("http://127.0.0.2:1/v1")).toMatchObject({ ok: true })
})

test("the form takes only Loginom the administrator named, however deep the server opens it", async () => {
  const fields = { network: "closed", loginom: "https://loginom.example/", allowed: ["https://other.example"] } as const
  const form = await forms(fields)
  expect(await form.status()).toMatchObject({ ok: true, value: { administratorAddress: fields.loginom } })
  expect(await form.check("https://other.example/app/")).toEqual({ ok: false, issue: "addressNotAllowed" })
  expect(form.checked).toEqual([])
  expect(await form.check("https://loginom.example/app/")).toMatchObject({ ok: true })

  // The file changes between the check and the save.
  await form.change({ ...fields, loginom: "https://loginom.example/second/" })
  expect(await form.use()).toEqual({ ok: false, issue: "addressNotAllowed" })
  await form.change(fields)
  expect(await form.use()).toMatchObject({ ok: true })
})

test("the public stand is open in the contour once the administrator lists it", async () => {
  const form = await forms({ network: "closed", allowed: ["https://app.loginom.ai"] })
  expect(await form.check("https://app.loginom.ai/")).toMatchObject({ ok: true })
  expect(form.checked).toHaveLength(1)
})

test("without the administrator's file the contour takes a new address, but not the public stand", async () => {
  const form = await forms(undefined, "closed")
  expect(await form.check("https://other.example/app/")).toMatchObject({ ok: true })
  expect(await form.save("http://192.0.2.1:8000/v1")).toMatchObject({ ok: true })
  expect(await form.check("https://app.loginom.ai/")).toEqual({ ok: false, issue: "publicStandClosed" })
  const refusal = { ok: false, issue: "modelServerAddressNotAllowed", allowed: [] } as const
  expect(await form.discover("https://api.openai.com/v1")).toEqual(refusal)
  expect(await form.save("https://api.openai.com/v1")).toEqual(refusal)
})

test("the administrator's «Интернет» accepts any address", async () => {
  const form = await forms({ network: "online" })
  expect(await form.check("https://app.loginom.ai/")).toMatchObject({ ok: true })
  expect(await form.save("http://192.0.2.1:8000/v1")).toMatchObject({ ok: true })
})

test("OpenCode's free catalog is told apart from an account of the same provider", async () => {
  const network = NetworkMode.live(async () => ({ mode: "online", allowed: [], managed: false, policy: { state: "absent", file: "" } }))
  const catalog = { id: "opencode", name: "OpenCode Zen", cloud: true }
  const shown = async (key: boolean) => (await networkConnections(network, { config: "/nowhere" }, [{ ...catalog, key }])).models
  expect(await shown(false)).toMatchObject([{ providerID: "opencode", free: true }])
  expect((await shown(true))[0]).not.toHaveProperty("free")
  network[Symbol.dispose]()
})
