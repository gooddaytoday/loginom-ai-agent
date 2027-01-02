// The Loginom Host of the server process (stage B2.3, guarantees G3 and G4). One private Node host per process, as the
// standalone CLI of 0.4 ran it (`standalone-run.ts`): `node-entry.ts` composes the shared Host with the profile's
// connection through `cliCredentials` (decision В-97, п. 4) and stops itself when its owner disappears. The server starts
// it at boot (`cli/src/server-process.ts`), before any Location activates; each Location's product plugin leases it for
// the executions of its sessions. Without `start` there is no Host and every lease is `undefined`.
export * as ServiceHost from "./host"

import { randomUUID } from "node:crypto"
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { LoginomHost } from "@loginom-ai-agent/loginom-host/adapter"
import { type DashboardRead, PublicationSource } from "@loginom-ai-agent/loginom-host/dashboard"
import { hostError } from "@loginom-ai-agent/loginom-host/errors"
import type { Loginom } from "@loginom-ai-agent/loginom-host/loginom"
import type { PackageWorkflow } from "@loginom-ai-agent/loginom-host/package-schema"
import type { Definition as NetworkSettingsRpc } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
import { launchNodeHost, NodeHostStartupError } from "@loginom-ai-agent/loginom-host/node-client"
import { PackageRecheck, type PackageViewRequest, PackageViewStatus } from "@loginom-ai-agent/loginom-host/package-access"
import { CopyComparison, CopyStatus, packageCopyReviewTimeout, type CopyCompareRequest, type CopyStatusRequest } from "@loginom-ai-agent/loginom-host/package-copy"
import { decodeFolderListings, packageConnectionError, type ReadFolder, type StoredPackage } from "@loginom-ai-agent/loginom-host/package-folder"
import { ReferenceResult, type ReadReferences } from "@loginom-ai-agent/loginom-host/package-references-contract"
import type { UploadInput } from "@loginom-ai-agent/loginom-host/package-upload"
import { WriteAcceptances, ResumeWriteCheck, ResumeWriteResult, WriteOutcomeAccept, WriteOutcomeClear, WriteOutcomeInput, WriteOutcomeResult, StepCheckRequest, StepCheckResult } from "@loginom-ai-agent/loginom-host/step-state"
import type { Port } from "@loginom-ai-agent/loginom-host/transport"
import { WindowList, WindowPanelAction, type WindowPanel } from "@loginom-ai-agent/loginom-host/windows"
import type { WindowIdentity } from "@loginom-ai-agent/loginom-host/window-identity"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import type { RpcHandlers } from "@opencode/plugin/promise/rpc"
import { Option, Schema } from "effect"
import { bundledNodeRelativePath } from "./bundled-node"
import { PackageSnapshot } from "./package-state-contract"
import { RunRecoveryStatus } from "./work-contract"
import { packageViewStartupTimeout, shortLoginShutdownTimeout } from "../../loginom-runtime/src/short-login-timeouts.mjs"

export type Lease = NonNullable<Awaited<ReturnType<typeof LoginomHost.acquire>>>
export type Connection = {
  port: Port
  close(): Promise<void>
  request?: (method: string, input: unknown, timeout?: number, signal?: AbortSignal) => Promise<unknown>
}

type Started = {
  readonly root: string
  readonly resources?: string
  readonly network?: NetworkMode.Live
  readonly networkProfile?: NetworkMode.Profile
  readonly networkSettings?: RpcHandlers<typeof NetworkSettingsRpc>
  ready: Promise<Connection | undefined>
  startup?: "starting" | "ready" | { reason: string }
  held: Map<Lease, string>
  sessions: Set<string>
  packageQuit?: string
  closing?: Promise<void>
  /** Starts a Host again after the service gave up. */
  retry?: () => void
  /** Aborts when closing starts, so a pause before the next Host ends with it. */
  stopping: AbortController
}

/**
 * A Host that ended by itself (a crash, an antivirus, a closed console) is started again: at once after one that worked
 * for `steady`, after a longer pause each time while new ones keep ending. Then the failure stays until a restart.
 */
const restartDefaults = { delays: [0, 1_000, 5_000, 15_000, 60_000], steady: 60_000 } as const
type Restart = { readonly delays: readonly number[]; readonly steady: number }

/** The web service: the person sees the Loginom window over VNC and has no files of this computer. */
export const liveWindow = process.env.LOGINOM_AI_AGENT_LIVE_WINDOW === "1"

/** Leases of a Host that is gone. */
const orphaned = new WeakSet<Lease>()
export const lost = (lease: Lease) => orphaned.has(lease)

const state: { current?: Started } = {}
const windowsChanged = new Set<() => void>()
type PanelListener = (sessionID: string, action: WindowPanelAction, adopted: boolean) => Promise<boolean>
const panelActions = new Set<PanelListener>()
const decodePanelAction = Schema.decodeUnknownOption(
  Schema.Struct({ sessionID: Schema.NonEmptyString, action: WindowPanelAction }),
)
const decodeWindows = Schema.decodeUnknownOption(WindowList)
const applicationListeners = new Set<Loginom.ConnectionApplicationListener>()
const decodeRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ session: Schema.String, pid: Schema.Number })),
)
const decodeStatus = Schema.decodeUnknownOption(
  Schema.Struct({ generation: Schema.Number, recoveries: Schema.optional(Schema.Array(Schema.String)) }),
)
const decodeView = Schema.decodeUnknownOption(Schema.Struct({
  url: Schema.String,
  username: Schema.optionalKey(Schema.String),
  folder: Schema.optionalKey(Schema.String),
  generation: Schema.Number,
  state: Schema.optional(Schema.String),
  failure: Schema.optional(Schema.String),
}))
const decodePublication = Schema.decodeUnknownOption(Schema.NullOr(PublicationSource), { onExcessProperty: "error" })
const decodePackageSnapshot = Schema.decodeUnknownSync(PackageSnapshot, { onExcessProperty: "error" })

/**
 * Starts the process's Host in `<data>/loginom`, the Loginom directory of the server's profile: connection, recovery
 * journal and lease records. First it recovers the leases an earlier process left: one that was killed or stopped
 * without disposing its plugins (B0.4, Windows `service stop`) still has their records. They are removed and returned;
 * the Host itself drops that process's uncertain journal entries when it opens them, without replaying anything (G4).
 * The Node host comes from `resources` and starts in the background, so the server does not wait for its handshake.
 * `connect` replaces it in tests. A file system failure here only leaves the server without leases, never stops it.
 */
export async function start(input: {
  data: string
  networkSettings?: RpcHandlers<typeof NetworkSettingsRpc>
  resources?: string
  browserRecovery?: boolean
  network?: NetworkMode.Live
  /** The folders `network` reads, for the page that names the connections. */
  networkProfile?: NetworkMode.Profile
  connect?: () => Promise<Connection>
  restart?: Restart
}) {
  if (state.current && !state.current.closing) throw Error("LOGINOM_HOST_ALREADY_STARTED")
  await state.current?.closing
  const root = join(input.data, "loginom")
  const directory = join(root, "leases")
  await mkdir(directory, { recursive: true, mode: 0o700 }).catch(() => undefined)
  // This process has leased nothing yet. A record of a process that is still alive stays: one data directory normally
  // has one server (U5), but a parallel `serve` or a service contender that loses the port also starts here. Anything
  // else, including a record cut short by a kill, belongs to a stopped process.
  const recovered = await Promise.all(
    (await readdir(directory).catch(() => []))
      .filter((name) => name.endsWith(".json") || name.endsWith(".tmp"))
      .map(async (name) => {
        const file = join(directory, name)
        const record = Option.getOrUndefined(decodeRecord(await readFile(file, "utf8").catch(() => "")))
        if (record && record.pid !== process.pid && alive(record.pid)) return []
        await rm(file, { force: true }).catch(() => undefined)
        return record ? [record.session] : []
      }),
  ).then((sessions) => sessions.flat())
  const connect = input.connect ?? (input.resources ? nodeHost(root, input.resources, input.browserRecovery, input.network) : undefined)
  const current: Started = {
    root,
    resources: input.resources,
    network: input.network,
    networkProfile: input.networkProfile,
    networkSettings: input.networkSettings,
    ready: Promise.resolve(undefined),
    startup: connect ? "starting" : undefined,
    held: new Map(),
    sessions: new Set(),
    stopping: new AbortController(),
  }
  const restart = input.restart ?? restartDefaults
  // `attempt` counts the Hosts in a row that ended before they were steady.
  const launch = (attempt: number): Promise<Connection | undefined> => (connect?.() ?? Promise.resolve(undefined)).then(
    (connection) => {
      if (connection && current.closing) return connection.close().then(() => undefined)
      current.startup = connection ? "ready" : undefined
      if (connection) {
        const since = Date.now()
        LoginomHost.connect(connection.port)
        connection.port.on("message", ({ data }) => {
          if (state.current !== current || current.closing || !data || typeof data !== "object" || !("event" in data)) return
          if (data.event === "windows.changed") for (const listener of windowsChanged) listener()
          if (data.event !== "window.panel" || !("data" in data)) return
          const clicked = Option.getOrUndefined(decodePanelAction(data.data))
          if (clicked) void panelClicked(clicked.sessionID, clicked.action)
        })
        connection.port.onClose?.(() => {
          if (state.current !== current || current.closing) return
          // The new Host knows none of these runs and windows. It drops the journal entries this one left uncertain
          // when it opens them, as after a stop of the whole service: nothing is repeated.
          for (const lease of current.held.keys()) orphaned.add(lease)
          current.sessions.clear()
          current.ready = relaunch(connection, Date.now() - since >= restart.steady ? 0 : attempt)
          for (const listener of windowsChanged) listener()
        })
      }
      return connection
    },
    (error: unknown) => {
      const reason = error instanceof NodeHostStartupError ? error.message : hostError(error)
      if (attempt && !current.closing) return relaunch(undefined, attempt, reason)
      current.startup = { reason }
      return undefined
    },
  )
  const relaunch = async (ended: Connection | undefined, attempt: number, reason = "LOGINOM_HOST_CLOSED") => {
    const delay = restart.delays[attempt]
    current.startup = delay === undefined ? { reason } : "starting"
    // A process can outlive its channel, and two Hosts must not share one profile.
    await ended?.close().catch(() => undefined)
    if (delay === undefined || !(await pause(delay, current.stopping.signal))) return undefined
    return launch(attempt + 1)
  }
  if (connect)
    current.retry = () => {
      if (current.closing || typeof current.startup !== "object") return
      current.startup = "starting"
      current.ready = launch(0)
    }
  current.ready = launch(0)
  state.current = current
  return { recovered, close }
}

export function storageRoot() {
  const current = state.current
  if (current && !current.closing) return current.root
}

/** Watches the network of a profile without a Host. */
export const watchNetwork = (config: string) => NetworkMode.live(() => NetworkMode.read({ config }))

/** The network snapshot of this server. An embedded server without a Host has none. */
export function network() {
  const current = state.current
  if (current && !current.closing) return current.network
}

export const networkProfile = () => state.current?.networkProfile

/** Read the conversation's existing runtime without taking a run lease. */
export async function packageSchema(sessionID: string, target?: typeof PackageWorkflow.Type, signal?: AbortSignal) {
  if (!connected()) return null
  const connection = await state.current?.ready
  return connection?.request?.("package.schema", target ? { sessionID, target } : { sessionID }, target ? 40_000 : 14_000, signal) ?? null
}

/** Whether the Host finished its handshake: before that, `acquire` waits for it (up to the handshake's 180 s). */
export function connected() {
  return state.current?.startup === "ready" && !state.current.closing
}

export function diagnosticsProfile() {
  const current = state.current
  if (!current || current.closing) return undefined
  return { root: current.root, resources: current.resources, network: current.network?.current()?.mode }
}

/**
 * The checks 0.4's product CLI made before the model (`v0.4.0:packages/opencode/src/cli/standalone-run.ts`), for the
 * product CLI's `run` (B2.7a4b): an operation the strict recovery journal keeps refuses any request
 * (`LOGINOM_RECOVERY_REQUIRED`); an automation request needs a saved connection (`LOGINOM_CONFIG_REQUIRED`) and ready
 * Help (`LOGINOM_CONNECTION_NOT_READY`), not the browser. Waits for the Host's handshake. Without a Host, as in a run
 * from source without resources, there is no journal to keep anything, and Loginom is not ready.
 */
export async function preflight(automation: boolean) {
  const connection = await state.current?.ready
  if (!connection?.request) return automation ? "LOGINOM_CONNECTION_NOT_READY" : undefined
  const status = Option.getOrUndefined(decodeStatus(await connection.request("connection.status", {})))
  if (!status) return "LOGINOM_REPLY_INVALID"
  if (status.recoveries?.length) return "LOGINOM_RECOVERY_REQUIRED"
  if (!automation) return undefined
  if (!status.generation) return "LOGINOM_CONFIG_REQUIRED"
  return connection.request("connection.ready", {}).then(
    () => undefined,
    () => "LOGINOM_CONNECTION_NOT_READY",
  )
}

/**
 * What a dashboard's preparation asks the Host before its chat (B2.9h), outside any session and lease, as 0.4's CLI
 * asked its own Host (`standalone-run.ts`): the connection's status, its readiness (`connection.ready` waits for the
 * catalog of the current generation) and the latest publication of a binding, read with the generation captured first,
 * which the Host refuses once it is gone. The Host settled before its handshake answered. Without a Host every request
 * rejects with `LOGINOM_HOST_NOT_READY`.
 */
export const dashboard = {
  status: connectionView,
  settled: async () => {
    await state.current?.ready
  },
  catalog: () => request("connection.ready", {}),
  readPublication: async (input: DashboardRead) => {
    const source = decodePublication(await request("dashboard.read", input))
    if (Option.isNone(source)) throw new Error("LOGINOM_REPLY_INVALID")
    return source.value
  },
}

export function recheckPackage(input: typeof PackageRecheck.Type) {
  return request("package.recheck", input)
}

export async function packageState(sessionID: string, signal: AbortSignal) {
  const result = await request("package.state", { sessionID }, undefined, signal).catch(() => null)
  signal.throwIfAborted()
  return result == null
    ? { open: null, path: null, modified: null, modifiedDetectedAt: null, lastSave: null, staleForSeconds: null }
    : decodePackageSnapshot(result)
}

export function packageCopyStatus(input: typeof CopyStatusRequest.Type, signal: AbortSignal) {
  return request("package-copy.status", input, input.generation === undefined ? 5_000 : packageCopyReviewTimeout + 5_000, signal)
    .then(Schema.decodeUnknownSync(CopyStatus))
    .catch(() => ({ kind: "unavailable" } as const))
}

export function packageCopyCompare(input: typeof CopyCompareRequest.Type, signal: AbortSignal) {
  return request("package-copy.compare", input, packageCopyReviewTimeout + 5_000, signal)
    .then(Schema.decodeUnknownSync(CopyComparison))
    .catch(() => ({ kind: "skipped", reason: "failed" } as const))
}

export async function packageInventory() {
  const sessions = [...(state.current?.sessions ?? [])]
  return sessions.length ? request("package.inventory", sessions) : []
}

export function packageAction(input: {
  sessionID: string
  path: string | null
  decision: "save" | "discard" | "clean"
  close: boolean
  targetId?: string
  identity?: WindowIdentity
}) {
  return request("package.action", input)
}

export async function preparePackageQuit(attempt: string, uncheckedSessions?: readonly string[]) {
  const current = state.current
  if (!current) return true
  if (current.packageQuit || current.closing) return false
  current.packageQuit = attempt
  if (!connected() && !current.sessions.size) {
    setTimeout(() => {
      if (current.packageQuit === attempt) current.packageQuit = undefined
    }, 120_000).unref()
    return true
  }
  try {
    const input = uncheckedSessions?.length ? { attempt, uncheckedSessions } : attempt
    return await request("package.quit.prepare", input, 8000).catch(() => false) === true
  } finally {
    if (current.packageQuit === attempt) current.packageQuit = undefined
  }
}

export async function releasePackageQuit(attempt: string) {
  const current = state.current
  const released = !connected() || await request("package.quit.release", attempt, 4500).catch(() => false) === true
  if (released && current?.packageQuit === attempt) current.packageQuit = undefined
  return released
}

export async function checkStepState(input: typeof StepCheckRequest.Type): Promise<typeof StepCheckResult.Type> {
  return request("checkStepState", input)
    .then(Schema.decodeUnknownSync(StepCheckResult))
    .catch(() => ({ state: "unavailable", retryAvailable: false }))
}

export const networkSettings = () => state.current?.networkSettings

export const connectionSettings = {
  request,
  startup() {
    const current = state.current
    if (!current?.closing) return current?.startup
  },
  /** A person asks to try again: a Host the service gave up on is started once more. */
  retry: () => state.current?.retry?.(),
  onApplication(listener: Loginom.ConnectionApplicationListener) {
    applicationListeners.add(listener)
    return () => applicationListeners.delete(listener)
  },
  holdTurn(session: string) {
    const id = randomUUID()
    const held = request("connection.settings.turn", { id, session, active: true }).catch(() => undefined)
    return async () => {
      await held
      await request("connection.settings.turn", { id, session, active: false }).catch(() => undefined)
    }
  },
}

async function connectionView(signal?: AbortSignal) {
  const view = Option.getOrUndefined(decodeView(await request("connection.status", {}, undefined, signal)))
  if (!view) throw new Error("LOGINOM_REPLY_INVALID")
  return view
}

export async function packageCopyFolder(signal?: AbortSignal) {
  const view = await connectionView(signal)
  if (view.state !== "ready" || !view.username || !view.folder) throw Error("LOGINOM_CONNECTION_NOT_READY")
  return view.folder
}

export const packageFolders = {
  async generation() {
    const view = await connectionView()
    const reason = packageConnectionError(view)
    if (reason) throw Error(reason)
    return view.generation
  },
  async read(input: ReadFolder, signal: AbortSignal) {
    signal.throwIfAborted()
    const reply = await request("packages.list", input, undefined, signal)
    signal.throwIfAborted()
    return decodeFolderListings(reply, input)
  },
}

export async function readPackageReferences(input: ReadReferences, signal: AbortSignal) {
  signal.throwIfAborted()
  const reply = await request("packages.references", input, undefined, signal)
  signal.throwIfAborted()
  const decoded = Schema.decodeUnknownOption(ReferenceResult, { onExcessProperty: "error" })(reply)
  if (Option.isNone(decoded)) throw Error("LOGINOM_REPLY_INVALID")
  return decoded.value
}

export async function uploadPackage(input: UploadInput, signal: AbortSignal) {
  signal.throwIfAborted()
  const view = await connectionView()
  if (view.generation !== input.generation) throw Error("LOGINOM_GENERATION_UNAVAILABLE")
  if (view.state !== "ready") throw Error("LOGINOM_CONNECTION_NOT_READY")
  return request("packages.upload", input, 145_000, signal)
}

async function readStoredPackage(
  method: "packages.schema" | "packages.variables",
  input: StoredPackage,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const view = await connectionView()
  if (view.generation !== input.generation) return null
  if (view.state !== "ready") throw Error("LOGINOM_CONNECTION_NOT_READY")
  const snapshot = await request(method, input, 145_000, signal)
  signal.throwIfAborted()
  const after = await connectionView()
  signal.throwIfAborted()
  if (after.generation !== input.generation) return null
  if (after.state !== "ready") throw Error("LOGINOM_CONNECTION_NOT_READY")
  return snapshot
}

export const storedPackageSchema = (input: StoredPackage, signal: AbortSignal) => readStoredPackage("packages.schema", input, signal)

export const storedPackageVariables = (input: StoredPackage, signal: AbortSignal) => readStoredPackage("packages.variables", input, signal)

async function request(method: string, input: unknown, timeout?: number, signal?: AbortSignal) {
  const current = state.current
  const connection = await current?.ready
  if (!connection?.request || current?.closing) throw new Error("LOGINOM_HOST_NOT_READY")
  return connection.request(method, input, timeout, signal)
}

export async function runRecovery(sessionID: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const current = state.current
  if (!current?.resources && !current?.startup) return { unsettledWork: false }
  const result = await request("work.recovery", { sessionID }, 6500, signal)
  return Schema.decodeUnknownSync(RunRecoveryStatus)(result)
}

export async function windowRequest(method: "window.place" | "window.show", input: unknown) {
  if (!connected()) return
  return request(method, input).catch(() => undefined)
}

// The panel of a finished turn waits for the person for as long as it takes, while the conversation's folder may be
// unloaded after an hour of rest. Any other loaded folder can then still show the conversation.
async function panelClicked(sessionID: string, action: WindowPanelAction) {
  const listeners = [...panelActions]
  const own = await Promise.all(listeners.map((listener) => listener(sessionID, action, false).catch(() => false)))
  if (action !== "stop" && !own.includes(true)) await listeners[0]?.(sessionID, action, true).catch(() => false)
}

/** Shows the panel in the conversation's window and tells whether the window still carries out something. */
export async function windowPanel(sessionID: string, panel: WindowPanel) {
  if (!connected()) return false
  return (await request("window.panel", { sessionID, panel }, 4_000).catch(() => undefined)) === true
}

export async function openPackageView(input: typeof PackageViewRequest.Type): Promise<typeof PackageViewStatus.Type> {
  if (!connected()) return "unavailable"
  const result = await request("window.openPackage", input, packageViewStartupTimeout + shortLoginShutdownTimeout)
    .catch(() => undefined)
  return Schema.is(PackageViewStatus)(result) ? result : "unavailable"
}

export async function checkWriteOutcome(input: typeof WriteOutcomeInput.Type, signal: AbortSignal): Promise<typeof WriteOutcomeResult.Type> {
  const reply = await request("loginom.write-outcome.check", input, undefined, signal)
  return Schema.decodeUnknownSync(WriteOutcomeResult)(reply)
}

export async function acceptWriteOutcome(input: typeof WriteOutcomeAccept.Type, signal: AbortSignal) {
  const reply = await request("loginom.write-outcome.accept", input, 38_000, signal)
  return Schema.decodeUnknownSync(WriteOutcomeResult)(reply)
}

export async function clearWriteOutcome(input: typeof WriteOutcomeClear.Type, signal: AbortSignal) {
  const reply = await request("loginom.write-outcome.clear", input, 15_000, signal)
  return Schema.decodeUnknownSync(WriteOutcomeResult)(reply)
}

export async function acceptedWriteCalls(input: typeof ResumeWriteCheck.Type, signal: AbortSignal) {
  const reply = await request("loginom.write-outcome.acceptedCalls", input, undefined, signal)
  return Schema.decodeUnknownSync(WriteAcceptances)(reply)
}

export async function checkBeforeContinue(input: typeof ResumeWriteCheck.Type, signal: AbortSignal) {
  const reply = await request("loginom.write-outcome.checkBeforeContinue", input, 40_000, signal)
  return Schema.decodeUnknownSync(ResumeWriteResult)(reply)
}

/** Releases every lease still held, disconnects and closes the Host. Idempotent: soft stop (B2.3b) may call it first. */
export function close() {
  const current = state.current
  if (!current) return Promise.resolve()
  current.stopping.abort()
  current.closing ??= (async () => {
    await Promise.all([...current.held.keys()].map(release))
    const connection = await current.ready
    try {
      await connection?.close()
    } catch (error) {
      if (error instanceof Error && error.message === "LOGINOM_PACKAGE_VIEW_CLOSE_BLOCKED") {
        current.closing = undefined
        current.stopping = new AbortController()
      }
      throw error
    } finally {
      if (current.closing) LoginomHost.disconnect()
    }
  })()
  return current.closing
}

/**
 * A Host run for one execution of `session`, recorded until `release`; `undefined` without a ready Host. A Host that
 * refuses the run rejects with its reason (for example `LOGINOM_RECOVERY_REQUIRED`), which the model is told (B2.5d).
 */
export async function acquire(session: string) {
  const current = state.current
  if (!current || current.closing || current.packageQuit) return undefined
  if (!(await current.ready) || current.closing || current.packageQuit) return undefined
  // Recorded before the Host run exists, so a process killed at any point after this leaves the record behind.
  const file = join(current.root, "leases", randomUUID() + ".json")
  await writeFile(file + ".tmp", JSON.stringify({ session, pid: process.pid }), { mode: 0o600 })
  await rename(file + ".tmp", file)
  const lease = await LoginomHost.acquire(session).catch(async (error) => {
    await rm(file, { force: true })
    throw error
  })
  if (!lease) {
    await rm(file, { force: true })
    return undefined
  }
  current.held.set(lease, file)
  current.sessions.add(session)
  return lease
}

export async function release(lease: Lease) {
  const current = state.current
  const file = current?.held.get(lease)
  current?.held.delete(lease)
  try {
    await lease.release()
  } finally {
    if (file) await rm(file, { force: true })
  }
}

/** Waits `delay`; false once `signal` aborts. */
function pause(delay: number, signal: AbortSignal) {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise<boolean>((resolve) => {
    const stop = () => {
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop)
      resolve(true)
    }, delay)
    signal.addEventListener("abort", stop, { once: true })
  })
}

export const windows = {
  async list() {
    if (!connected()) return []
    const value = await request("windows.list", {}).catch(() => undefined)
    return Option.getOrElse(decodeWindows(value), () => [])
  },
  onChanged(listener: () => void) {
    windowsChanged.add(listener)
    return () => {
      windowsChanged.delete(listener)
    }
  },
  /**
   * A person's click in the panel of a conversation's window. The listener answers whether the conversation is its own;
   * `adopted` asks it to act for one that nobody owns.
   */
  onPanelAction(listener: PanelListener) {
    panelActions.add(listener)
    return () => {
      panelActions.delete(listener)
    }
  },
}

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return (error as { code?: string }).code === "EPERM"
  }
}

// The bundled Node and the Host entry that `build-cli.ts` stages into the resources (`host/node-host.mjs`).
function nodeHost(root: string, resources: string, browserRecovery?: boolean, network?: NetworkMode.Live) {
  return async () => {
    const start = await network?.snapshot()
    const host = await launchNodeHost({
      node: join(resources, bundledNodeRelativePath()),
      entry: join(resources, "host", "node-host.mjs"),
      root,
      resources,
      browserRecovery,
      network: start && hostNetwork(start),
      onConnectionApplication: (outcome, event) => applicationListeners.forEach((listener) => listener(outcome, event)),
      // As the Desktop Host of 0.4, the user sees the browser at work. The product CLI's `run --headless` reaches only the
      // private server of that run (B2.7a4b): the profile's service started its Host before, for every client. Strict
      // recovery holds for a server of a CLI profile started with it, as for each process of 0.4's CLI; never for
      // Desktop's (`loginom-host/AGENTS.md`).
      headless: process.env.LOGINOM_AI_AGENT_HEADLESS === "1",
      // The web service shows this window to a person too, so it needs the same guard and panel.
      desktopWindow: process.env.LOGINOM_AI_AGENT_SERVICE_IDENTITY === "desktop" || liveWindow,
      // Desktop's service gets the application version (B4.9), as 0.4's Desktop Host did; a built CLI's Host reads its
      // version from `cli-manifest.json`, so a profile's service ignores the value a Desktop terminal passed down.
      resourceVersion:
        process.env.LOGINOM_AI_AGENT_CLI_ROOT === undefined
          ? process.env.LOGINOM_AI_AGENT_RESOURCE_VERSION || undefined
          : undefined,
      strictRecovery:
        process.env.LOGINOM_AI_AGENT_CLI_ROOT !== undefined && process.env.LOGINOM_AI_AGENT_STRICT_RECOVERY === "1",
      desktopWriteOutcomes: process.env.LOGINOM_AI_AGENT_CLI_ROOT === undefined,
      // 0.4.2 enabled it for the CLI's `run` only (`standalone-run.ts`): `forward` marks the private server of a run, so a
      // service, Desktop's server and `serve` never close a package. The runtime then writes `saved-package-cleanup.json`.
      closeSavedPackageOnShutdown:
        process.env.LOGINOM_AI_AGENT_CLI_ROOT !== undefined && process.env.LOGINOM_AI_AGENT_CLOSE_SAVED_PACKAGE === "1",
      environment: process.env,
    })
    if (!network) return host
    // The Host has no snapshot of its own. Send every change, the one made during its handshake too, until the Host
    // confirms it: a window it does not hear about would stay on the Internet.
    let wanted = start && hostNetwork(start)
    let confirmed = JSON.stringify(wanted)
    let sending = false
    const send = async (snapshot: NetworkMode.Snapshot) => {
      wanted = hostNetwork(snapshot)
      if (sending) return
      sending = true
      while (host.alive && JSON.stringify(wanted) !== confirmed) {
        const next = wanted
        const heard = await host.request("network.set", next, 10_000).then(() => true, () => false)
        if (heard) confirmed = JSON.stringify(next)
        else await new Promise((resolve) => setTimeout(resolve, networkRetry).unref())
      }
      sending = false
    }
    const stop = network.onChange((snapshot) => void send(snapshot))
    void send(await network.snapshot())
    const close = host.close
    host.close = () => close().finally(stop)
    return host
  }
}

const networkRetry = 250

function hostNetwork({ mode, allowed, collects }: NetworkMode.Snapshot) {
  return { mode, allowed, ...(collects && { collects }) }
}
