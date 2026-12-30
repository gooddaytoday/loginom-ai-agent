import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import { bundledNodeRelativePath } from "../src/bundled-node"
import { ServiceHost } from "../src/host"

test("an unready Host does not prevent an empty package inventory", async () => {
  const data = await mkdtemp(join(tmpdir(), "loginom-inventory-"))
  try {
    await ServiceHost.start({
      data,
      connect: async () => { throw new Error("Host unavailable") },
    })
    expect(await ServiceHost.packageInventory()).toEqual([])
  } finally {
    await ServiceHost.close()
    await rm(data, { recursive: true, force: true })
  }
})

test("«Открыть чат» still works when the conversation's folder was unloaded, «Остановить» is only for its own", async () => {
  const data = await mkdtemp(join(tmpdir(), "loginom-panel-"))
  const messages: ((event: { data: unknown }) => void)[] = []
  const click = async (action: string) => {
    for (const listener of messages) listener({ data: { event: "window.panel", data: { sessionID: "ses_1", action } } })
    await Bun.sleep(5)
  }
  const heard: string[] = []
  const folder = (name: string, owns: boolean) =>
    ServiceHost.windows.onPanelAction(async (_, action, adopted) => {
      if (!adopted && !owns) return false
      heard.push(`${name}:${action}`)
      return true
    })
  try {
    await ServiceHost.start({
      data,
      connect: async () => ({
        port: {
          postMessage: () => {},
          on: (_: string, listener: (event: { data: unknown }) => void) => void messages.push(listener),
          start: () => {},
        },
        close: async () => {},
      }),
    })
    while (!ServiceHost.connected()) await Bun.sleep(1)
    const other = folder("other", false)
    const own = folder("own", true)
    await click("chat")
    await click("stop")
    expect(heard).toEqual(["own:chat", "own:stop"])

    own()
    await click("chat")
    await click("stop")
    expect(heard).toEqual(["own:chat", "own:stop", "other:chat"])
    other()
    await click("chat")
    expect(heard).toHaveLength(3)
  } finally {
    await ServiceHost.close()
    await rm(data, { recursive: true, force: true })
  }
})

// A Host process that refuses the first two network changes and records every one.
const forgetfulHost = (directory: string) => `
import {appendFileSync} from 'node:fs';
let refused = 0;
process.on('message', m => {
  if (m.method === 'start') return process.send({id: m.id, result: {protocol: 1, ready: true, pid: process.pid}});
  if (m.method === 'network.set') {
    appendFileSync(${JSON.stringify(join(directory, "network.jsonl"))}, JSON.stringify(m.input) + '\\n');
    if (refused++ < 2) return process.send({id: m.id, error: 'LOGINOM_HOST_REQUEST_FAILED'});
    return process.send({id: m.id, result: {}});
  }
  if (m.method === 'close') process.send({id: m.id, result: {closed: true}}, () => process.exit(0));
});`

test("the Host hears of a closed network even if it missed the first messages", async () => {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const data = await mkdtemp(join(tmpdir(), "loginom-network-"))
  const resources = join(data, "resources")
  const online = { mode: "online", allowed: [], managed: false, policy: { state: "absent", file: "" } } as const
  let saved: NetworkMode.Snapshot = online
  const network = NetworkMode.live(async () => saved, 10)
  const heard = async () =>
    (await readFile(join(data, "network.jsonl"), "utf8").catch(() => ""))
      .split("\n").filter(Boolean).map((line) => JSON.parse(line).allowed)
  const until = async (count: number) => {
    for (let i = 0; i < 400 && (await heard()).length < count; i++) await Bun.sleep(10)
    return heard()
  }
  try {
    await mkdir(join(resources, "bin"), { recursive: true })
    await mkdir(join(resources, "host"))
    await symlink(node, join(resources, bundledNodeRelativePath()))
    await writeFile(join(resources, "host", "node-host.mjs"), forgetfulHost(data))
    await ServiceHost.start({ data, resources, network })
    for (let i = 0; i < 400 && !ServiceHost.connected(); i++) await Bun.sleep(10)
    saved = { ...online, mode: "closed", allowed: ["https://loginom.example"] }
    await until(1)
    // A newer snapshot replaces the one that did not get through.
    saved = { ...saved, allowed: ["https://loginom.example", "https://login.example"] }
    const messages = await until(3)
    const both = ["https://loginom.example", "https://login.example"]
    expect(messages).toEqual([["https://loginom.example"], both, both])
    // Once confirmed, it is not repeated.
    await Bun.sleep(700)
    expect(await heard()).toEqual(messages)
  } finally {
    network[Symbol.dispose]()
    await ServiceHost.close()
    await rm(data, { recursive: true, force: true })
  }
})

// A Host process that says which one it is, takes leases and ends when told to.
const mortalHost = `
let leases = 0;
process.on('message', m => {
  if (m.method === 'start') return process.send({id: m.id, result: {protocol: 1, ready: true, pid: process.pid}});
  if (m.method === 'connection.status') return process.send({id: m.id, result: {pid: process.pid, network: m.input}});
  if (m.method === 'acquire') return process.send({id: m.id, result: {generation: ++leases}});
  if (m.method === 'die') process.exit(1);
  if (m.method === 'close') return process.send({id: m.id, result: {closed: true}}, () => process.exit(0));
  process.send({id: m.id, result: {}});
});`

async function mortal(script: string, restart?: { delays: readonly number[]; steady: number }) {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const data = await mkdtemp(join(tmpdir(), "loginom-restart-"))
  const resources = join(data, "resources")
  await mkdir(join(resources, "bin"), { recursive: true })
  await mkdir(join(resources, "host"))
  await symlink(node, join(resources, bundledNodeRelativePath()))
  await writeFile(join(resources, "host", "node-host.mjs"), script)
  await ServiceHost.start({ data, resources, ...(restart && { restart }) })
  return {
    data,
    pid: async () => ((await ServiceHost.connectionSettings.request("connection.status", {})) as { pid: number }).pid,
    die: () => ServiceHost.connectionSettings.request("die", {}).catch((error: Error) => error.message),
    async [Symbol.asyncDispose]() {
      await ServiceHost.close().catch(() => undefined)
      await rm(data, { recursive: true, force: true })
    },
  }
}

const settles = async (ready: () => boolean) => {
  for (let i = 0; i < 600 && !ready(); i++) await Bun.sleep(10)
  return ready()
}

test("a Host that ended is started again, and what it held does not reach the new one", async () => {
  await using host = await mortal(mortalHost)
  const first = await host.pid()
  const lease = (await ServiceHost.acquire("ses_1"))!
  expect(ServiceHost.lost(lease)).toBe(false)
  let windows = 0
  const stop = ServiceHost.windows.onChanged(() => void windows++)

  expect(await host.die()).toBe("LOGINOM_HOST_CLOSED")
  // Nothing says «ready» while there is no Host.
  expect(ServiceHost.connected()).toBe(false)
  expect(ServiceHost.connectionSettings.startup()).toBe("starting")
  expect(windows).toBe(1)
  stop()

  // A request made meanwhile waits for the new Host.
  const second = await host.pid()
  expect(second).not.toBe(first)
  expect(ServiceHost.connected()).toBe(true)
  expect(ServiceHost.lost(lease)).toBe(true)
  await expect(lease.tools()).rejects.toThrow("LOGINOM_HOST_CLOSED")
  await ServiceHost.release(lease).catch(() => undefined)
  expect(ServiceHost.lost((await ServiceHost.acquire("ses_1"))!)).toBe(false)
  // Only the record of the lease in use is left.
  expect(await readdir(join(host.data, "loginom", "leases"))).toHaveLength(1)
})

test("a Host that keeps ending is given up with its reason, and closing does not wait for the next try", async () => {
  const once = mortalHost.replace("let leases = 0;", "let leases = 0; setTimeout(() => process.exit(1), 60);")
  {
    await using _host = await mortal(once, { delays: [0, 5, 5], steady: 60_000 })
    expect(await settles(() => typeof ServiceHost.connectionSettings.startup() === "object")).toBe(true)
    expect(ServiceHost.connectionSettings.startup()).toEqual({ reason: "LOGINOM_HOST_CLOSED" })
    await expect(ServiceHost.connectionSettings.request("connection.status", {})).rejects.toThrow("LOGINOM_HOST_NOT_READY")
    // «Попробовать ещё раз» is worth pressing.
    ServiceHost.connectionSettings.retry()
    expect(ServiceHost.connectionSettings.startup()).toBe("starting")
    expect(await settles(() => ServiceHost.connected())).toBe(true)
  }
  const started = performance.now()
  {
    await using _host = await mortal(once, { delays: [60_000], steady: 60_000 })
    expect(await settles(() => ServiceHost.connected())).toBe(true)
    expect(await settles(() => !ServiceHost.connected())).toBe(true)
  }
  expect(performance.now() - started).toBeLessThan(10_000)
})

