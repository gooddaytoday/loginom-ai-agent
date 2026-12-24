export * as DesktopNetwork from "./desktop-network"

import { readFile } from "node:fs/promises"
import { Socket } from "node:net"
import { homedir } from "node:os"
import { join } from "node:path"
import { Product, productSlug } from "@loginom-ai-agent/product"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import { MachinePolicy } from "@loginom-ai-agent/product/policy"

// Loginom AI Agent: «Закрытый контур» in Desktop's main process. Three layers, because none of them sees everything:
// `resolverRules` closes Chromium itself before it is ready (pages, dictionaries, proxy scripts), `guard` checks scheme
// and port of every request of every session, and `guardSockets` covers Node's own connections. Electron-free, so the
// entry module can load it before the first window and tests run it under Bun.

/** Where the service of one Desktop channel keeps its files, as the CLI resolves them (`packages/util/src/global.ts`). */
export function desktopDirectories(channel: keyof typeof Product.channels) {
  const slug = productSlug(channel)

  return {
    config: join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), slug),
    state: join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), slug),
    data: join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), slug),
  }
}

/** The snapshot of Desktop's own service, including a config folder saved for that service. */
export async function desktopNetwork(
  directories: ReturnType<typeof desktopDirectories>,
  readPolicy = MachinePolicy.read,
): Promise<NetworkMode.Snapshot> {
  const file = join(directories.state, "service-desktop.json")

  const saved = await readFile(file, "utf8").then(savedConfig, (error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return { config: undefined }

    return undefined
  })

  const profile = {
    config: saved?.config ?? directories.config,
    connection: NetworkMode.connectionDirectory(directories.data),
  }

  const snapshot = await NetworkMode.read(profile, readPolicy)

  if (saved || snapshot.managed) return snapshot

  // Nobody knows which profile the service would read, so nothing goes out until the file is repaired.
  return { ...snapshot, mode: "closed", allowed: [], issue: { file, reason: "settings" } }
}

function savedConfig(text: string): { config?: string } | undefined {
  try {
    const value: unknown = JSON.parse(text)

    if (typeof value !== "object" || value === null) return undefined
    const env = "env" in value ? value.env : undefined

    if (typeof env !== "object" || env === null || !("LOGINOM_AI_AGENT_CONFIG_DIR" in env)) return {}

    return typeof env.LOGINOM_AI_AGENT_CONFIG_DIR === "string" ? { config: env.LOGINOM_AI_AGENT_CONFIG_DIR } : undefined
  } catch {
    return undefined
  }
}

type RequestDetails = { readonly url: string }

/** What a plugin adds to the check of one session; `false` refuses. */
export type RequestRule = (details: RequestDetails) => boolean | Promise<boolean>

type GuardedSession = {
  readonly webRequest: {
    onBeforeRequest(
      filter: { urls: string[] },
      listener: (details: RequestDetails, callback: (response: { cancel?: boolean }) => void) => void,
    ): void
    onBeforeRequest(listener: null): void
  }
  closeAllConnections(): Promise<void>
}

// The app's own schemes stay out: every asset of the window would wait for the main thread twice.
const guardedUrls = ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*", "ftp://*/*", "file://*/*"]

export type Network = Awaited<ReturnType<typeof start>>

export async function start(read: () => Promise<NetworkMode.Snapshot>, interval?: number) {
  const live = NetworkMode.live(read, interval)
  await live.snapshot()
  const listeners = new Set<() => void>()
  const sessions = new Map<GuardedSession, { readonly rules: Set<RequestRule>; readonly used: Set<string> }>()
  const sockets = new Map<Socket, { readonly host: string; readonly port: number }>()
  // `live` has a snapshot from here on.
  const snapshot = () => live.current() ?? { mode: "closed" as const, allowed: [] }
  const closed = () => snapshot().mode === "closed"
  const allows = (url: string) => NetworkMode.allows(snapshot(), url)

  // A bare connection has no scheme: the address is allowed when either scheme of that host and port is.
  const allowsHost = (host: string, port: number) =>
    ["http", "https"].some((scheme) => allows(hostAddress(host, port, scheme)))

  let wasClosed = closed()

  const stopWatching = live.onChange(() => {
    for (const [socket, { host, port }] of sockets)
      if (!allowsHost(host, port)) socket.destroy(NetworkMode.closedError(hostAddress(host, port)))

    for (const [session, { used }] of sessions) {
      const left = [...used].filter((origin) => !allows(origin))

      if (!left.length) continue
      left.forEach((origin) => used.delete(origin))
      // Electron cannot end one request, so the whole session reconnects.
      void session.closeAllConnections()
    }

    const closes = closed() && !wasClosed
    wasClosed = closed()

    if (closes) listeners.forEach((listener) => listener())
  })

  return {
    closed,
    allows,
    allowsHost,
    snapshot: live.current,
    refresh: live.snapshot,
    /** Runs each time the contour closes under a running app. A contour that was closed at start calls nobody. */
    onClosed(listener: () => void) {
      listeners.add(listener)

      return () => void listeners.delete(listener)
    },

    /**
     * Checks every request of a session, redirects included. Electron keeps only the last listener of a session, so
     * plugins add their own rule here instead of calling `onBeforeRequest`; the returned function removes that rule and
     * leaves the contour's check.
     */
    guard(session: GuardedSession, rule?: RequestRule) {
      const known = sessions.get(session)
      const { rules, used } = known ?? { rules: new Set<RequestRule>(), used: new Set<string>() }

      if (rule) rules.add(rule)

      if (!known) {
        sessions.set(session, { rules, used })
        session.webRequest.onBeforeRequest({ urls: guardedUrls }, (details, callback) => {
          if (!allows(details.url)) return callback({ cancel: true })
          const origin = URL.parse(details.url)

          if (origin?.host && !NetworkMode.isLoopback(origin)) used.add(`${origin.protocol}//${origin.host}`)
          decide([...rules], details, (allowed) => callback({ cancel: !allowed || !allows(details.url) }))
        })
      }

      return () => {
        if (rule) rules.delete(rule)
      }
    },

    /** Checks every TCP connection Node opens in this process, before its name is looked up. */
    guardSockets() {
      // SAFETY: the wrapper passes on the very arguments it was called with, whichever overload they belong to.
      const connect = Socket.prototype.connect as (this: Socket, ...args: unknown[]) => Socket
      const original = Socket.prototype.connect

      const guarded = function (this: Socket, ...args: unknown[]) {
        const target = socketTarget(args)

        if (target && !allowsHost(target.host, target.port)) {
          const error = NetworkMode.closedError(hostAddress(target.host, target.port))
          process.nextTick(() => this.destroy(error))

          return this
        }

        if (target) {
          sockets.set(this, target)
          this.once("close", () => sockets.delete(this))
        }

        return connect.apply(this, args)
      }

      // SAFETY: the wrapper takes every overload's arguments and returns the socket, as `connect` does.
      Socket.prototype.connect = guarded as typeof original

      return () => {
        Socket.prototype.connect = original
      }
    },

    /** Chromium's `host-resolver-rules`; it reads the switch once, before the app is ready. */
    resolverRules() {
      if (!closed()) return undefined
      const hosts = [...new Set(snapshot().allowed.map((origin) => new URL(origin).hostname))]

      return ["MAP * ~NOTFOUND", ...["localhost", "127.0.0.1", "[::1]", ...hosts].map((host) => `EXCLUDE ${host}`)].join(
        " , ",
      )
    },

    stop() {
      stopWatching()
      live[Symbol.dispose]()
    },
  }
}

// One main process has one network: the entry module starts it, everything else asks here.
const current: { network?: Network } = {}

export function install(network: Network | undefined) {
  current.network = network
}

/** The network of this main process; a process that did not start it, such as a test, is on the Internet. */
export const network = () => current.network

/** «Закрытый контур» is on in this process. */
export const contourClosed = () => current.network?.closed() ?? false

export const contourAllows = (url: string) => current.network?.allows(url) ?? true

/** Whether a connection without a scheme, such as a tunnel, may open. */
export const contourAllowsHost = (host: string, port: number) => current.network?.allowsHost(host, port) ?? true

export const onContourClosed = (listener: () => void) => current.network?.onClosed(listener) ?? (() => undefined)

/** `guard` of this process's network; without one the rule alone decides. */
export function guardRequests(session: GuardedSession, rule?: RequestRule) {
  if (current.network) return current.network.guard(session, rule)

  if (!rule) return () => undefined
  session.webRequest.onBeforeRequest({ urls: guardedUrls }, (details, callback) =>
    decide([rule], details, (allowed) => callback({ cancel: !allowed })),
  )

  return () => {
    session.webRequest.onBeforeRequest(null)
  }
}

// Answers at once unless a rule has to wait: Chromium holds the request meanwhile. A rule that fails refuses.
function decide(rules: readonly RequestRule[], details: RequestDetails, answer: (allowed: boolean) => void) {
  try {
    const answers = rules.map((rule) => rule(details))

    if (answers.includes(false)) return answer(false)
    const waiting = answers.filter((value) => typeof value !== "boolean")

    if (!waiting.length) return answer(true)
    void Promise.all(waiting).then(
      (values) => answer(!values.includes(false)),
      () => answer(false),
    )
  } catch {
    answer(false)
  }
}

// `connect` takes options, a port with a host, a path, or the array `net.connect` prepared from them.
function socketTarget(args: readonly unknown[]) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]

  const options =
    typeof first === "object" && first !== null
      ? first
      : { port: first, host: typeof args[1] === "string" ? args[1] : undefined }

  // A pipe or a Unix socket stays on this computer.
  if ("path" in options && options.path) return undefined
  const port = "port" in options ? Number(options.port) : NaN

  if (!Number.isInteger(port)) return undefined

  return { host: "host" in options && typeof options.host === "string" && options.host ? options.host : "localhost", port }
}

export function hostAddress(host: string, port: number, scheme = "http") {
  return `${scheme}://${host.includes(":") && !host.startsWith("[") ? `[${host.split("%")[0]}]` : host}:${port}`
}
