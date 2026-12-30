import { afterEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer, connect as connectSocket, type AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import type { MachinePolicy } from "@loginom-ai-agent/product/policy"
import { desktopNetwork, DesktopNetwork } from "./desktop-network"

const roots: string[] = []

const started: DesktopNetwork.Network[] = []

afterEach(async () => {
  for (const network of started.splice(0)) network.stop()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

type Fields = MachinePolicy.Fields | undefined

async function start(first: Fields) {
  const root = await mkdtemp(join(tmpdir(), "loginom-desktop-network-"))
  roots.push(root)
  let fields = first

  const read = () =>
    desktopNetwork({ config: root, state: root, data: root }, async () =>
      fields ? { state: "present", file: "policy.json", fields } : { state: "absent", file: "policy.json" },
    )

  const network = await DesktopNetwork.start(read, 10)
  started.push(network)

  return {
    root,
    network,
    async administrator(next: Fields) {
      fields = next
      await network.refresh()
    },
  }
}

type Ended = (details: { id: number; url: string }) => void
type Listener = (details: { id: number; url: string }, callback: (response: { cancel?: boolean }) => void) => void

/** Electron keeps one `onBeforeRequest` listener per session: the last one. */
function electronSession() {
  let listener: Listener | undefined
  let ended: Ended | undefined
  let requests = 0
  const calls: string[] = []

  return {
    calls,
    webRequest: { onBeforeRequest: (_filter: { urls: string[] } | null, next?: Listener) => void (listener = next),
      onCompleted: (_filter: { urls: string[] }, next: Ended) => void (ended = next),
      onErrorOccurred: () => undefined,
    },
    closeAllConnections: async () => void calls.push("closed connections"),
    /** The last request of the session has ended. */
    end: (url: string) => ended?.({ id: requests, url }),
    ask: (url: string) =>
      new Promise<boolean>((resolve) => {
        if (!listener) return resolve(true)
        listener({ id: ++requests, url }, ({ cancel }) => resolve(!cancel))
      }),
  }
}

const contour = { network: "closed", allowed: ["https://loginom.example"] } as const

test("every session refuses addresses outside the contour, whatever listener a plugin adds", async () => {
  const { network } = await start(contour)
  const session = electronSession()
  network.guard(session)
  const remove = network.guard(session, (details) => !details.url.endsWith("/private"))
  expect(await session.ask("https://loginom.example/app")).toBe(true)
  expect(await session.ask("https://loginom.example/private")).toBe(false)
  expect(await session.ask("https://loginom.example:8443/app")).toBe(false)
  expect(await session.ask("https://cloud.example/v1")).toBe(false)
  expect(await session.ask("wss://cloud.example/live")).toBe(false)
  expect(await session.ask("http://127.0.0.1:4096/api")).toBe(true)
  remove()
  expect(await session.ask("https://loginom.example/private")).toBe(true)
  expect(await session.ask("https://cloud.example/v1")).toBe(false)
})

test("the Internet keeps the plugin's own rules, and a failed rule refuses", async () => {
  const { network } = await start(undefined)
  const session = electronSession()
  network.guard(session)
  expect(await session.ask("https://cloud.example/v1")).toBe(true)
  network.guard(session, async () => {
    throw new Error("no answer")
  })
  expect(await session.ask("https://cloud.example/v1")).toBe(false)
})

test("a contour turned on while the app runs refuses at once and ends only the sessions that left it", async () => {
  const { network, administrator } = await start(undefined)
  const outside = electronSession()
  const local = electronSession()
  const seen: boolean[] = []

  for (const session of [outside, local]) network.guard(session)
  network.onClosed(() => void seen.push(network.closed()))
  await outside.ask("https://cloud.example/v1")
  await local.ask("http://127.0.0.1:4096/api")
  expect(network.closed()).toBe(false)
  await administrator(contour)
  expect(seen).toEqual([true])
  expect(outside.calls).toEqual(["closed connections"])
  expect(local.calls).toEqual([])
  expect(await outside.ask("https://cloud.example/v1")).toBe(false)
  await administrator(undefined)
  expect(network.closed()).toBe(false)
  await administrator(contour)
  expect(seen).toEqual([true, true])
})

test("only a session with an open connection outside the contour is cut", async () => {
  const { network, administrator } = await start(undefined)
  const [ended, streaming, socket, listed] = [electronSession(), electronSession(), electronSession(), electronSession()]
  const cut: unknown[] = []
  const switched: boolean[] = []
  network.onLeft((session) => void cut.push(session))
  network.onSwitched((closed) => void switched.push(closed))
  for (const session of [ended, streaming, socket, listed]) network.guard(session)
  await ended.ask("https://cloud.example/v1")
  ended.end("https://cloud.example/v1")
  await streaming.ask("https://cloud.example/stream")
  // Electron reports a WebSocket as completed after its handshake, while it is still open.
  await socket.ask("wss://cloud.example/live")
  socket.end("wss://cloud.example/live")
  await listed.ask("https://loginom.example/stream")
  await administrator(contour)
  expect(cut).toEqual([streaming, socket])
  expect(switched).toEqual([true])
  // The list of a closed contour can lose an address too.
  await administrator({ network: "closed", allowed: [] })
  expect(cut).toEqual([streaming, socket, listed])
  await administrator(undefined)
  expect(switched).toEqual([true, false])
})

test("an app that started in the contour stays there until a restart", async () => {
  const { network, administrator } = await start(contour)
  await administrator(undefined)
  expect(network.closed()).toBe(true)
})

test("Node's own sockets of the main process follow the same list and are cut when it tightens", async () => {
  const { network, administrator } = await start(undefined)
  const server = createServer((socket) => socket.on("error", () => undefined))
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  const restore = network.guardSockets()

  try {
    // A name that resolves to this computer stands for an address outside of it.
    const lookup = (_host: string, _options: object, done: (error: null, address: string, family: number) => void) =>
      done(null, "127.0.0.1", 4)

    const open = (host: string) => {
      const socket = connectSocket({ host, port, lookup: lookup as never, autoSelectFamily: false })

      const closed = new Promise<Error | undefined>((resolve) => {
        let failure: Error | undefined
        socket.once("error", (error) => (failure = error))
        socket.once("close", () => resolve(failure))
      })

      return { socket, closed, connected: new Promise((resolve) => socket.once("connect", resolve)) }
    }

    const outside = open("cloud.example")
    const local = open("127.0.0.1")
    await Promise.all([outside.connected, local.connected])
    await administrator({ network: "closed", allowed: [`http://model.example:${port}`] })
    expect(await outside.closed).toBeInstanceOf(NetworkMode.ClosedError)
    expect(await open("cloud.example").closed).toBeInstanceOf(NetworkMode.ClosedError)
    await open("model.example").connected
    await open("localhost").connected
    expect(local.socket.destroyed).toBe(false)
    local.socket.destroy()
  } finally {
    restore()
    server.close()
  }
})

test("Chromium's own rule keeps this computer and the listed names", async () => {
  const { network } = await start({
    network: "closed",
    allowed: ["https://loginom.example", "http://loginom.example:8080", "http://192.0.2.10", "http://[2001:db8::1]:81"],
  })

  expect(network.resolverRules()).toBe(
    "MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1 , EXCLUDE [::1] , EXCLUDE loginom.example , EXCLUDE 192.0.2.10 , EXCLUDE [2001:db8::1]",
  )
  expect((await start(undefined)).network.resolverRules()).toBeUndefined()
})

test("a damaged service settings file closes the network instead of failing the start", async () => {
  const { root } = await start(undefined)
  await Bun.write(join(root, "service-desktop.json"), "{")

  const snapshot = await desktopNetwork({ config: root, state: root, data: root }, async () => ({
    state: "absent",
    file: "",
  }))

  expect(snapshot).toMatchObject({
    mode: "closed",
    allowed: [],
    issue: { file: join(root, "service-desktop.json"), reason: "settings" },
  })
})
