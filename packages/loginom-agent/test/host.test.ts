import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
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
