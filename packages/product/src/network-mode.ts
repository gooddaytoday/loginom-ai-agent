export * as NetworkMode from "./network-mode.js"

import fs from "node:fs/promises"
import path from "node:path"
import { parse, type ParseError } from "jsonc-parser"
import { Product } from "./index.js"
import { isModelServerID } from "./model-server-id.js"
import { MachinePolicy } from "./policy.js"
import { accepts, allows, isLoopback } from "./network-address.js"

// Loginom AI Agent: one snapshot of the network for the service, Desktop, the CLI and updates (plan of the closed
// contour, section 3). "online" is «Интернет», the default (В-32). "closed" is «Закрытый контур»: the app connects to
// this computer and to `allowed`, nothing else. The administrator's file decides first, then the employee's choice. A
// project's `.loginom-ai-agent` or an environment variable cannot change it.
export type Mode = "online" | "closed"
export { accepts, allows, isLoopback }

export interface Snapshot {
  readonly mode: Mode
  /** Origins the closed contour connects to besides this computer. Empty in "online", which has no list. */
  readonly allowed: readonly string[]
  /** The list comes from the forms «Loginom» and «Свой сервер»: an address a person saves there joins it. */
  readonly collects?: true
  /** The administrator's file decides, so the employee cannot change the mode or the addresses. */
  readonly managed: boolean
  /** Why the contour is closed without addresses although nobody asked for it. */
  readonly issue?: { readonly file: string; readonly reason: MachinePolicy.Issue | "settings" }
  /** The saved choice is «Интернет», but this process stays in the contour until it restarts. */
  readonly restart?: true
  /** What the administrator's file connects for everybody; its servers are in `allowed` already. */
  readonly connections?: { readonly loginom?: string; readonly models: readonly MachinePolicy.ModelServer[] }
  readonly policy: MachinePolicy.Result
}

/** The folders of one profile: the global config and the saved Loginom connection. */
export interface Profile {
  readonly config: string
  readonly connection?: string
}

export const connectionDirectory = (data: string) => path.join(data, "loginom", "connection")

// The settings keep the choice in a file of their own: they never race an edit of permissions or providers. Until a
// person chooses there, `network` of the global config still counts.
const choiceFile = "network.json"
const configFiles = ["loginom-ai-agent.jsonc", "loginom-ai-agent.json"]

export async function read(profile: Profile, readPolicy = MachinePolicy.read): Promise<Snapshot> {
  const policy = await readPolicy()
  if (policy.state === "invalid")
    return { ...closed, managed: true, issue: { file: policy.file, reason: policy.issue }, policy }
  const fields = policy.state === "present" ? policy.fields : {}
  if (fields.network === "online") return { ...online, managed: true, policy }
  if (fields.network === "closed") {
    const { loginom, models = [] } = fields
    const connections = loginom || models.length ? { ...(loginom && { loginom }), models } : undefined
    return { ...closed, allowed: MachinePolicy.origins(fields), managed: true, ...(connections && { connections }), policy }
  }
  if (fields.network === "device") return { ...closed, managed: true, policy }

  const chosen = await choice(profile.config)
  if (chosen.mode === "online") return { ...online, managed: false, policy }
  if (chosen.issue) return { ...closed, managed: false, issue: { file: chosen.issue, reason: "settings" }, policy }
  return chosen.addresses
    ? { ...closed, allowed: await savedAddresses(profile), collects: true, managed: false, policy }
    : { ...closed, managed: false, policy }
}

const online = { mode: "online", allowed: [] } as const
const closed = { mode: "closed", allowed: [] } as const

async function choice(config: string): Promise<{ mode: Mode; addresses?: boolean; issue?: string }> {
  for (const name of [choiceFile, ...configFiles]) {
    const file = path.join(config, name)
    const value = await object(file)
    if (value === "absent") continue
    if (value === "broken") return { mode: "closed", issue: file }
    if (!("network" in value) || value.network === "intranet" || value.network === "organization") continue
    if (value.network === "online") return { mode: "online" }
    // The retired "device" and anything unknown let nothing out until a person chooses again.
    return value.network === "closed" ? { mode: "closed", addresses: true } : { mode: "closed" }
  }
  return { mode: "online" }
}

/** The address of the saved Loginom connection. */
export async function savedLoginom(profile: Profile) {
  const { url } = record(profile.connection && (await object(path.join(profile.connection, "connection.json"))))
  return typeof url === "string" && URL.canParse(url) ? url : undefined
}

/** What a person entered in the forms «Loginom» and «Свой сервер». The public stand is the Internet, not the contour. */
export async function savedAddresses(profile: Profile) {
  const loginom = await savedLoginom(profile)
  const configs = await Promise.all(configFiles.map((name) => object(path.join(profile.config, name))))
  const servers = configs.flatMap((config) =>
    Object.entries(record(record(config).providers)).flatMap(([id, provider]) =>
      isModelServerID(id) ? [record(record(provider).settings).baseURL] : [],
    ),
  )
  const publicStand = new URL(Product.connection.url).hostname
  return [
    ...new Set(
      [loginom, ...servers].flatMap((value) => {
        const url = typeof value === "string" ? URL.parse(value) : null
        if (!url || (url.protocol !== "http:" && url.protocol !== "https:") || url.hostname === publicStand) return []
        return [url.origin]
      }),
    ),
  ]
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? { ...value } : {}
}

async function object(file: string): Promise<Record<string, unknown> | "absent" | "broken"> {
  const text = await fs.readFile(file, "utf8").catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
    return null
  })
  if (text === undefined) return "absent"
  if (text === null) return "broken"
  const errors: ParseError[] = []
  const value: unknown = parse(text, errors, { allowTrailingComma: true })
  return errors.length || typeof value !== "object" || value === null || Array.isArray(value) ? "broken" : { ...value }
}

export async function save(config: string, network: Mode) {
  await fs.mkdir(config, { recursive: true })
  const temporary = path.join(config, `.${choiceFile}.${process.pid}.${Date.now()}`)
  await fs.writeFile(temporary, JSON.stringify({ network }) + "\n", { mode: 0o600 })
  await fs.rename(temporary, path.join(config, choiceFile)).catch(async (error: unknown) => {
    await fs.rm(temporary, { force: true })
    throw error
  })
}

export class ClosedError extends Error {
  readonly code = "LOGINOM_NETWORK_CLOSED"
  constructor(readonly target: string) {
    super(`Закрытый контур: адреса ${target} нет в списке разрешённых.`)
  }
}

export function closedError(target: string | URL) {
  const url = typeof target === "string" ? URL.parse(target) : target
  // Only the address: a path or a query can carry a key.
  return new ClosedError(url?.host ? `${url.protocol}//${url.host}` : "без имени")
}

/**
 * The snapshot of a running process. Every admission reads the files again, so a tightened policy counts at once and
 * ends what it no longer allows. A process that started in the contour stays there until it restarts: what it left out
 * at start (models, updates) is not loaded later.
 */
export function live(read: () => Promise<Snapshot>, interval = 1_000) {
  const origins = new Map<string, { url: URL; controller: AbortController }>()
  const listeners = new Set<(snapshot: Snapshot) => void>()
  const attempts = new Set<{ readonly origin: string }>()
  let started: Mode | undefined
  let current: Snapshot | undefined
  let reading: Promise<Snapshot> | undefined

  const open = (network: Snapshot, url: URL) =>
    allows(network, url) || (accepts(network, url) && [...attempts].some(({ origin }) => origin === url.origin))
  const endClosed = (network: Snapshot) => {
    for (const [origin, { url, controller }] of origins) {
      if (open(network, url)) continue
      origins.delete(origin)
      controller.abort(closedError(url))
    }
  }

  const refresh = async () => {
    const found = await read()
    // An employee's settings file that does not parse this second is half-written, not a decision. The administrator's
    // file still counts at once, and the next start names the fault.
    const saved = current && !current.issue && found.issue?.reason === "settings" ? current : found
    started ??= saved.mode
    // The addresses of the contour stay open, or Loginom would stop before the restart.
    const next: Snapshot =
      started === "closed" && saved.mode === "online"
        ? { ...saved, mode: "closed", allowed: current?.allowed ?? [], restart: true }
        : saved
    const changed = current && JSON.stringify(next) !== JSON.stringify(current)
    current = next
    endClosed(next)
    if (changed) for (const listener of listeners) listener(next)
    return next
  }
  const snapshot = () => (reading ??= refresh().finally(() => (reading = undefined)))
  const admitNow = (target: string | URL) => {
    const url = new URL(target)
    if (!current || !open(current, url)) throw closedError(url)
    // `origin` of blob: and data: is opaque or borrowed; they stay on this computer.
    const key = `${url.protocol}//${url.host}`
    const known = url.host ? origins.get(key) : undefined
    if (known) return known.controller.signal
    const controller = new AbortController()
    if (url.host) origins.set(key, { url, controller })
    return controller.signal
  }
  const timer = setInterval(() => void snapshot().catch(() => undefined), interval)
  timer.unref?.()

  return {
    snapshot,
    /** The last snapshot read; `undefined` before the first one. */
    current: () => current,
    onChange(listener: (snapshot: Snapshot) => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    /** Rejects a target outside the contour; otherwise the signal that ends the request once the contour excludes it. */
    async admit(target: string | URL) {
      await snapshot()
      return admitNow(target)
    },
    /** `admit` by the last snapshot, for a constructor that cannot wait. */
    admitNow,
    /** Whether the last snapshot lets this process connect to `target`. */
    allows: (target: string | URL) => !!current && open(current, new URL(target)),
    /**
     * Opens the address a person entered in a form until the result is disposed, so the form can ask that server
     * before it is saved. Only an address that saving would add to the list; the administrator's list stays as it is.
     */
    attempt(target: string | URL): Disposable {
      const attempt = { origin: new URL(target).origin }
      attempts.add(attempt)
      return {
        [Symbol.dispose]() {
          attempts.delete(attempt)
          if (current) endClosed(current)
        },
      }
    },
    [Symbol.dispose]() {
      clearInterval(timer)
      listeners.clear()
    },
  }
}

export type Live = ReturnType<typeof live>

/** Observe effective settings while a network operation is in flight, including atomic file replacement. */
export function watchChanges(isCurrent: () => Promise<boolean>, parent: AbortSignal, reason: Error) {
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, parent])
  const check = async () => {
    signal.throwIfAborted()
    if (!(await isCurrent().catch(() => false))) controller.abort(reason)
    signal.throwIfAborted()
  }

  // The paths themselves can change with the service profile. Re-read the resolver rather than holding a file handle.
  let timer: ReturnType<typeof setTimeout>
  const schedule = () => {
    if (!signal.aborted) timer = setTimeout(() => void check().then(schedule, () => undefined), 200)
  }
  schedule()

  return {
    signal,
    check,
    [Symbol.dispose]() {
      clearTimeout(timer)
      controller.abort()
    },
  }
}
