import { afterAll, beforeAll, expect, test } from "bun:test"
import { constants } from "node:fs"
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { credentials } from "../src/connection/credentials"
import { connectionStore } from "../src/connection/connection-store"
import { hostErrorText } from "../src/errors"
import { createLoginomHost, type HostNetwork } from "../src/host"

// A Runtime that records what the Host asks of it. `state.json` is the package a person sees in its window.
const runtime = (directory: string) => `
import {appendFileSync, existsSync, readFileSync, writeFileSync} from 'node:fs';
const hold = ${JSON.stringify(join(directory, "hold"))}, failing = ${JSON.stringify(join(directory, "fail-restrict"))};
const log = entry => appendFileSync(${JSON.stringify(join(directory, "runtime.jsonl"))}, JSON.stringify(entry) + '\\n');
const state = () => JSON.parse(readFileSync(${JSON.stringify(join(directory, "state.json"))}, 'utf8'));
process.on('message', m => {
  const reply = result => process.send({id: m.id, result});
  if (m.operation === 'start') {
    log({start: m.input.connection.url, network: m.input.network ?? null, validation: m.input.validation === true});
    if (m.input.validation) return reply({protocol: 1, generation: m.input.generation, checked: true});
    const ready = () => {
      if (!process.connected) return;
      if (existsSync(hold)) return setTimeout(ready, 10);
      reply({protocol: 1, generation: m.input.generation, chat: m.input.chat, ready: true, windowOpenedAt: 1});
      if (!m.input.packageView) process.send({windowSnapshot: {openedAt: 1, state: 'open', package: null}});
    };
    return ready();
  }
  log({operation: m.operation, input: m.input ?? null});
  if (m.operation === 'restrictNetwork') {
    const left = existsSync(failing) ? Number(readFileSync(failing, 'utf8')) : 0;
    if (left) { writeFileSync(failing, String(left - 1)); return process.send({id: m.id, error: 'LOGINOM_REQUEST_INVALID'}); }
    return reply(true);
  }
  if (m.operation === 'closePackageView') return reply('closed');
  if (m.operation === 'packageState') return reply(state());
  if (m.operation === 'packageAction') return reply({status: state().modified === true ? 'blocked' : 'closed'});
  if (m.operation === 'close') process.send({id: m.id, result: {closed: true}}, () => process.disconnect());
});`
const knowledge = `process.on('message', m => {
  if (m.operation === 'start') process.send({id:m.id,result:{protocol:1,generation:m.input.generation,started:true}});
  if (m.operation === 'list') process.send({id:m.id,result:{tools:[]}});
  if (m.operation === 'close') process.send({id:m.id,result:{closed:true}},()=>process.disconnect());
});`

const address = "https://loginom.example/app/"
const session = "ses_network"
let shared = ""
beforeAll(async () => {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  shared = await mkdtemp(join(tmpdir(), "loginom-host-network-"))
  await copyFile(node, join(shared, "node"), constants.COPYFILE_FICLONE)
})
afterAll(() => rm(shared, { recursive: true, force: true }))

async function fixture(network?: HostNetwork) {
  const directory = await mkdtemp(join(shared, "case-"))
  const resources = join(directory, "resources")
  const root = join(directory, "profile")
  await mkdir(join(resources, "bin"), { recursive: true })
  await mkdir(join(resources, "runtime/src"), { recursive: true })
  await copyFile(join(shared, "node"), join(resources, "bin", process.platform === "win32" ? "node.exe" : "node"), constants.COPYFILE_FICLONE)
  await writeFile(join(resources, "resource-manifest.json"), "{}")
  await writeFile(join(resources, "runtime/src/knowledge-entry.mjs"), knowledge)
  await writeFile(join(resources, "runtime/src/managed-entry.mjs"), runtime(directory))
  const show = (state: { open: boolean; modified: boolean | null; path?: string }) =>
    writeFile(join(directory, "state.json"), JSON.stringify({ path: null, targetId: state.open ? "target" : null, ...state }))
  await show({ open: false, modified: null })
  const codec = credentials("linux")
  const store = connectionStore(join(root, "connection"), codec)
  await store.stage({ generation: 1, revision: 1, url: address, urlSource: "explicit", username: "analyst", apiKey: "", password: "" })
  await store.activate(1)
  const host = await createLoginomHost({
    root, resources, codec, environment: {}, desktopWindow: true, headless: false, network, retireInterval: 20,
  })
  await host.settled()
  for (let i = 0; i < 200 && (await host.api.status()).state !== "ready"; i++) await Bun.sleep(10)
  const log = async () =>
    (await readFile(join(directory, "runtime.jsonl"), "utf8").catch(() => ""))
      .split("\n").filter(Boolean).map((line): Record<string, unknown> => JSON.parse(line))
  const hold = (held: boolean) => (held ? writeFile(join(directory, "hold"), "") : rm(join(directory, "hold"), { force: true }))
  return {
    host,
    show,
    log,
    /** Keeps the next browsers from getting ready. */
    hold,
    failRestrictions: (times: number) => writeFile(join(directory, "fail-restrict"), String(times)),
    open: () => host.runtime(1, new Bun.CryptoHasher("sha256").update(session).digest("hex"), session),
    until: async (done: () => Promise<boolean>) => {
      for (let i = 0; i < 300; i++) {
        if (await done()) return true
        await Bun.sleep(10)
      }
      return false
    },
    [Symbol.asyncDispose]: () => host.close().catch(() => undefined),
  }
}

const candidate = (url: string) => ({ revision: 1, url, username: "analyst", password: { operation: "empty" as const } })

test("on the Internet a browser starts without a list of servers", async () => {
  await using f = await fixture()
  await f.open()
  expect(await f.log()).toEqual([{ start: address, network: null, validation: false }])
})

test("in the contour every browser gets the allowed servers and Loginom's own", async () => {
  await using f = await fixture({ mode: "closed", allowed: ["https://loginom.example", "https://login.example"] })
  await f.host.api.check(candidate(address))
  await f.open()
  const network = { allowed: ["https://loginom.example", "https://login.example"] }
  expect(await f.log()).toEqual([
    expect.objectContaining({ validation: true, network }),
    expect.objectContaining({ operation: "close" }),
    { start: address, network, validation: false },
  ])
})

test("a Loginom address outside the contour is refused by name before any process starts", async () => {
  await using f = await fixture({ mode: "closed", allowed: ["https://other.example"] })
  await expect(f.host.api.check(candidate("https://loginom.example/app/"))).rejects.toThrow("LOGINOM_NETWORK_CLOSED")
  const refused = await f.open().then(() => undefined, (error: unknown) => error)
  expect(hostErrorText(refused)).toContain("LOGINOM_NETWORK_CLOSED")
  expect(hostErrorText(refused)).toContain("https://loginom.example")
  expect(await f.log()).toEqual([])
  expect(await f.host.probe(AbortSignal.timeout(1000))).toEqual({ reachable: false })
})

test("without an administrator's list the form checks a new Loginom, but not the public stand", async () => {
  await using f = await fixture({ mode: "closed", allowed: ["https://loginom.example"], collects: true })
  await f.host.api.check(candidate("https://new.example:8443/app/"))
  expect((await f.log())[0]).toMatchObject({ network: { allowed: ["https://loginom.example", "https://new.example:8443"] } })
  await expect(f.host.api.check(candidate("https://app.loginom.ai/app/"))).rejects.toThrow("LOGINOM_NETWORK_CLOSED")
})

test("a window opened on the Internet is cut off at once and closes when its package is safe", async () => {
  await using f = await fixture()
  await f.open()
  await f.show({ open: true, modified: true, path: "/analyst/work.lgp" })
  await f.host.setNetwork({ mode: "closed", allowed: ["https://loginom.example"] })
  const cut = { operation: "restrictNetwork", input: { allowed: ["https://loginom.example"] } }
  expect((await f.log())[1]).toEqual(cut)
  // Unsaved work: the window stays, and the application is told to ask.
  expect(await f.until(async () => (await f.host.listWindows())[0]?.leaving === true)).toBe(true)
  await Bun.sleep(100)
  expect((await f.log()).filter((entry) => entry.operation === "packageAction" || entry.operation === "close")).toEqual([])
  await f.show({ open: true, modified: false, path: "/analyst/work.lgp" })
  expect(await f.until(async () => (await f.log()).some((entry) => entry.operation === "close"))).toBe(true)
  expect((await f.log()).find((entry) => entry.operation === "packageAction")?.input).toEqual({
    path: "/analyst/work.lgp", decision: "clean", close: true, targetId: "target",
  })
  expect(await f.until(async () => (await f.host.listWindows()).length === 0)).toBe(true)
  // The next window is born inside the contour and stays.
  await f.show({ open: false, modified: null })
  await f.open()
  await Bun.sleep(100)
  expect((await f.log()).at(-1)).toMatchObject({ start: address, network: { allowed: ["https://loginom.example"] } })
  expect((await f.host.listWindows())[0]).not.toHaveProperty("leaving")
})

test("the agent's turn ends before its window closes", async () => {
  await using f = await fixture()
  const chat = new Bun.CryptoHasher("sha256").update(session).digest("hex")
  await f.open()
  f.host.turn("turn", chat, true)
  await f.host.setNetwork({ mode: "closed", allowed: ["https://loginom.example"] })
  await Bun.sleep(150)
  expect((await f.log()).map((entry) => entry.operation).filter(Boolean)).toEqual(["restrictNetwork"])
  expect((await f.host.listWindows())[0]).not.toHaveProperty("leaving")
  f.host.turn("turn", chat, false)
  expect(await f.until(async () => (await f.log()).some((entry) => entry.operation === "close"))).toBe(true)
})

test("once Loginom itself is refused, the agent stops and the window waits only for the person", async () => {
  await using f = await fixture({ mode: "closed", allowed: ["https://loginom.example"] })
  await f.open()
  await f.show({ open: true, modified: true, path: null as never })
  await f.host.setNetwork({ mode: "closed", allowed: ["https://other.example"] })
  await expect(f.open()).rejects.toThrow("LOGINOM_NETWORK_CLOSED")
  // Its own server stays open, or the package could not be saved.
  expect((await f.log())[1]).toEqual({
    operation: "restrictNetwork", input: { allowed: ["https://other.example", "https://loginom.example"] },
  })
  expect(await f.until(async () => (await f.host.listWindows())[0]?.leaving === true)).toBe(true)
  // The administrator allows it again: the window may stay.
  await f.host.setNetwork({ mode: "closed", allowed: ["https://loginom.example"] })
  expect((await f.host.listWindows())[0]).not.toHaveProperty("leaving")
  await f.open()
})

test("a server that leaves the list is cut off without closing the window", async () => {
  await using f = await fixture({ mode: "closed", allowed: ["https://loginom.example", "http://model.example:8000"] })
  await f.open()
  await f.host.setNetwork({ mode: "closed", allowed: ["https://loginom.example"] })
  await Bun.sleep(100)
  expect((await f.log()).slice(1)).toEqual([{ operation: "restrictNetwork", input: { allowed: ["https://loginom.example"] } }])
  expect(await f.host.listWindows()).toHaveLength(1)
})

test("a window still starting when the contour closes starts again inside it", async () => {
  await using f = await fixture()
  await f.hold(true)
  const opening = f.open()
  expect(await f.until(async () => (await f.log()).length === 1)).toBe(true)
  await f.host.setNetwork({ mode: "closed", allowed: ["https://loginom.example"] })
  await f.hold(false)
  expect(await opening).toMatchObject({ network: { allowed: ["https://loginom.example"] } })
  expect(await f.log()).toEqual([
    { start: address, network: null, validation: false },
    expect.objectContaining({ operation: "close" }),
    { start: address, network: { allowed: ["https://loginom.example"] }, validation: false },
  ])
  // Born inside, it has nothing to be cut off from and no reason to leave.
  await Bun.sleep(100)
  expect(await f.log()).toHaveLength(3)
})

test("a starting window whose Loginom is refused ends with the reason", async () => {
  await using f = await fixture()
  await f.hold(true)
  const opening = f.open().then(() => undefined, (error: unknown) => hostErrorText(error))
  expect(await f.until(async () => (await f.log()).length === 1)).toBe(true)
  await f.host.setNetwork({ mode: "closed", allowed: ["https://other.example"] })
  expect(await opening).toContain("https://loginom.example")
  expect((await f.log()).filter((entry) => "start" in entry)).toHaveLength(1)
})

test("a package view that is starting or open does not stay on the Internet", async () => {
  await using f = await fixture()
  const closed = { mode: "closed", allowed: ["https://loginom.example"] } as const
  await f.hold(true)
  const opening = f.host.openPackageView(1, "/analyst/view.lgp")
  expect(await f.until(async () => (await f.log()).length === 1)).toBe(true)
  await f.host.setNetwork(closed)
  await f.hold(false)
  expect(await opening).toBe("opened")
  expect((await f.log()).filter((entry) => "start" in entry).map((entry) => entry.network)).toEqual([null, { allowed: closed.allowed }])

  await using g = await fixture()
  expect(await g.host.openPackageView(1, "/analyst/view.lgp")).toBe("opened")
  await g.host.setNetwork(closed)
  expect((await g.log())[1]).toEqual({ operation: "restrictNetwork", input: { allowed: ["https://loginom.example"] } })
  expect(await g.until(async () => (await g.log()).some((entry) => entry.operation === "closePackageView"))).toBe(true)
})

test("a window that did not confirm the restriction is asked again until it does", async () => {
  await using f = await fixture()
  await f.open()
  await f.show({ open: true, modified: true, path: "/analyst/work.lgp" })
  await f.failRestrictions(2)
  await f.host.setNetwork({ mode: "closed", allowed: ["https://loginom.example"] })
  const restrictions = async () => (await f.log()).filter((entry) => entry.operation === "restrictNetwork").length
  expect(await f.until(async () => (await restrictions()) === 3)).toBe(true)
  await Bun.sleep(100)
  expect(await restrictions()).toBe(3)
})
