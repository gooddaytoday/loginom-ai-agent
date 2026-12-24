export * as NetworkGate from "./network-gate.js"

import path from "node:path"
import { allows, ClosedError, type Live, type Snapshot } from "./network-mode.js"

// Loginom AI Agent, closed contour: the one gate of the service process. OpenCode's packages ask it at the doors they
// own (HTTP, WebSocket, npm, git, programs, model providers); what the answer means lives here. Without `install`, as
// in an embedded server or a test, everything is open.
let live: Live | undefined
let installed: (() => void) | undefined

export const closed = () => live?.current()?.mode === "closed"

/** What the contour switches off as a whole, because its destination is unknown (plan, section 3.6). */
export class FeatureClosedError extends Error {
  readonly code = "LOGINOM_NETWORK_CLOSED"
  constructor(readonly feature: string) {
    super(`Недоступно в закрытом контуре: ${feature}.`)
  }
}

export const refusal = (feature: string) => (closed() ? new FeatureClosedError(feature) : undefined)

export const isRefusal = (error: unknown) => error instanceof ClosedError || error instanceof FeatureClosedError

/** The signal that ends a connection once the contour excludes it. Throws for a target outside the contour. */
export const admitNow = (target: string | URL) => live?.admitNow(target)

/** `admitNow` for a long connection: `end` runs once the contour excludes it. Call the result when it closes itself. */
export function hold(target: string | URL, end: () => void) {
  const signal = admitNow(target)
  signal?.addEventListener("abort", end, { once: true })
  return () => signal?.removeEventListener("abort", end)
}

export function onChange(listener: () => void) {
  return live?.onChange(listener) ?? (() => undefined)
}

/** Aborts when the contour closes; already aborted in it. */
export function untilClosed(parent?: AbortSignal) {
  const controller = new AbortController()
  const check = () => {
    if (!closed()) return
    controller.abort(new FeatureClosedError("соединение с внешними службами"))
    stop()
  }
  const stop = onChange(check)
  parent?.addEventListener("abort", stop, { once: true })
  check()
  return controller.signal
}

type Fetch = (input: Request | string | URL, init?: RequestInit) => Promise<Response>
const redirects = new Set([301, 302, 303, 307, 308])
const crossOriginHeaders = ["authorization", "cookie", "proxy-authorization"]

/** `send` behind the gate. In the contour every hop of a redirect is checked before it is followed. */
export function guard(send: Fetch): Fetch {
  return async (input, init) => {
    const network = live
    if (!network) return send(input, init)
    const target = new URL(input instanceof Request ? input.url : input)
    const parent = init?.signal ?? (input instanceof Request ? input.signal : undefined)
    const admitted = async (url: URL) => {
      const signal = await network.admit(url)
      return parent ? AbortSignal.any([signal, parent]) : signal
    }
    const signal = await admitted(target)
    const mode = init?.redirect ?? (input instanceof Request ? input.redirect : "follow")
    if (!closed() || mode !== "follow") return send(input, { ...init, signal })

    const options: RequestInit = { ...init, redirect: "manual" }
    let response = await send(input, { ...options, signal })
    let url = target
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    let method = init?.method ?? (input instanceof Request ? input.method : "GET")
    let body = init?.body
    for (let hop = 0; redirects.has(response.status); hop++) {
      const location = response.headers.get("location")
      if (!location) return response
      if (hop >= 20) throw new TypeError("Too many redirects")
      const next = new URL(location, url)
      await response.body?.cancel()
      if (response.status === 303 || (response.status !== 307 && response.status !== 308 && method === "POST")) {
        if (method !== "HEAD") method = "GET"
        body = undefined
        for (const name of ["content-type", "content-length", "content-encoding"]) headers.delete(name)
      } else if (body instanceof ReadableStream || (input instanceof Request && input.body))
        throw new TypeError("A streamed request cannot follow a redirect")
      if (next.origin !== url.origin) for (const name of crossOriginHeaders) headers.delete(name)
      url = next
      response = await send(url, { ...options, method, headers, body, signal: await admitted(url) })
    }
    return response
  }
}

// Local programs the service itself needs. Anything else, a shell above all, can open a connection of its own.
const programs = new Set(["git", "rg", "plutil", "lsof", "netstat", "tasklist", "ps", "loginom-ai-agent-pty"])

/** The refusal of a program the contour does not start. */
export function programRefusal(command: string) {
  if (!closed()) return undefined
  const name = path.win32.basename(command).toLowerCase().replace(/\.(exe|cmd|bat|com)$/, "")
  if (programs.has(name) || command === process.execPath) return undefined
  return new FeatureClosedError(`запуск программы «${name}»`)
}

// Where the built-in providers send requests when their settings name no address.
const providerOrigins: Record<string, readonly string[]> = {
  anthropic: ["https://api.anthropic.com"],
  "github-copilot": ["https://api.githubcopilot.com"],
  google: ["https://generativelanguage.googleapis.com"],
  openai: ["https://api.openai.com", "https://chatgpt.com"],
  xai: ["https://api.x.ai"],
}

/** Whether the contour leaves a model provider without any address to answer from. */
export function providerClosed(provider: { readonly id: string; readonly settings?: Readonly<Record<string, unknown>> }) {
  const network = live?.current()
  if (network?.mode !== "closed") return false
  const address = provider.settings?.baseURL
  if (typeof address === "string" && address) return !allows(network, address)
  return !providerOrigins[provider.id]?.some((origin) => allows(network, origin))
}

const direct = { NO_PROXY: "*", no_proxy: "*", GIT_ALLOW_PROTOCOL: "file" }

/**
 * Puts the process behind `network`, which has read its first snapshot, in place of an earlier gate. The returned
 * function takes the gate away.
 */
export function install(network: Live) {
  installed?.()
  const send = globalThis.fetch
  live = network
  const guarded = Object.assign(guard(send), {
    // Opens a connection without a request.
    preconnect: (...args: Parameters<typeof send.preconnect>) => {
      admitNow(String(args[0]))
      send.preconnect(...args)
    },
  })
  globalThis.fetch = guarded
  const saved = Object.fromEntries(Object.keys(direct).map((name) => [name, process.env[name]]))
  const apply = (snapshot?: Snapshot) => {
    // The contour connects directly: a proxy leads out by itself (plan, section 3.7). Child processes inherit this.
    if (snapshot?.mode === "closed") Object.assign(process.env, direct)
  }
  apply(network.current())
  const stop = network.onChange(apply)
  const remove = () => {
    if (installed !== remove) return
    installed = undefined
    live = undefined
    stop()
    if (globalThis.fetch === guarded) globalThis.fetch = send
    for (const [name, value] of Object.entries(saved))
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
  }
  installed = remove
  return remove
}
