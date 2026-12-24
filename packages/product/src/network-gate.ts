export * as NetworkGate from "./network-gate.js"

import path from "node:path"
import { cloudModels } from "./cloud-models.js"
import { allows, ClosedError, closedError, type Live, type Snapshot } from "./network-mode.js"
import { guardSockets, hostAddress } from "./network-sockets.js"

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

export const isRefusal = (error: unknown): error is ClosedError | FeatureClosedError =>
  error instanceof ClosedError || error instanceof FeatureClosedError

/** The refusal an error is or was caused by. */
export const refusalIn = (error: unknown) =>
  [error, error instanceof Error ? error.cause : undefined].find((item) => isRefusal(item))

/** The signal that ends a connection once the contour excludes it. Throws for a target outside the contour. */
export const admitNow = (target: string | URL) => live?.admitNow(target)

/** Opens the address a form asks before it is saved; dispose the result when the answer is there. */
export const attempt = (target: string | URL) => live?.attempt(target)

/** `admitNow` for a long connection: `end` runs once the contour excludes it. Call the result when it closes itself. */
export function hold(target: string | URL, end: () => void) {
  const signal = admitNow(target)
  signal?.addEventListener("abort", end, { once: true })
  return () => signal?.removeEventListener("abort", end)
}

/** The company's model servers the administrator's file connects; they never lie in the employee's settings. */
export const modelServers = () => live?.current()?.connections?.models ?? []

export function onChange(listener: () => void) {
  return live?.onChange(listener) ?? (() => undefined)
}

const ends = new Set<() => void>()

/** Runs `end` each time the contour closes under a running process. The result takes it back. */
export function onClosed(end: () => void) {
  ends.add(end)
  return () => void ends.delete(end)
}

/** Aborts when the contour closes; already aborted in it. */
export function untilClosed() {
  const controller = new AbortController()
  const abort = () => controller.abort(new FeatureClosedError("соединение с внешними службами"))
  if (closed()) abort()
  else {
    const stop = onClosed(abort)
    controller.signal.addEventListener("abort", stop, { once: true })
  }
  return controller.signal
}

type Fetch = (input: Request | string | URL, init?: RequestInit) => Promise<Response>
const redirects = new Set([301, 302, 303, 307, 308])
const crossOriginHeaders = ["authorization", "cookie", "proxy-authorization"]

/**
 * `send` behind the gate. Every hop of a redirect is checked before it is followed, and the answer ends with the
 * server it comes from, not with the one that was asked first.
 */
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
    if (mode !== "follow") return send(input, { ...init, signal })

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
let own: readonly string[] = []

/** The refusal of a program the contour does not start. */
export function programRefusal(command: string, args: readonly string[] = []) {
  return closed() ? foreign(command, args) : undefined
}

/** Ends a program the contour would not have started, once the contour closes. Call the result when it exits. */
export function holdProgram(command: string, args: readonly string[], end: () => void) {
  return foreign(command, args) ? onClosed(end) : () => undefined
}

function foreign(command: string, args: readonly string[]) {
  if (command === process.execPath) return undefined
  const name = path.win32.basename(command).toLowerCase().replace(/\.(exe|cmd|bat|com)$/, "")
  // A file of a project may carry any name, so a path counts only where this computer keeps its programs.
  const known =
    programs.has(name) &&
    (!/[\\/]/.test(command) ||
      searchPath().some((folder) => path.relative(folder, path.dirname(command)) === "") ||
      own.some((folder) => within(folder, command)))
  if (!known) return new FeatureClosedError(`запуск программы «${name}»`)
  if (name === "git" && gitReaches(args)) return new FeatureClosedError("работа git с файлами и серверами проекта")
  return undefined
}

const searchPath = () => (process.env.PATH ?? "").split(path.delimiter).filter((folder) => path.isAbsolute(folder))

// A project's repository names programs of its own: filters, hooks, diff drivers. Git starts them while it reads or
// writes files, and Git LFS downloads that way. Questions about commits and names run none of them. The snapshots the
// app keeps in its own folder have a configuration nobody else writes.
const gitQuestions = new Set([
  "branch",
  "check-ignore",
  "config",
  "for-each-ref",
  "init",
  "ls-files",
  "ls-tree",
  "merge-base",
  "reflog",
  "remote",
  "rev-list",
  "rev-parse",
  "show-ref",
  "symbolic-ref",
  "version",
])
const gitServers = new Set(["clone", "fetch", "ls-remote", "pull", "push", "submodule", "lfs", "archive"])
const gitValues = new Set(["-c", "-C", "--work-tree", "--namespace", "--config-env"])

function gitReaches(args: readonly string[]) {
  let repository: string | undefined
  let index = 0
  for (; index < args.length; index++) {
    const option = args[index]!
    if (option === "--version") return false
    if (option === "--git-dir") repository = args[++index]
    else if (option.startsWith("--git-dir=")) repository = option.slice("--git-dir=".length)
    else if (gitValues.has(option)) index++
    else if (!option.startsWith("-")) break
  }
  const [command = "", action] = args.slice(index)
  if (gitServers.has(command)) return true
  if (repository && own.some((folder) => within(folder, repository!))) return false
  if (command === "worktree") return action !== "list"
  if (command === "remote") return action === "update" || action === "show" || action === "prune"
  return !gitQuestions.has(command)
}

function within(folder: string, target: string) {
  const relative = path.relative(folder, target)
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))
}

/**
 * Windows connects to a server just to look at `\\\\server\\share`. Refuses such a path, whoever wrote it, unless the
 * project itself lies on that share.
 */
export function shareRefusal(target: string, project: string, platform: NodeJS.Platform = process.platform) {
  if (platform !== "win32" || !closed()) return undefined
  const share = shareOf(target)
  return share && share !== shareOf(project) ? new FeatureClosedError(`сетевая папка ${share}`) : undefined
}

function shareOf(target: string) {
  const file = path.win32.normalize(target.replaceAll("/", "\\")).toLowerCase()
  if (!file.startsWith("\\\\") || /^\\\\[?.]\\[a-z]:(?:\\|$)/.test(file)) return undefined
  const [first, second, ...rest] = file.slice(2).split("\\")
  // \\?\UNC\server\share is the long form of \\server\share.
  const [server, name] = (first === "?" || first === ".") && second === "unc" ? rest : [first, second]
  return `\\\\${server ?? ""}\\${name ?? ""}`
}

// Where the built-in providers send requests when their settings name no address.
const providerOrigins: Record<string, readonly string[]> = {
  ...Object.fromEntries(Object.entries(cloudModels).map(([id, cloud]) => [id, cloud.addresses])),
  "github-copilot": ["https://api.githubcopilot.com"],
}

type ModelProvider = {
  readonly id: string
  readonly package?: string
  readonly settings?: Readonly<Record<string, unknown>>
}

/** Whether `network` leaves a model provider without any address to answer from. */
export function outside(network: Pick<Snapshot, "mode" | "allowed">, provider: ModelProvider) {
  if (network.mode !== "closed") return false
  // These sign in through other servers of their cloud, or through a program, whatever address answers the questions.
  if (/bedrock|vertex|claude-agent/.test(`${provider.id} ${provider.package ?? ""}`)) return true
  const address = provider.settings?.baseURL
  if (typeof address === "string" && address) return !allows(network, address)
  return !providerOrigins[provider.id]?.some((origin) => allows(network, origin))
}

/** The same for the contour of this process. */
export function providerClosed(provider: ModelProvider) {
  const network = live?.current()
  return !!network && outside(network, provider)
}

/** The same for a connection no model provider belongs to, such as a search service or a source named by its address. */
export const integrationClosed = (id: string) =>
  providerClosed({ id, ...(URL.canParse(id) ? { settings: { baseURL: id } } : {}) })

// The contour connects directly: a proxy leads out by itself (plan, section 3.7). Git keeps to local transports, reads
// no configuration of the computer or the employee, and starts no hook. Child processes inherit all of it.
const direct = {
  NO_PROXY: "*",
  no_proxy: "*",
  GIT_ALLOW_PROTOCOL: "file",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_COUNT: "3",
  GIT_CONFIG_KEY_0: "core.fsmonitor",
  GIT_CONFIG_VALUE_0: "false",
  GIT_CONFIG_KEY_1: "core.hooksPath",
  GIT_CONFIG_VALUE_1: "/dev/null",
  GIT_CONFIG_KEY_2: "log.showSignature",
  GIT_CONFIG_VALUE_2: "false",
  // Windows looks for a program in the current folder first.
  NoDefaultCurrentDirectoryInExePath: "1",
}

/**
 * Puts the process behind `network`, which has read its first snapshot, in place of an earlier gate. `folders` are the
 * app's own: programs it unpacked and repositories it keeps. The returned function takes the gate away.
 */
export function install(network: Live, folders: readonly string[] = []) {
  installed?.()
  const send = globalThis.fetch
  live = network
  own = folders
  const guarded = Object.assign(guard(send), {
    // Opens a connection without a request.
    preconnect: (...args: Parameters<typeof send.preconnect>) => {
      admitNow(String(args[0]))
      send.preconnect(...args)
    },
  })
  globalThis.fetch = guarded
  const releaseSockets = guardSockets((host, port, end) => {
    // A bare connection has no scheme: the address is open when either scheme of that host and port is.
    const url = ["http", "https"].map((scheme) => hostAddress(host, port, scheme)).find((address) => network.allows(address))
    if (!url) return closedError(hostAddress(host, port))
    return hold(url, () => end(closedError(url)))
  })

  let saved: Record<string, string | undefined> | undefined
  const apply = (snapshot?: Snapshot) => {
    if (snapshot?.mode === "closed" && !saved) {
      saved = Object.fromEntries(Object.keys(direct).map((name) => [name, process.env[name]]))
      Object.assign(process.env, direct)
      for (const end of [...ends]) end()
    }
    if (snapshot?.mode !== "closed" && saved) restore()
  }
  const restore = () => {
    for (const [name, value] of Object.entries(saved ?? {}))
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    saved = undefined
  }
  apply(network.current())
  const stop = network.onChange(apply)
  const remove = () => {
    if (installed !== remove) return
    installed = undefined
    live = undefined
    own = []
    stop()
    releaseSockets()
    if (globalThis.fetch === guarded) globalThis.fetch = send
    restore()
  }
  installed = remove
  return remove
}
