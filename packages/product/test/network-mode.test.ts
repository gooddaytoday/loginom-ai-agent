import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { NetworkMode } from "../src/network-mode"
import { MachinePolicy } from "../src/policy"

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})
const serverID = `loginom-model-server-${"a".repeat(64)}`
const absent: MachinePolicy.Result = { state: "absent", file: "policy.json" }

async function profile() {
  const root = await mkdtemp(path.join(tmpdir(), "loginom-network-"))
  roots.push(root)
  const config = path.join(root, "config")
  const connection = NetworkMode.connectionDirectory(root)
  await mkdir(config)
  await mkdir(connection, { recursive: true })
  let policy: MachinePolicy.Result = absent
  return {
    config,
    connection,
    write: (name: string, value: unknown) =>
      writeFile(path.join(config, name), typeof value === "string" ? value : JSON.stringify(value)),
    loginom: (url: string) => writeFile(path.join(connection, "connection.json"), JSON.stringify({ url })),
    administrator: (value: MachinePolicy.Fields | MachinePolicy.Issue | undefined) => {
      const file = "policy.json"
      policy =
        value === undefined
          ? absent
          : typeof value === "string"
            ? { state: "invalid", file, issue: value }
            : { state: "present", file, fields: value }
    },
    read: async () => {
      const { policy: _, ...snapshot } = await NetworkMode.read({ config, connection }, async () => policy)
      return snapshot
    },
    live: () => NetworkMode.live(() => NetworkMode.read({ config, connection }, async () => policy), 10),
  }
}

const online = { mode: "online", allowed: [], managed: false } as const

describe("the snapshot", () => {
  test("the Internet is the default, and retired values do not count", async () => {
    const files = await profile()
    expect(await files.read()).toEqual(online)
    await files.write("loginom-ai-agent.json", { network: "organization" })
    await files.write("loginom-ai-agent.jsonc", `{\n  // comment\n  "network": "intranet",\n}`)
    expect(await files.read()).toEqual(online)
  })

  test("the administrator's connections open their servers and reach the service whole", async () => {
    const files = await profile()
    const fields = {
      network: "closed",
      loginom: "https://loginom.example/app/",
      models: [{ address: "http://model.example:8000/v1", ids: ["qwen3-32b"] }],
      allowed: ["https://chatgpt.example"],
    } as const
    const snapshot = await NetworkMode.read(files, async () => ({ state: "present", file: "policy.json", fields }))
    expect(snapshot).toMatchObject({
      mode: "closed",
      managed: true,
      allowed: ["https://loginom.example", "http://model.example:8000", "https://chatgpt.example"],
      connections: { loginom: fields.loginom, models: fields.models },
    })
  })

  test("the employee's contour lists the saved Loginom and own servers, not the public stand or the cloud", async () => {
    const files = await profile()
    await files.loginom("https://loginom.example/app/?x=1")
    await files.write("loginom-ai-agent.json", {
      providers: {
        [serverID]: { settings: { baseURL: "http://model.example:8000/v1" } },
        openai: { settings: { baseURL: "https://api.openai.example/v1" } },
      },
    })
    await NetworkMode.save(files.config, "closed")
    expect(await files.read()).toEqual({
      mode: "closed",
      allowed: ["https://loginom.example", "http://model.example:8000"],
      collects: true,
      managed: false,
    })
    // A removed server leaves the list, a public stand never enters it.
    await files.write("loginom-ai-agent.json", {})
    await files.loginom("https://app.loginom.ai")
    expect(await files.read()).toEqual({ mode: "closed", allowed: [], collects: true, managed: false })
    await NetworkMode.save(files.config, "online")
    expect(await files.read()).toEqual(online)
    expect((await readdir(files.config)).sort()).toEqual(["loginom-ai-agent.json", "network.json"])
  })

  test("the old «Только этот компьютер» opens no address until a person chooses again", async () => {
    const files = await profile()
    await files.loginom("https://loginom.example")
    await files.write("loginom-ai-agent.json", { network: "device" })
    expect(await files.read()).toEqual({ mode: "closed", allowed: [], managed: false })
    await NetworkMode.save(files.config, "closed")
    expect(await files.read()).toEqual({ mode: "closed", allowed: ["https://loginom.example"], collects: true, managed: false })
  })

  test("a settings file that does not parse closes the network and is named", async () => {
    const files = await profile()
    await files.write("loginom-ai-agent.jsonc", `{ "network": "online"`)
    const file = path.join(files.config, "loginom-ai-agent.jsonc")
    expect(await files.read()).toEqual({
      mode: "closed",
      allowed: [],
      managed: false,
      issue: { file, reason: "settings" },
    })
  })

  test("the administrator's file outranks the employee's choice", async () => {
    const files = await profile()
    await files.loginom("https://loginom.example")
    await NetworkMode.save(files.config, "closed")
    files.administrator({ network: "online" })
    expect(await files.read()).toEqual({ mode: "online", allowed: [], managed: true })
    await NetworkMode.save(files.config, "online")
    files.administrator({ network: "closed", allowed: ["https://other.example"] })
    expect(await files.read()).toEqual({ mode: "closed", allowed: ["https://other.example"], managed: true })
    files.administrator({ network: "closed" })
    expect(await files.read()).toEqual({ mode: "closed", allowed: [], managed: true })
    files.administrator({ network: "device", allowed: ["https://other.example"] })
    expect(await files.read()).toEqual({ mode: "closed", allowed: [], managed: true })
    files.administrator("permissions")
    expect(await files.read()).toEqual({
      mode: "closed",
      allowed: [],
      managed: true,
      issue: { file: "policy.json", reason: "permissions" },
    })
    // Update settings alone lock nothing.
    files.administrator({ updates: "off" })
    expect(await files.read()).toEqual(online)
  })
})

test.each([
  ["https://loginom.example/app?x=1", true],
  ["https://LOGINOM.example:443/", true],
  ["wss://loginom.example/socket", true],
  ["http://model.example:8000/v1/chat", true],
  ["ws://model.example:8000/live", true],
  ["http://192.0.2.10/", true],
  ["http://loginom.example/", false],
  ["ws://loginom.example/", false],
  ["https://loginom.example:8443/", false],
  ["https://loginom.example.evil.example/", false],
  ["https://evil-loginom.example/", false],
  ["https://sub.loginom.example/", false],
  ["https://loginom.example@evil.example/", false],
  ["https://loginom.example./", false],
  ["http://model.example/", false],
  ["http://192.0.2.11/", false],
  ["http://10.0.0.5/", false],
  ["http://localhost:4096/", true],
  ["http://127.0.0.1:4096/", true],
  ["http://127.8.9.10/", true],
  ["ws://[::1]:9222/devtools", true],
  ["http://127.0.0.1.example/", false],
  ["http://localhost.example/", false],
  ["data:text/plain,x", true],
  ["blob:https://evil.example/1", true],
  ["file:///etc/hosts", true],
  ["file://share.example/folder", false],
  ["ftp://loginom.example/", false],
  ["ssh://loginom.example/", false],
  ["not an address", false],
])("the contour's check of %s is %p", (target, expected) => {
  const network = {
    mode: "closed",
    allowed: ["https://loginom.example", "http://model.example:8000", "http://192.0.2.10"],
  } as const
  expect(NetworkMode.allows(network, target)).toBe(expected)
  expect(NetworkMode.allows({ mode: "online", allowed: [] }, target)).toBe(true)
})

test("a form offers a new address only where saving it extends the list", () => {
  const own = { mode: "closed", allowed: ["https://loginom.example"], collects: true } as const
  expect(NetworkMode.accepts(own, "https://new.example/app")).toBe(true)
  expect(NetworkMode.accepts(own, "https://app.loginom.ai/")).toBe(false)
  // A cloud is the Internet however it is entered; only the administrator's list opens one.
  expect(NetworkMode.accepts(own, "https://api.openai.com/v1")).toBe(false)
  expect(NetworkMode.accepts({ mode: "closed", allowed: ["https://api.openai.com"] }, "https://api.openai.com/v1")).toBe(true)
  expect(NetworkMode.accepts(own, "ftp://new.example/")).toBe(false)
  const fixed = { mode: "closed", allowed: ["https://loginom.example"] } as const
  expect(NetworkMode.accepts(fixed, "https://loginom.example/app")).toBe(true)
  expect(NetworkMode.accepts(fixed, "https://new.example/app")).toBe(false)
  expect(NetworkMode.accepts({ mode: "online", allowed: [] }, "https://app.loginom.ai/")).toBe(true)
})

describe("a running process", () => {
  test("refuses, names only the address, and ends a request the administrator no longer allows", async () => {
    const files = await profile()
    using network = files.live()
    const cloud = await network.admit("https://cloud.example/v1?key=secret")
    const local = await network.admit("http://127.0.0.1:1/")
    files.administrator({ network: "closed", allowed: ["https://loginom.example"] })
    const deadline = Date.now() + 2_000
    while (!cloud.aborted && Date.now() < deadline) await Bun.sleep(5)
    expect(cloud.reason).toBeInstanceOf(NetworkMode.ClosedError)
    expect(String(cloud.reason)).toContain("https://cloud.example")
    expect(String(cloud.reason)).not.toContain("secret")
    expect(local.aborted).toBe(false)
    await expect(network.admit("https://cloud.example/")).rejects.toBeInstanceOf(NetworkMode.ClosedError)
    expect((await network.admit("https://loginom.example/")).aborted).toBe(false)
  })

  test("a settings file caught half-written closes nothing; the administrator's file still does", async () => {
    const files = await profile()
    using network = files.live()
    const cloud = await network.admit("https://cloud.example/")
    await files.write("loginom-ai-agent.jsonc", `{ "providers": {`)
    expect((await network.snapshot()).mode).toBe("online")
    expect(cloud.aborted).toBe(false)
    files.administrator("syntax")
    expect((await network.snapshot()).mode).toBe("closed")
    expect(cloud.aborted).toBe(true)
  })

  test("an address a form tries is open meanwhile, unless the administrator's list decides", async () => {
    const files = await profile()
    await NetworkMode.save(files.config, "closed")
    using network = files.live()
    await network.snapshot()
    const model = "http://model.example:8000/v1/models"
    let tried: AbortSignal
    {
      using _attempt = network.attempt(model)
      tried = await network.admit(model)
      expect(network.allows(model)).toBe(true)
      expect((await network.snapshot()).allowed).toEqual([])
      expect(tried.aborted).toBe(false)
      await expect(network.admit("http://model.example:8001/")).rejects.toBeInstanceOf(NetworkMode.ClosedError)
    }
    expect(tried.reason).toBeInstanceOf(NetworkMode.ClosedError)
    await expect(network.admit(model)).rejects.toBeInstanceOf(NetworkMode.ClosedError)
    using _stand = network.attempt("https://app.loginom.ai/")
    await expect(network.admit("https://app.loginom.ai/")).rejects.toBeInstanceOf(NetworkMode.ClosedError)
    using _late = network.attempt(model)
    files.administrator({ network: "closed", allowed: ["https://loginom.example"] })
    await expect(network.admit(model)).rejects.toBeInstanceOf(NetworkMode.ClosedError)
  })

  test("started in the contour, it stays there until a restart but takes new addresses", async () => {
    const files = await profile()
    await NetworkMode.save(files.config, "closed")
    using network = files.live()
    const changes: NetworkMode.Snapshot[] = []
    network.onChange((snapshot) => void changes.push(snapshot))
    await expect(network.admit("https://loginom.example/")).rejects.toBeInstanceOf(NetworkMode.ClosedError)
    await files.loginom("https://loginom.example")
    expect((await network.admit("https://loginom.example/")).aborted).toBe(false)
    expect(changes.at(-1)?.allowed).toEqual(["https://loginom.example"])
    await NetworkMode.save(files.config, "online")
    expect(await network.snapshot()).toMatchObject({
      mode: "closed",
      allowed: ["https://loginom.example"],
      restart: true,
    })
  })
})
