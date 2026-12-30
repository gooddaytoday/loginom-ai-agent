import { inputStore, type InputFile } from "./inputs"
import { appendFile, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { basename, dirname, isAbsolute, join, posix, relative, sep } from "node:path"
import { tmpdir } from "node:os"
import { createHash, randomUUID } from "node:crypto"
import { setTimeout } from "node:timers/promises"
import { SessionID } from "@opencode/schema/session-id"
import { PackageObservation, PackagePath, type PackageAccess, type PackageRecheck } from "./package-access"
import { CopyRollbackBlocked, CopyStatus, packageCopyReviewTimeout, type CopyComparison, type CopyCompareRequest, type CopyRequest, type CopyStatusRequest } from "./package-copy"
import { decodePackageInspection, packageInspectTimeout } from "./package-inspect"
import { accepts, allows } from "@loginom-ai-agent/product/network-address"
import type { Snapshot } from "@loginom-ai-agent/product/network-mode"
import { Option, Schema } from "effect"
import { Loginom } from "./loginom"
import { WindowPanelAction, WindowSnapshot, type WindowPanel } from "./windows"
import { RuntimeStartupError, supervise, superviseKnowledge } from "./supervisor"
import { connectionService, type RuntimeHandle } from "./connection/connection-service"
import { connectionStore, type ActiveConnection } from "./connection/connection-store"
import type { CredentialCodec } from "./connection/credentials"
import { recoveryStore } from "./connection/recovery-store"
import { AcceptedTarget, FileObservation, SavedCopyDigest, stepWriteVerdict, writeOutcomes, writeStep, type WriteRecord } from "./connection/write-outcomes"
import { type WriteCallRef, StepCheckResult, StepOperationId, type WriteOutcomeResult } from "./step-state"
import { fileReferences } from "./file-reference"
import { hostException } from "./errors"
import { dashboardRequest, type DashboardStorageOperation } from "../../loginom-runtime/src/dashboard-storage.mjs"
import { DashboardRead, DashboardDelete, DashboardDeleteResult, DashboardPublish, PublicationRef, PublicationSet, PublicationSource, PublicationWrite, decodeDashboardDeleteResult } from "./dashboard"
import { legacyCopyTarget, legacyPackageSaveFingerprint, packageCopyJournal, packageCopyPaths, packageCopySaveKey, packageCopyScope, readPackageCopyJournal, readPackageCopyStatus } from "../../loginom-runtime/src/package-copy-source.mjs"
import { verifyResources } from "../../loginom-runtime/src/resources.mjs"
import release from "../../product/loginom-release.json"
import { startupDiagnostic } from "../../loginom-runtime/client/lib/catalog.mjs"
import { launchNodeHost, NodeHostStartupError } from "./node-client"
import { NodeOutputReply, type NodeOutputReceipt } from "./node-output"
import { decodeBusySnapshot } from "./step-progress"
import { packageFolderPath } from "../../loginom-runtime/src/package-folder-path.mjs"
import { decodeFolderListings, decodePackageStorageListing, Package, packageConnectionError, ReadFolder, StoredPackage } from "./package-folder"
import { readReferenceTarget, scanPackageReferences } from "./package-references"
import { ReadReferences, referencesNotChecked } from "./package-references-contract"
import { retainRuns } from "./run-retention"
import { packageViewStartupTimeout, shortLoginShutdownTimeout } from "../../loginom-runtime/src/short-login-timeouts.mjs"
import { UploadInput, validUpload } from "./package-upload"
import { BrowserPID, startupWindowBounds, type WindowBounds, type WindowChat, type WindowPlacement } from "./browser-window"
import { maxPackageBytes, type PackageWorkflow, savedPackageSchema, windowPackageSchema } from "./package-schema"
import { chatId } from "./host-port"
import type { WindowIdentity } from "./window-identity"

// The Runtime cannot confirm its log out later than 120 s after its start, and an open session holds a Loginom seat.
const folderReaderTimes = { rest: 20_000, life: 90_000 }
// A folder request may take three minutes on its way to the Host. Its browser needs its share to sign out, and the
// reading itself at least half a minute, so the turn has to come within the rest of the time.
const folderReadTime = 180_000 - shortLoginShutdownTimeout - 5_000
const folderTurnTime = folderReadTime - 30_000

const PreparedCopy = Schema.Struct({
  original: PackagePath,
  path: PackagePath,
  baseline: SavedCopyDigest,
  beginWriteID: Schema.optionalKey(Schema.String),
  publicationAccepted: Schema.optionalKey(Schema.Literal(true)),
  discarded: Schema.optionalKey(Schema.Literal(false)),
  replacement: Schema.optionalKey(Schema.Never),
  version: Schema.optionalKey(Schema.Never),
})
const PreparedCopyJournal = Schema.Struct({
  pending: Schema.optionalKey(Schema.Never),
  copy: PreparedCopy,
})
const PendingCopyJournal = Schema.Struct({
  pending: Schema.Struct({
    id: Schema.String.check(Schema.isPattern(/^package-copy-[a-f0-9-]{36}$/)),
    action: Schema.Literal("begin"),
    input: Schema.Struct({ originalPath: PackagePath, operationId: Schema.NullOr(StepOperationId) }),
    paths: Schema.Tuple([PackagePath, PackagePath, Schema.String]),
    before: Schema.Record(Schema.String, Schema.NullOr(SavedCopyDigest)),
    after: Schema.Record(Schema.String, Schema.NullOr(SavedCopyDigest)),
    next: PreparedCopyJournal,
  }),
})

function resourceStartupError(error: unknown) {
  // JSON parser errors can quote the contents of the damaged manifest.
  return error instanceof SyntaxError
    ? Object.assign(new SyntaxError("Resource manifest contains invalid JSON"), { code: "LOGINOM_RESOURCES_INVALID" })
    : error
}

// Installer and CLI setup share the exact Host cache identity and verifier.
export async function verifyInstallationResources(options: {
  root: string
  resources: string
  resourceVersion: string
  signal?: AbortSignal
  forceHash?: boolean
}) {
  const started = performance.now()
  const phase = async (status: string, detail: object = {}) => {
    await mkdir(options.root, { recursive: true, mode: 0o700 }).catch(() => undefined)
    await appendFile(
      join(options.root, "startup-phases.jsonl"),
      JSON.stringify({
        version: 1,
        recorded_at: new Date().toISOString(),
        phase: "resources.verify",
        scope: "installation",
        status,
        duration_ms: Math.round(performance.now() - started),
        pid: process.pid,
        ...detail,
      }) + "\n",
      { mode: 0o600 },
    ).catch(() => undefined)
  }
  await phase("starting")
  try {
    const verified = await verifyResources(options.resources, {
      nodePath: join(options.resources, "bin", process.platform === "win32" ? "node.exe" : "node"),
      nodeVersion: release.nodeVersion,
      cachePath: join(options.root, "resource-verification.json"),
      cacheVersion: options.resourceVersion,
      forceHash: options.forceHash !== false,
      requireCache: true,
      signal: options.signal,
    })
    await phase("ready", verified.verification)
    return verified
  } catch (error) {
    const diagnostic = startupDiagnostic(error)
    if (diagnostic && !diagnostic.code && /^LOGINOM_[A-Z_]+$/.test(diagnostic.message))
      diagnostic.code = diagnostic.message
    await phase("failed", { error: diagnostic })
    throw error
  }
}

export async function warmInstallationBrowser(options: {
  root: string
  resources: string
  verified: Awaited<ReturnType<typeof verifyInstallationResources>>
  // Tests may shorten this private budget, never increase the production limit.
  timeoutMs?: number
}) {
  const started = performance.now()
  const budget = Math.max(1, Math.min(60_000, options.timeoutMs ?? 60_000))
  const deadline = started + budget
  const reserve = Math.min(10_000, budget / 3)
  const remaining = () => {
    const left = Math.floor(deadline - performance.now() - reserve)
    if (left <= 0) throw Object.assign(Error("LOGINOM_BROWSER_WARMUP_TIMEOUT"), { code: "ETIMEDOUT" })
    return left
  }
  const path = join(options.root, "browser-warmup.json")
  let profile: string | undefined
  let failure: unknown
  const cleanup = { confirmed: true, exit: undefined as { code: number | null; signal: string | null } | undefined }
  const receipt = () => ({
    protocol: 1,
    profile,
    manifestHash: options.verified.manifestHash,
    browserHash: options.verified.browserHash,
  })
  const removeProfile = async () => {
    if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
  }
  try {
    const previous = await readFile(path, "utf8").then(
      (text) => JSON.parse(text),
      () => undefined,
    )
    if (previous?.profile) {
      const parent = dirname(previous.profile)
      const temporary = tmpdir()
      if (
        previous.protocol !== 1 ||
        !/^lbw[A-Za-z0-9]{6}$/.test(basename(previous.profile)) ||
        (process.platform === "win32" ? parent.toLowerCase() !== temporary.toLowerCase() : parent !== temporary)
      )
        throw Object.assign(Error("LOGINOM_BROWSER_WARMUP_PROFILE_INVALID"), {
          code: "LOGINOM_BROWSER_WARMUP_PROFILE_INVALID",
        })
      profile = previous.profile
      await removeProfile()
    }
    profile = undefined
    remaining()
    profile = await mkdtemp(join(tmpdir(), "lbw"))
    await writeFile(path, JSON.stringify({ ...receipt(), status: "starting" }) + "\n", { mode: 0o600 })
    const phases = join(options.root, "browser-warmup-phases.jsonl")
    if (
      await stat(phases).then(
        (s) => s.size > 1024 * 1024,
        () => false,
      )
    ) {
      await rm(phases + ".1", { force: true }).catch(() => undefined)
      await rename(phases, phases + ".1").catch(() => undefined)
    }
    cleanup.confirmed = false
    const worker = await launchNodeHost(
      {
        node: options.verified.nodePath,
        entry: join(options.resources, "runtime/src/browser-warmup-entry.mjs"),
        root: options.root,
        resources: options.resources,
        headless: true,
      },
      {
        start: Math.min(15_000, remaining()),
        close: Math.min(5000, reserve / 2),
        terminate: Math.min(2000, reserve / 4),
        teardown: reserve,
      },
    )
    try {
      const timeout = Math.min(30_000, remaining())
      const result = await worker.request(
        "warm",
        { browserPath: options.verified.browserPath, profile, timeout_ms: timeout },
        // Warm replies after Chromium closes. Its IPC budget includes that work;
        // the browser launch itself still has the separate 30-second ceiling.
        remaining(),
      )
      if (!result || typeof result !== "object" || !("warmed" in result) || result.warmed !== true) {
        if (result && typeof result === "object" && "reason" in result) failure = result.reason
        throw Error("LOGINOM_BROWSER_WARMUP_FAILED")
      }
    } finally {
      await worker.close()
      cleanup.confirmed = true
      cleanup.exit = await worker.exited
    }
    await removeProfile()
    await writeFile(
      path,
      JSON.stringify({
        ...receipt(),
        status: "ready",
        closed_ack: true,
        node_exit_code: cleanup.exit.code,
        duration_ms: Math.round(performance.now() - started),
        completed_at: new Date().toISOString(),
      }) + "\n",
      { mode: 0o600 },
    )
  } catch (error) {
    if (error instanceof NodeHostStartupError) cleanup.confirmed = error.cleanupConfirmed
    const removal = await removeProfile().then(
      () => undefined,
      (error: unknown) => startupDiagnostic(error),
    )
    const reason = startupDiagnostic(failure ?? error)
    if (reason && !reason.code)
      reason.code = /^LOGINOM_[A-Z_]+$/.test(reason.message) ? reason.message : "LOGINOM_BROWSER_WARMUP_FAILED"
    await writeFile(
      path,
      JSON.stringify({
        ...receipt(),
        status: "failed",
        reason,
        closed_ack: cleanup.confirmed,
        node_exit_code: cleanup.exit?.code,
        ...(removal ? { cleanup_error: removal } : {}),
        duration_ms: Math.round(performance.now() - started),
        completed_at: new Date().toISOString(),
      }) + "\n",
      { mode: 0o600 },
    ).catch(() => undefined)
    throw Error("LOGINOM_BROWSER_WARMUP_FAILED", { cause: error })
  }
}

/** What the Host needs of the service's network snapshot. */
export type HostNetwork = Pick<Snapshot, "mode" | "allowed" | "collects">

export async function createLoginomHost(options: {
  root: string
  resources: string
  resourceVersion?: string
  codec: CredentialCodec
  environment?: NodeJS.ProcessEnv
  headless?: boolean
  desktopWindow?: boolean
  preflightHeadless?: boolean
  strictRecovery?: boolean
  desktopWriteOutcomes?: boolean
  closeSavedPackageOnShutdown?: boolean
  // Private launcher capability baked into packaged release builds; never from env or the model.
  browserRecovery?: boolean
  // The service's snapshot at start; `setNetwork` brings the later ones. Without it the Host is on the Internet.
  network?: HostNetwork
  checkKnowledge?: () => Promise<void>
  // The Node entry may wrap replacement preparation in a CON-08 fixture build.
  prepareConnectionSwitch?: (prepare: () => Promise<RuntimeHandle>, signal: AbortSignal) => Promise<RuntimeHandle>
  onConnectionApplication?: Loginom.ConnectionApplicationListener
  // How long the package list keeps its signed-in browser after the last folder, and at most.
  folderReader?: { rest: number; life: number }
  // How long a request to read folders waits for its turn.
  folderTurn?: number
  // How often a window that has to leave is asked whether its package is safe now.
  retireInterval?: number
}) {
  if (![options.root, options.resources].every(isAbsolute)) throw new Error("LOGINOM_ABSOLUTE_PATH_REQUIRED")
  const root = options.root
  const runtimeStateDir = join(root, "runtime")
  const resources = options.resources
  const environment = { ...(options.environment ?? process.env) }
  const inputs = inputStore(join(root, "inputs"))
  const references = fileReferences(join(root, "file-references"))
  await references.cleanup()
  const connections = connectionStore(join(root, "connection"), options.codec)
  const journal = await recoveryStore(join(root, "recovery"), { strict: options.strictRecovery === true })
  const writes = options.desktopWriteOutcomes && !options.strictRecovery
    ? await writeOutcomes(join(root, "write-outcomes"), (generation) => connections.identity(generation)
        .then((identity) => identity && packageCopyScope(identity))
        .catch(() => undefined))
    : undefined
  const generations = new Map<
    number,
    {
      connection: ActiveConnection
      knowledge: Awaited<ReturnType<typeof superviseKnowledge>>
      catalog: Promise<unknown>
      ready: Promise<void>
      children: Map<string, Promise<Runtime>>
      packageViews: Map<string, PackageView>
    }
  >()
  const restarts = new Map<string, number>()
  const lost = new Set<string>()
  const stale = new Set<string>()
  // Chats whose window is stale only because a step in it is unresolved: it is fit again once that step settles.
  const unresolvedStep = new Set<string>()
  const sampleCleanupPending = new WeakSet<Promise<Runtime>>()
  // Conversations whose window was replaced without their own request: the first prepare in the new one says so.
  const windowRestarts = new Set<string>()
  const windowListeners = new Set<() => void>()
  const panelListeners = new Set<(sessionID: SessionID, action: WindowPanelAction) => void>()
  const windows = { closing: false }
  let network: HostNetwork = options.network ?? { mode: "online", allowed: [] }
  function networkClosed(address: string) {
    return hostException({ error: "LOGINOM_NETWORK_CLOSED", details: { address: new URL(address).origin } })
  }
  /** The servers a browser of this connection opens, or `undefined` on the Internet. Refuses before any process starts. */
  function browserNetwork(address: string) {
    if (network.mode === "online") return undefined
    if (!accepts(network, address)) throw networkClosed(address)
    return { allowed: [...new Set([...network.allowed, new URL(address).origin])] }
  }
  /** Whether a browser started with `known` reaches a server the contour excludes now. */
  function looser(known: { allowed: readonly string[] } | undefined, address: string) {
    const own = new URL(address).origin
    return network.mode === "closed" &&
      (!known || !accepts(network, address) || known.allowed.some((origin) => origin !== own && !allows(network, origin)))
  }
  // Starting browsers. `stop` ends one the contour does not cover any more.
  const starting = new Set<{ address: string; repeatable: boolean; network?: { allowed: readonly string[] }; stop: AbortController }>()
  function windowsChanged() {
    for (const listener of windowListeners) listener()
  }
  const conversations = new WeakMap<Promise<Runtime>, SessionID | undefined>()
  const windowSnapshots = new WeakMap<Promise<Runtime>, WindowSnapshot>()
  const startupCleanup = { failed: false }
  const shutdown = { failed: false }
  const validationCache = {
    directory: join(root, "validation", "http-cache"),
    connection: undefined as ActiveConnection | undefined,
    inUse: false,
    failed: false,
  }
  const resourceController = new AbortController()
  const resourceStarted = performance.now()
  // Desktop supplies its version; packaged CLI already carries the version in
  // its verified artifact manifest. Development fixtures may omit it.
  const resourceVersion =
    options.resourceVersion ??
    (await readFile(join(resources, "../../cli-manifest.json"), "utf8")
      .then(
        (text) => JSON.parse(text)?.metadata?.version ?? "",
        () => "",
      )
      .catch(() => ""))
  // Start before the settings click. No browser is admitted until this pass
  // drains; unchanged installations use the owner-authorized profile cache.
  const resourceCachePath = join(root, "resource-verification.json")
  let prewarmHashedAll = false
  const verifiedResources = appendFile(
    join(root, "startup-phases.jsonl"),
    JSON.stringify({
      version: 1,
      recorded_at: new Date().toISOString(),
      phase: "resources.verify",
      status: "starting",
      pid: process.pid,
    }) + "\n",
    { mode: 0o600 },
  )
    .catch(() => undefined)
    .then(() =>
      verifyResources(resources, {
        nodePath: join(resources, "bin", process.platform === "win32" ? "node.exe" : "node"),
        nodeVersion: release.nodeVersion,
        signal: resourceController.signal,
        cachePath: resourceCachePath,
        cacheVersion: resourceVersion,
      }),
    )
    .then(
      async (result) => {
        prewarmHashedAll = result.verification.hashedFiles === result.manifest.files.length
        await appendFile(
          join(root, "startup-phases.jsonl"),
          JSON.stringify({
            version: 1,
            recorded_at: new Date().toISOString(),
            phase: "resources.verify",
            status: "ready",
            duration_ms: Math.round(performance.now() - resourceStarted),
            files: result.manifest.files.length,
            pid: process.pid,
            ...result.verification,
          }) + "\n",
          { mode: 0o600 },
        ).catch(() => undefined)
        return result.manifestHash
      },
      async (error) => {
        await appendFile(
          join(root, "startup-phases.jsonl"),
          JSON.stringify({
            version: 1,
            recorded_at: new Date().toISOString(),
            phase: "resources.verify",
            status: "failed",
            duration_ms: Math.round(performance.now() - resourceStarted),
            error: startupDiagnostic(resourceStartupError(error)),
          }) + "\n",
          { mode: 0o600 },
        ).catch(() => undefined)
        // The real runtime still performs full verification if prewarming failed.
        // This preserves fail-closed admission and the original classified failure.
        return undefined
      },
    )
  // Nothing waits for the cleanup of old runs but the close, which stops it between files.
  const runCleanup = new AbortController()
  let cleaningRuns: Promise<unknown> = verifiedResources
  function cleanRuns() {
    cleaningRuns = cleaningRuns.then(async () => {
      for (const directory of [runtimeStateDir, join(root, "validation")]) await retainRuns(directory, { signal: runCleanup.signal })
    }).catch(() => undefined)
  }
  cleanRuns()
  type Runtime = Awaited<ReturnType<typeof supervise>> & { network?: { allowed: readonly string[] } }
  type PackageViewClose = "closed" | "busy" | "unavailable"
  type PackageView = { runtime: Promise<Runtime>; ready?: Runtime; closing?: Promise<PackageViewClose> }
  async function readRuntimeWork(child: Promise<Runtime>) {
    const result = await (await child).request("work", undefined, 5000)
    if (
      !result ||
      typeof result !== "object" ||
      !("activeWork" in result) ||
      typeof result.activeWork !== "boolean" ||
      !("unsettledWork" in result) ||
      typeof result.unsettledWork !== "boolean" ||
      !("dispatching" in result) ||
      typeof result.dispatching !== "boolean"
    )
      throw new Error("LOGINOM_REPLY_INVALID")
    return { activeWork: result.activeWork, unsettledWork: result.unsettledWork, dispatching: result.dispatching }
  }
  async function runtimeForShutdown(child: Promise<Runtime>) {
    try {
      return await child
    } catch (error) {
      if (error instanceof RuntimeStartupError && error.cancelled && error.cleanupConfirmed) return
      throw error
    }
  }
  const decodeWindow = Schema.decodeUnknownOption(Schema.NullOr(WindowSnapshot))
  const readyRuntimes = new WeakMap<Promise<Runtime>, Runtime>()
  const closingRuntimes = new WeakMap<Runtime, Promise<void>>()
  const exitedRuntimes = new WeakSet<Runtime>()
  function retain(generation: { connection: ActiveConnection; children: Map<string, Promise<Runtime>> }, chat: string, child: Promise<Runtime>) {
    const tracked = child.then((runtime) => {
      void runtime.exited.then(() => {
        exitedRuntimes.add(ready)
        if (options.closeSavedPackageOnShutdown === true && !closingRuntimes.has(ready)) shutdown.failed = true
        if (generation.children.get(chat) !== tracked) return
        lost.add(chat)
        // It died by itself, and what the scheme had after its last save died with it.
        if (!closingRuntimes.has(ready)) windowRestarts.add(chat)
        generation.children.delete(chat)
        if (conversations.get(tracked) && windowSnapshots.has(tracked) && !stale.has(chat))
          void activeWindowsChanged(generation.connection.generation)
      })
      const ready = {
        ...runtime,
        close() {
          const pending = closingRuntimes.get(ready)
          if (pending) return pending
          const closing = runtime.close().catch((error: unknown) => {
            if (options.closeSavedPackageOnShutdown === true) shutdown.failed = true
            throw error
          })
          closingRuntimes.set(ready, closing)
          return closing
        },
      }
      readyRuntimes.set(tracked, ready)
      if (conversations.get(tracked) && windowSnapshots.has(tracked))
        void activeWindowsChanged(generation.connection.generation)
      return ready
    })
    generation.children.set(chat, tracked)
    tracked.catch(() => {
      if (generation.children.get(chat) === tracked) generation.children.delete(chat)
    })
    return tracked
  }
  async function activeWindowsChanged(generation: number) {
    if (!windows.closing && (await service.api.status()).generation === generation) windowsChanged()
  }
  async function prepareValidationCache(connection: ActiveConnection) {
    try {
      const previous = validationCache.connection
      if (!previous || previous.url !== connection.url || previous.username !== connection.username ||
          previous.password !== connection.password) {
        await rm(validationCache.directory, { recursive: true, force: true })
        await mkdir(validationCache.directory, { recursive: true, mode: 0o700 })
        validationCache.connection = connection
      }
      return true
    } catch {
      // A cache is optional; filesystem failure must not prevent a fresh login.
      validationCache.connection = undefined
      return false
    }
  }
  type PackagePurpose = "packageScan" | "packageBrowse" | {
    packageFolder: string
    packageQuery?: string
    packageUpload?: UploadInput
    packagePath?: string
    packageDownload?: true
    packageInspect?: true
  }
  async function launch(
    connection: ActiveConnection,
    chat: string,
    purpose: "validation" | "dashboard" | "chat" | PackagePurpose | { packageView: string },
    signal?: AbortSignal,
    deadline?: number,
    validationHttpCache = false,
    validationLogout = false,
    onWindow?: (value: unknown) => void,
    onPanel?: (value: unknown) => void,
  ) {
    browserNetwork(connection.url)
    const validation = purpose === "validation"
    const folder = typeof purpose === "object" && "packageFolder" in purpose ? purpose : undefined
    const packageView = typeof purpose === "object" && "packageView" in purpose ? purpose.packageView : undefined
    const packageFolder = folder?.packageFolder
    const packageServer = purpose === "packageScan" || purpose === "packageBrowse"
    const packageStorage = packageFolder !== undefined || packageServer
    // The package list is only a convenience: it gives its Loginom session back before anything else asks for one.
    if (!packageStorage && folderReader) {
      // A folder being read takes a fraction of a second; a sign-in that has only begun gives up its place.
      const reader = folderReader
      retireFolderReader()
      await Promise.race([reader.closed, setTimeout(3000, undefined, { ref: false })])
      reader.stop()
    }
    const startupDeadline = deadline ?? Date.now() + (packageView ? packageViewStartupTimeout : validation ? 210_000 : 120_000)
    if (signal?.aborted) throw RuntimeStartupError.cancelledBeforeSpawn(signal)
    const timeout = AbortSignal.timeout(Math.max(1, startupDeadline - Date.now()))
    const waiting = signal ? AbortSignal.any([signal, timeout]) : timeout
    const cancelled: { reject?: (error: unknown) => void } = {}
    const cancel = () =>
      cancelled.reject?.(
        signal?.aborted
          ? RuntimeStartupError.cancelledBeforeSpawn(signal)
          : Error("LOGINOM_RUNTIME_TIMEOUT", {
              cause: Object.assign(Error("Resource prewarm did not finish before the startup deadline"), {
                code: "LOGINOM_RESOURCE_PREWARM_PENDING",
              }),
            }),
      )
    const waitStarted = performance.now()
    const stateDir = validation ? join(root, "validation")
      : packageStorage ? join(root, "package-list") : runtimeStateDir
    // Keep an admitted start on one journal across a later credential erasure.
    const retiredAt = options.codec.retireDesktopSecrets && !packageStorage
      ? (await connections.retired()).at
      : undefined
    const startupLogDir = retiredAt === undefined ? undefined : join(stateDir, `startup-${Math.ceil(retiredAt)}`)
    const failureDir = startupLogDir ?? stateDir
    const phaseLog = join(startupLogDir ?? (packageStorage ? stateDir : root), "startup-phases.jsonl")
    if (packageStorage) await mkdir(stateDir, { recursive: true, mode: 0o700 })
    if (startupLogDir) await mkdir(startupLogDir, { recursive: true, mode: 0o700 }).catch(() => undefined)
    const failLaunch = async (phase: "resources.wait" | "resources.verify", error: unknown): Promise<never> => {
      await mkdir(failureDir, { recursive: true, mode: 0o700 })
        .then(() =>
          appendFile(
            join(failureDir, "startup-failures.jsonl"),
            JSON.stringify({
              version: 1,
              recorded_at: new Date().toISOString(),
              phase,
              status: "failed",
              generation: connection.generation,
              chat,
              elapsed_ms: Math.round(performance.now() - waitStarted),
              error: startupDiagnostic(error, [connection.username, connection.password, connection.apiKey]),
            }) + "\n",
            { mode: 0o600 },
          ),
        )
        .catch(() => undefined)
      throw error
    }
    await appendFile(
      phaseLog,
      JSON.stringify({
        version: 1,
        recorded_at: new Date().toISOString(),
        phase: "resources.wait",
        status: "starting",
        generation: connection.generation,
        chat,
      }) + "\n",
      { mode: 0o600 },
    ).catch(() => undefined)
    const resourceManifestHash = await Promise.race([
      verifiedResources,
      new Promise<never>((_resolve, reject) => {
        cancelled.reject = reject
        waiting.addEventListener("abort", cancel, { once: true })
        if (waiting.aborted) cancel()
      }),
    ])
      .catch((error: unknown) => failLaunch("resources.wait", error))
      .finally(() => waiting.removeEventListener("abort", cancel))
    await appendFile(
      phaseLog,
      JSON.stringify({
        version: 1,
        recorded_at: new Date().toISOString(),
        phase: "resources.wait",
        status: "ready",
        generation: connection.generation,
        chat,
        duration_ms: Math.round(performance.now() - waitStarted),
      }) + "\n",
      { mode: 0o600 },
    ).catch(() => undefined)
    if (signal?.aborted) throw RuntimeStartupError.cancelledBeforeSpawn(signal)
    if (Date.now() >= startupDeadline)
      return failLaunch(
        "resources.wait",
        Error("LOGINOM_RUNTIME_TIMEOUT", {
          cause: Object.assign(Error("Resource prewarm exhausted the startup deadline"), {
            code: "LOGINOM_RESOURCE_PREWARM_PENDING",
          }),
        }),
      )
    const manifest = await readFile(join(resources, "resource-manifest.json"), "utf8")
      .then((text) => {
        const parsed = JSON.parse(text)
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
          throw Object.assign(new Error("Resource manifest must be a JSON object"), { code: "LOGINOM_RESOURCES_INVALID" })
        return parsed
      })
      .catch((error: unknown) => failLaunch("resources.verify", resourceStartupError(error)))
    // Mutate cache state only after the existing resource-verification admission.
    const httpCache = validationHttpCache && await prepareValidationCache(connection)
    const desktopWindow = Boolean(packageView) || purpose === "chat" && options.desktopWindow === true && !options.headless
    const windowBounds = desktopWindow && !packageView ? await startupWindowBounds(root, chat) : undefined
    const input = {
      node: join(resources, "bin", process.platform === "win32" ? "node.exe" : "node"),
      entry: join(resources, "runtime/src/managed-entry.mjs"),
      resources,
      stateDir,
      startupLogDir,
      closeDiagnosticsDir: purpose === "chat" ? environment.LOGINOM_AI_AGENT_RUN_CHECK_ACK_DIR : undefined,
      generation: connection.generation,
      chat,
      connection,
      validation,
      packageFolder,
      packageScan: packageServer || undefined,
      packageQuery: folder?.packageQuery,
      packageUpload: folder?.packageUpload,
      packagePath: folder?.packagePath,
      packageView,
      packageDownload: folder?.packageDownload,
      packageInspect: folder?.packageInspect,
      validationHttpCache: httpCache,
      validationLogout,
      // CLI supplies its explicit browser policy for background launches too.
      headless: !packageView && (packageStorage || (purpose === "chat" ? options.headless === true : (options.preflightHeadless ?? true))),
      desktopWindow,
      windowBounds,
      closeSavedPackageOnShutdown: !packageView && !validation && !packageStorage && options.closeSavedPackageOnShutdown === true,
      browserRecovery: !packageView && !validation && !packageStorage && options.browserRecovery === true,
      environment,
      actionManifestUri: manifest.actionManifestUri,
      actionManifestSha256: manifest.actionManifestSha256,
      startupDeadline,
      resourceManifestHash,
      resourceCachePath,
      resourceCacheVersion: resourceVersion,
    }
    // An upload runs while its browser starts, so it is not sent twice: it ends on Loginom's own server in seconds.
    const repeatable = folder?.packageUpload === undefined
    while (true) {
      // The network may have changed while the resources were checked or the browser was starting.
      const browser = browserNetwork(connection.url)
      const start = { address: connection.url, repeatable, network: browser, stop: new AbortController() }
      starting.add(start)
      const stopped = () => start.stop.signal.aborted && !signal?.aborted
      const runtime = await supervise(
        { ...input, network: browser },
        signal ? AbortSignal.any([signal, start.stop.signal]) : start.stop.signal,
        onWindow,
        onPanel,
      )
        .catch((error: unknown) => {
          if (stopped() && (!(error instanceof RuntimeStartupError) || error.cleanupConfirmed)) return undefined
          return startupFailure(error, packageStorage)
        })
        .finally(() => starting.delete(start))
      if (!runtime) continue
      if (!packageStorage) void runtime.exited.then(cleanRuns)
      if (!repeatable || !looser(browser, connection.url)) return Object.assign(runtime, { network: browser })
      // It got ready just as the contour closed, and nobody has worked in it yet.
      await runtime.close().catch((error: unknown) => startupFailure(new RuntimeStartupError(error, false), packageStorage))
    }
  }
  function startupFailure(error: unknown, picker = false): never {
    // Recoverable readiness/browser failures must not hide uncertain child cleanup.
    if (error instanceof RuntimeStartupError && !error.cleanupConfirmed) {
      if (!picker) startupCleanup.failed = true
      throw new Error("LOGINOM_RUNTIME_CLEANUP_FAILED", { cause: error })
    }
    throw error
  }
  async function prepareGeneration(connection: ActiveConnection, signal?: AbortSignal): Promise<RuntimeHandle> {
    // The pending connection prevents new leases while the previous account is still active.
    if (!await closePackageViews()) throw Error("LOGINOM_PACKAGE_VIEW_CLOSE_BLOCKED")
    signal?.throwIfAborted()
    const knowledge = await superviseKnowledge(
      {
        node: join(resources, "bin", process.platform === "win32" ? "node.exe" : "node"),
        entry: join(resources, "runtime/src/knowledge-entry.mjs"),
        stateDir: join(root, "knowledge", String(connection.generation)),
        generation: connection.generation,
        helpRoot: join(resources, "help"),
        environment,
      },
      signal,
    ).catch(startupFailure)
    const catalog = knowledge.request("list")
    const ready = catalog.then(() => undefined)
    const generation = { connection, knowledge, catalog, ready, children: new Map<string, Promise<Runtime>>(),
      packageViews: new Map<string, PackageView>() }
    generations.set(connection.generation, generation)
    void ready.catch(() => undefined)
    return {
      ready,
      exited: knowledge.exited,
      async reset() {
        const results = await Promise.allSettled(
          [...generation.children.entries()].map(async ([chat, child]) => {
            await (await child).close()
            generation.children.delete(chat)
          }),
        )
        if (results.some((result) => result.status === "rejected"))
          throw new Error("LOGINOM_RUNTIME_CLEANUP_FAILED")
      },
      async close() {
        if (!await closePackageViews([generation])) throw Error("LOGINOM_PACKAGE_VIEW_CLOSE_BLOCKED")
        generations.delete(connection.generation)
        if ([...generation.children.values()].some((child) => conversations.get(child) && windowSnapshots.has(child)))
          windowsChanged()
        const results = await Promise.allSettled([
          knowledge.close(),
          ...[...generation.children.values()].map(async (child) => (await runtimeForShutdown(child))?.close()),
        ])
        if (results.some((result) => result.status === "rejected")) {
          shutdown.failed = true
          throw new Error("LOGINOM_RUNTIME_CLEANUP_FAILED")
        }
      },
    }
  }
  const service = await connectionService(
    connections,
    {
      permits: (address) => accepts(network, address),
      async check(connection, signal, settings) {
        signal?.throwIfAborted()
        browserNetwork(connection.url)
        const chat = randomUUID()
        // An overlapping check keeps its independent fresh cache; no queue or new deadline.
        const httpCache = !validationCache.inUse && !validationCache.failed && !startupCleanup.failed
        if (httpCache) validationCache.inUse = true
        try {
          const knowledge = await superviseKnowledge(
            {
              node: join(resources, "bin", process.platform === "win32" ? "node.exe" : "node"),
              entry: join(resources, "runtime/src/knowledge-entry.mjs"),
              // Knowledge has no mutable cwd state; retain its private close evidence after validation cleanup.
              stateDir: join(root, "knowledge", String(connection.generation)),
              generation: connection.generation,
              helpRoot: join(resources, "help"),
              environment,
            },
            signal,
          ).catch(startupFailure)
          const cancel = () => {
            void knowledge.close().catch(() => undefined)
          }
          signal?.addEventListener("abort", cancel, { once: true })
          try {
            signal?.throwIfAborted()
            await options.checkKnowledge?.()
            await knowledge.request("list")
            signal?.throwIfAborted()
          } finally {
            signal?.removeEventListener("abort", cancel)
            await knowledge.close()
          }
          signal?.throwIfAborted()
          const child = await launch(connection, chat, "validation", signal, undefined, httpCache, settings).catch((error: unknown) => {
            // A server that keeps silent until the deadline is as unavailable as one that refuses.
            if (error instanceof Error && error.message === "LOGINOM_RUNTIME_TIMEOUT")
              return { state: "failed" as const, failure: "LOGINOM_LOGIN_UNAVAILABLE" as const }
            if (error instanceof Error && Schema.is(Loginom.BrowserFailure)(error.message))
              return { state: "failed" as const, failure: error.message }
            throw error
          })
          if ("state" in child) return child
          await child.close().catch((error: unknown) => {
            if (httpCache) validationCache.failed = true
            throw error
          })
          signal?.throwIfAborted()
          const address = "address" in child.ready ? child.ready.address : undefined
          return { state: "verified" as const, ...(typeof address === "string" ? { address } : {}) }
        } finally {
          if (httpCache) validationCache.inUse = false
          await Promise.all([
            rm(join(root, "validation", "generations", String(connection.generation), "chats", chat), {
              recursive: true,
              force: true,
            }),
          ])
        }
      },
      prepare(connection, switchSignal) {
        const prepare = () => prepareGeneration(connection, switchSignal)
        return switchSignal && options.prepareConnectionSwitch
          ? options.prepareConnectionSwitch(prepare, switchSignal)
          : prepare()
      },
    },
    journal,
    options.onConnectionApplication,
  )
  const dashboardOperations = new Map<AbortController, Promise<unknown>>()
  function dashboardOperation(operation: DashboardStorageOperation, input: DashboardRead | DashboardPublish | DashboardDelete, signal?: AbortSignal) {
    const controller = new AbortController()
    const pending = performDashboard(operation, input, signal ? AbortSignal.any([signal, controller.signal]) : controller.signal)
    dashboardOperations.set(controller, pending)
    void pending.finally(() => dashboardOperations.delete(controller)).catch(() => undefined)
    return pending
  }
  async function performDashboard(operation: DashboardStorageOperation, input: DashboardRead | DashboardPublish | DashboardDelete, signal?: AbortSignal) {
    const request = input
    dashboardRequest(request, operation)
    if (!Number.isSafeInteger(request.generation) || request.generation < 1) throw new Error("LOGINOM_GENERATION_UNAVAILABLE")
    if (signal?.aborted) throw new Error("DASHBOARD_CANCELLED")
    const current = generations.get(request.generation)
    if (!current) throw new Error("LOGINOM_GENERATION_UNAVAILABLE")
    if (new URL(current.connection.url).origin !== request.origin) throw new Error("DASHBOARD_ORIGIN_MISMATCH")
    const chat = randomUUID()
    const lease = packageQuit ? undefined : service.acquire(chat)
    if (!lease) throw new Error("LOGINOM_CONNECTION_NOT_READY")
    try {
      if (lease.generation !== request.generation) throw new Error("LOGINOM_GENERATION_UNAVAILABLE")
      const child = await retain(current, chat, launch(current.connection, chat, "dashboard", signal)).catch((error: unknown) => {
        if (signal?.aborted && error instanceof RuntimeStartupError && error.cleanupConfirmed)
          throw new Error("DASHBOARD_CANCELLED")
        throw error
      })
      const cancel = () => { void child.request("interrupt").catch(() => undefined) }
      signal?.addEventListener("abort", cancel, { once: true })
      try {
        if (signal?.aborted) throw new Error("DASHBOARD_CANCELLED")
        return await child.request(operation, request)
      } catch (error) {
        if (operation === "dashboardPublish" && !(error instanceof Error && [
          "DASHBOARD_INPUT_INVALID", "DASHBOARD_VERSION_EXISTS", "DASHBOARD_ACCESS_DENIED", "DASHBOARD_STORAGE_UNAVAILABLE", "DASHBOARD_CANCELLED",
        ].includes(error.message))) throw new Error("DASHBOARD_WRITE_UNKNOWN")
        if (operation === "dashboardDelete" && !(error instanceof Error && error.message === "DASHBOARD_CANCELLED"))
          throw new Error("DASHBOARD_DELETE_UNKNOWN")
        throw error
      } finally {
        signal?.removeEventListener("abort", cancel)
        await child.close().catch(() => { shutdown.failed = true })
        current.children.delete(chat)
        lost.delete(chat)
      }
    } finally {
      lease.release()
    }
  }
  const packageState = join(root, "package-list")
  const folderTurn = options.folderTurn ?? folderTurnTime
  let packageTail: Promise<unknown> | undefined
  let packageScanCleanupFailed = false
  const packageOperations = new Set<AbortController>()
  // The scan of references reads every package and can take a minute. It gives its turn to any other folder reading and
  // starts again after it.
  let scanning: AbortController | undefined
  let folderReads = 0
  const giveWay = "LOGINOM_PACKAGE_SCAN_GAVE_WAY"
  type StorageTurn = {
    kind: "folders" | "scan" | "package"
    /** When the turn has to come at the latest. */
    until?: number
  }

  // One browser at a time serves the folders and packages of Loginom outside the conversations' own windows. Requests of
  // different conversations and of the application itself wait for their turn and never end one another.
  function enqueuePackageStorage<Result>(
    turn: StorageTurn,
    work: (signal: AbortSignal) => Promise<Result>,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted()
    retireFolderReader()
    const controller = new AbortController()
    if (turn.kind === "folders") {
      folderReads++
      scanning?.abort(Error(giveWay))
    }
    const operation = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    const previous = packageTail
    const queued = previous && turn.until !== undefined ? Promise.withResolvers<never>() : undefined
    const admission = queued && turn.until !== undefined ? AbortSignal.timeout(Math.max(1, turn.until - Date.now())) : undefined
    const expire = () => controller.abort(Error("LOGINOM_PACKAGE_FOLDER_BUSY"))
    const cancel = () => queued?.reject(operation.reason)
    if (queued) operation.addEventListener("abort", cancel, { once: true })
    admission?.addEventListener("abort", expire, { once: true })
    const pending = (async () => {
      await previous?.catch(() => undefined)
      admission?.removeEventListener("abort", expire)
      if (queued) operation.removeEventListener("abort", cancel)
      operation.throwIfAborted()
      if (packageScanCleanupFailed) throw Error("LOGINOM_RUNTIME_CLEANUP_FAILED")
      if (turn.kind === "scan") {
        if (folderReads) throw Error(giveWay)
        scanning = controller
      }
      const ready = await work(operation)
      operation.throwIfAborted()
      return ready
    })()
    packageTail = pending
    packageOperations.add(controller)
    const settled = pending.finally(() => {
      packageOperations.delete(controller)
      if (turn.kind === "folders") folderReads--
      if (scanning === controller) scanning = undefined
      if (packageTail === pending) packageTail = undefined
    })
    // A cancelled waiter releases its caller while later requests still wait for the current runtime.
    return queued ? Promise.race([settled, queued.promise]) : settled
  }
  async function retainPackageDiagnostics() {
    const recent = 10
    const files = await readdir(packageState)
    for (const pattern of [/^login-failure-[0-9a-f-]+\.json$/, /^runtime-close-\d+-[0-9a-f-]+\.json$/]) {
      const snapshots = await Promise.all(files.filter(name => pattern.test(name)).map(async name => {
        const path = join(packageState, name)
        return { path, time: (await stat(path)).mtimeMs }
      }))
      snapshots.sort((a, b) => b.time - a.time)
      await Promise.all(snapshots.slice(recent).map(({ path }) => rm(path, { force: true })))
    }
    for (const name of ["startup-failures.jsonl", "startup-phases.jsonl"]) {
      if (!files.includes(name)) continue
      const log = join(packageState, name)
      const lines = (await readFile(log, "utf8")).trimEnd().split("\n")
      if (lines.length <= recent) continue
      const temporary = log + ".tmp"
      await writeFile(temporary, lines.slice(-recent).join("\n") + "\n", { mode: 0o600 })
      await rename(temporary, log)
    }
  }
  async function withPackageRuntime<Result>(
    generation: number,
    purpose: PackagePurpose,
    signal: AbortSignal,
    work: (runtime: Awaited<ReturnType<typeof launch>>) => Promise<Result>,
    deadline?: number,
  ) {
    signal.throwIfAborted()
    const chat = randomUUID()
    const lease = packageQuit ? undefined : service.acquire(chat)
    if (!lease) {
      const status = await service.api.status()
      if (status.generation !== generation) throw Error("LOGINOM_GENERATION_UNAVAILABLE")
      throw Error(packageConnectionError(status) ?? "LOGINOM_CONNECTION_NOT_READY")
    }
    try {
      const current = generations.get(generation)
      if (!current || lease.generation !== generation) throw Error("LOGINOM_GENERATION_UNAVAILABLE")
      const runtime = await launch(current.connection, chat, purpose, signal, deadline)
      try {
        signal.throwIfAborted()
        return await work(runtime)
      } finally {
        await runtime.close()
      }
    } catch (error) {
      if (purpose === "packageScan" && error instanceof Error &&
        ["LOGINOM_RUNTIME_CLEANUP_FAILED", "LOGINOM_LOGOUT_UNCONFIRMED"].includes(error.message)) {
        packageScanCleanupFailed = true
        throw Error("LOGINOM_RUNTIME_CLEANUP_FAILED", { cause: error })
      }
      throw error
    } finally {
      lease.release()
      await retainPackageDiagnostics().catch(() => undefined)
    }
  }
  type FolderReader = {
    generation: number
    runtime: Promise<Runtime>
    closed: Promise<void>
    active: number
    rest?: ReturnType<typeof globalThis.setTimeout>
    retired?: true
    stopped?: true
    stop(): void
  }
  let folderReader: FolderReader | undefined
  // The folders already being read are finished first.
  function retireFolderReader() {
    const reader = folderReader
    if (!reader) return
    folderReader = undefined
    reader.retired = true
    if (!reader.active) reader.stop()
  }
  function closeFolderReader() {
    const reader = folderReader
    folderReader = undefined
    reader?.stop()
    return reader?.closed ?? Promise.resolve()
  }
  // Signing in takes seconds and a folder a fraction of one, so one signed-in browser serves the folders a person opens
  // one after another. It keeps the package worker slot, so every other package operation closes it and waits for it.
  function openFolderReader(generation: number) {
    const asked = Date.now()
    const runtime = Promise.withResolvers<Runtime>()
    void runtime.promise.catch(() => undefined)
    const controller = new AbortController()
    const closed = enqueuePackageStorage({ kind: "folders", until: asked + folderTurn }, (signal) => {
      const life = globalThis.setTimeout(() => {
        if (folderReader === reader) folderReader = undefined
        reader.retired = true
        if (!reader.active) reader.stop()
      }, (options.folderReader ?? folderReaderTimes).life)
      life.unref()
      return withPackageRuntime(generation, "packageBrowse", signal, async (opened) => {
        const stopped = Promise.withResolvers<void>()
        signal.addEventListener("abort", () => stopped.resolve(), { once: true })
        runtime.resolve(opened)
        await Promise.race([stopped.promise, opened.exited])
      }, asked + folderReadTime).finally(() => globalThis.clearTimeout(life))
    }, controller.signal).then(() => undefined, (error: unknown) => runtime.reject(error)).finally(() => {
      globalThis.clearTimeout(reader.rest)
      if (folderReader === reader) folderReader = undefined
    })
    const reader: FolderReader = { generation, runtime: runtime.promise, closed, active: 0,
      stop: () => {
        reader.stopped = true
        controller.abort(Error("LOGINOM_PACKAGE_FOLDER_CANCELLED"))
      } }
    folderReader = reader
    return reader
  }
  async function browseFolder({ folder, generation }: ReadFolder, signal?: AbortSignal) {
    const reader = folderReader?.generation === generation ? folderReader : openFolderReader(generation)
    // The picker calls the account's own folder /user; the signed-in browser needs its real name.
    const native = folder.replace(/^\/user(?=\/|$)/, () => `/${generations.get(generation)?.connection.username}`)
    const cancelled = Promise.withResolvers<never>()
    const cancel = () => cancelled.reject(signal?.reason)
    signal?.addEventListener("abort", cancel, { once: true })
    globalThis.clearTimeout(reader.rest)
    reader.active++
    try {
      const listing = await Promise.race([
        reader.runtime.then((runtime) => runtime.request("packageList", native, 50_000))
          .then((value) => decodePackageStorageListing(value, native))
          .catch((error: unknown) => {
            // Other work took the session: the folder itself is fine.
            if (reader.stopped) throw Error("LOGINOM_PACKAGE_FOLDER_CANCELLED", { cause: error })
            // Only a refused folder leaves the session usable for the next one.
            if (!(error instanceof Error && error.message === "LOGINOM_PACKAGE_FOLDER_ACCESS_DENIED")) reader.stop()
            throw error
          }),
        cancelled.promise,
      ])
      return { ...listing, folder, entries: listing.entries.map((entry) => ({ ...entry, path: `${folder}/${entry.name}` })) }
    } finally {
      signal?.removeEventListener("abort", cancel)
      reader.active--
      if (!reader.active && reader.retired) reader.stop()
      if (!reader.active && folderReader === reader) {
        reader.rest = globalThis.setTimeout(reader.stop, (options.folderReader ?? folderReaderTimes).rest)
        reader.rest.unref()
      }
    }
  }
  function packageStorage(
    input: ReadFolder | UploadInput | StoredPackage,
    signal?: AbortSignal,
    options?: { packageDownload?: true; packageInspect?: true },
  ) {
    const purpose: PackagePurpose = "folder" in input
      ? { packageFolder: input.folder, packageQuery: input.query }
      : "path" in input
        ? { packageFolder: input.path.slice(0, input.path.lastIndexOf("/")), packagePath: input.path, ...options }
        : { packageFolder: "/user", packageUpload: input }
    const asked = Date.now()
    // Inspection shares the IPC budget with queued admission, browser cleanup, and reply delivery.
    const deadline = options?.packageInspect ? asked + packageInspectTimeout - shortLoginShutdownTimeout - 5_000
      : "folder" in input ? asked + folderReadTime : undefined
    const until = options?.packageInspect ? deadline : "folder" in input ? asked + folderTurn : undefined
    return enqueuePackageStorage({ kind: "folder" in input ? "folders" : "package", until }, (operation) => {
      if (deadline !== undefined && Date.now() >= deadline) throw Error("LOGINOM_PACKAGE_INSPECT_TIMEOUT")
      return withPackageRuntime(input.generation, purpose, operation, async ({ ready }) => ready, deadline)
    }, signal)
  }
  async function storedPackageBytes(input: StoredPackage, signal?: AbortSignal, packageDownload?: true) {
    if (!Schema.is(StoredPackage)(input)) throw Error("LOGINOM_PACKAGE_FOLDER_INVALID")
    const ready = await packageStorage(input, signal, { packageDownload })
    const encoded = "packageBytes" in ready ? ready.packageBytes : undefined
    if (typeof encoded !== "string" || encoded.length > Math.ceil(maxPackageBytes / 3) * 4) return null
    const bytes = Buffer.from(encoded, "base64")
    if (!bytes.length || bytes.length > maxPackageBytes || bytes.toString("base64") !== encoded) return null
    return bytes
  }
  // The record and the saved files of a conversation's copy under the active connection. No runtime needs to be up.
  async function conversationCopy({ sessionID, copyPath }: typeof CopyCompareRequest.Type) {
    const { generation } = await service.api.status()
    const current = generations.get(generation)
    if (!current) return
    const chat = chatKey(sessionID)
    return {
      generation, current, chat,
      file: packageCopyJournal(runtimeStateDir, current.connection, chat),
      files() {
        const home = `/${current.connection.username}/`
        const canonical = (path: string) => path.startsWith("/user/") ? home + path.slice(6) : path
        const viewPath = canonical(copyPath)
        const signal = AbortSignal.timeout(packageCopyReviewTimeout)
        const read = async (path: string) => {
          const view = current.packageViews.get(viewPath)
          if (view?.ready && !view.closing) {
            const result = await view.ready.request("readPackageViewReview", canonical(path), 8000)
            if (typeof result === "string" && result.length <= Math.ceil((2 * 1024 * 1024) / 3) * 4) {
              const bytes = Buffer.from(result, "base64")
              if (bytes.length && bytes.toString("base64") === result) return bytes
            }
            if (current.packageViews.get(viewPath) === view) return null
          }
          const alias = path.startsWith(home) ? "/user/" + path.slice(home.length) : path
          return storedPackageBytes({ path: alias, generation }, signal)
        }
        return { home, canonical, read }
      },
    }
  }
  const recoveries = new Map<string, NonNullable<ReturnType<typeof service.acquire>>>()
  const browserDispatches = new Set<string>()
  const timedOutStepChecks = new WeakSet<Runtime>()
  function reserveBrowserDispatch(chat: string) {
    if (browserDispatches.has(chat)) return
    browserDispatches.add(chat)
    return () => {
      browserDispatches.delete(chat)
    }
  }
  const packageChild = (generation: number, chat: string) => {
    const owner = generations.get(generation)
    const child = owner?.children.get(chat)
    return owner && child ? { owner, child } : undefined
  }
  const chatKey = (sessionID: string) => createHash("sha256").update(sessionID).digest("hex")
  const decodeClosable = Schema.decodeUnknownOption(Schema.Struct({
    open: Schema.NullOr(Schema.Boolean),
    path: Schema.NullOr(Schema.String),
    modified: Schema.NullOr(Schema.Boolean),
    targetId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }))
  // An answer from memory while a step runs, or with an unsettled step, does not tell what the window holds now.
  const decodeWindowNow = Schema.decodeUnknownOption(Schema.Struct({
    open: Schema.NullOr(Schema.Boolean),
    path: Schema.NullOr(Schema.String),
    modified: Schema.NullOr(Schema.Boolean),
    staleForSeconds: Schema.optionalKey(Schema.Null),
    unfinished: Schema.optionalKey(Schema.Literal(false)),
  }))
  const emptyPackageState = { open: false, path: null, modified: null, modifiedDetectedAt: null, lastSave: null, staleForSeconds: null, targetId: null }
  const unfinishedPackageState = { ...emptyPackageState, open: null, unfinished: true }
  type PackageQuit = {
    attempt: string
    children: Set<Runtime>
    expiry: ReturnType<typeof globalThis.setTimeout>
    cancelled: boolean
    releasing?: Promise<boolean>
  }
  let packageQuit: PackageQuit | undefined
  let closingPackages = false
  function releasePackageQuit(attempt: string): Promise<boolean> {
    const lock = packageQuit
    if (!lock) return Promise.resolve(true)
    if (lock.attempt !== attempt || closingPackages) return Promise.resolve(false)
    if (lock.releasing) return lock.releasing
    lock.cancelled = true
    globalThis.clearTimeout(lock.expiry)
    lock.releasing = Promise.all([...lock.children].map(async (child) => {
      if (exitedRuntimes.has(child) || await child.request("releasePackageQuit", attempt, 4000).catch(() => false) === true
        || exitedRuntimes.has(child))
        lock.children.delete(child)
    }))
      .then(() => {
        if (!lock.children.size) {
          if (packageQuit === lock) packageQuit = undefined
          return true
        }
        if (!closingPackages) {
          lock.expiry = globalThis.setTimeout(() => { void releasePackageQuit(attempt) }, 1000)
          lock.expiry.unref()
        }
        return false
      })
      .finally(() => { lock.releasing = undefined })
    return lock.releasing
  }
  async function conversationPackageState(sessionID: string, inventory = false) {
    const chat = chatKey(sessionID)
    const { generation } = await service.api.status()
    const target = packageChild(generation, chat)
    // A step that nobody settled: its window can still be closed without saving.
    if (!inventory && stale.has(chat) && !lost.has(chat) && target && readyRuntimes.has(target.child)) return unfinishedPackageState
    if (lost.has(chat) || stale.has(chat)) return null
    if (!target) return [...generations.values()].some((entry) => entry.children.has(chat)) ? null : emptyPackageState
    const ready = readyRuntimes.get(target.child)
    if (!ready) return null
    const result = await ready.request("packageState", inventory ? { inventory: true } : undefined, 5000).catch(() => null)
    if ((await service.api.status()).generation !== generation || target.owner.children.get(chat) !== target.child
        || lost.has(chat) || stale.has(chat)) return null
    return result
  }
  function beginClose() {
    closingPackages = true
    if (packageQuit) globalThis.clearTimeout(packageQuit.expiry)
    windows.closing = true
    globalThis.clearTimeout(retireAgain)
    service.beginClose()
    resourceController.abort()
    runCleanup.abort()
    for (const controller of dashboardOperations.keys()) controller.abort(new Error("DASHBOARD_CANCELLED"))
    for (const controller of packageOperations) controller.abort(Error("LOGINOM_PACKAGE_FOLDER_CANCELLED"))
  }
  async function windowRequest(target: WindowChat, operation: "placeWindow" | "showWindow", bounds?: WindowBounds) {
    if (options.headless) return "no-window"
    const { generation } = await service.api.status()
    const identity = target.identity
    if (identity && identity.generation !== generation) return "no-window"
    const current = generations.get(generation)
    const chat = createHash("sha256").update(target.sessionID).digest("hex")
    const child = current?.children.get(chat)
    if (!child || lost.has(chat)) return "no-window"
    const runtime = await Promise.race([child.catch(() => undefined), setTimeout(250, "starting" as const, { ref: false })])
    if (identity && (await service.api.status()).generation !== generation) return "no-window"
    if (current?.children.get(chat) !== child || lost.has(chat) || !runtime) return "no-window"
    if (runtime === "starting") return identity ? "no-window" : runtime
    if (identity && !hasWindowOpening(runtime, identity.openedAt)) return "no-window"
    return runtime.request(operation, bounds, 2700).catch(() => operation === "placeWindow" ? "layout-unavailable" : "manual")
  }

  // The panel is only shown: a window that is absent, starting or closing refuses it in silence, the next beat tries
  // again. The answer says whether the window still carries out something.
  async function windowPanel(sessionID: string, panel: WindowPanel) {
    if (options.headless || !options.desktopWindow || windows.closing) return false
    const chat = chatKey(sessionID)
    const { generation } = await service.api.status()
    const child = generations.get(generation)?.children.get(chat)
    if (!child || stale.has(chat) || lost.has(chat)) return false
    return (await readyRuntimes.get(child)?.request("panel", panel, 2700).catch(() => undefined)) === true
  }

  function hasWindowOpening(runtime: Runtime, openedAt: number) {
    return "windowOpenedAt" in runtime.ready && runtime.ready.windowOpenedAt === openedAt
  }

  async function checkStepState(chat: string, operationId: string, originalGeneration?: number, owner?: string): Promise<typeof StepCheckResult.Type | "owner_lost"> {
    const release = reserveBrowserDispatch(chat)
    if (!release) return { state: "busy", retryAvailable: false }
    try {
      const unavailable = { state: "unavailable", retryAvailable: false } as const
      const unavailableOwner = owner === undefined ? unavailable : "owner_lost"
      const status = await service.api.status()
      if (originalGeneration !== undefined && status.generation !== originalGeneration) return unavailableOwner
      const children = generations.get(status.generation)?.children
      const child = children?.get(chat)
      if (!child || lost.has(chat) || (originalGeneration === undefined && stale.has(chat))) return unavailableOwner
      const result = await child.then((runtime) =>
        runtime.request("checkStepState", { operationId, owner }, 25000).catch((error: unknown) => {
          if (error instanceof Error) {
            if (error.message === "LOGINOM_RUNTIME_DISCONNECTED") return unavailableOwner
            if (error.message === "LOGINOM_RUNTIME_TIMEOUT") timedOutStepChecks.add(runtime)
          }
          return unavailable
        }),
      ).catch(() => unavailable)
      const after = await service.api.status()
      if (children?.get(chat) !== child || status.generation !== after.generation) return unavailableOwner
      if (owner !== undefined && result === "owner_lost") return result
      return Schema.is(StepCheckResult)(result) ? result : unavailable
    } finally {
      release()
    }
  }

  function uploadDirectory(generation: number) {
    const current = generations.get(generation)
    if (!current) throw new Error("LOGINOM_GENERATION_UNAVAILABLE")
    return `/${current.connection.username}`
  }

  function closePackageView(views: Map<string, PackageView>, path: string): Promise<PackageViewClose> {
    const view = views.get(path)
    if (!view) return Promise.resolve("closed")
    return view.closing ??= (async () => {
      const runtime = await view.runtime
      const result = await runtime.request("closePackageView", undefined, 40_000)
      if (result !== "closed" && result !== "busy") return "unavailable"
      try {
        await runtime.close()
      } catch {
        shutdown.failed = true
        return "unavailable"
      } finally {
        views.delete(path)
      }
      return result
    })().catch(() => "unavailable" as const).finally(() => { view.closing = undefined })
  }

  async function closePackageViews(owners: Iterable<{ packageViews: Map<string, PackageView> }> = generations.values()) {
    const views = [...owners].flatMap(({ packageViews }) => [...packageViews].map(([path, view]) =>
      view.ready ? closePackageView(packageViews, path) : Promise.resolve("unavailable")))
    const results = await Promise.all(views)
    return results.every((result) => result !== "unavailable")
  }

  // A browser's command line cannot change, so a window opened before the contour closed has to go: at once if its
  // package is safe, after the person's answer if it is not. Until then Chromium keeps it off every other server.
  // `unsaved` keeps the windows that wait for that answer: the application asks about them.
  const unsaved = new WeakSet<Runtime>()
  function outdated(runtime: Runtime, address: string) {
    return network.mode === "closed" && (!runtime.network || !accepts(network, address))
  }
  // The list each window has confirmed. A window that did not answer is asked again.
  const confined = new WeakMap<Runtime, string>()
  async function restrict(runtime: Runtime, address: string) {
    if (!confined.has(runtime) && !looser(runtime.network, address)) return true
    // The package in the window is saved to its own Loginom, so that address stays open until the window closes.
    const allowed = [...new Set([...network.allowed, new URL(address).origin])]
    const list = JSON.stringify(allowed)
    if (confined.get(runtime) === list) return true
    const confirmed = await runtime.request("restrictNetwork", { allowed }, 5000).then(() => true, () => false)
    if (confirmed) confined.set(runtime, list)
    return confirmed
  }
  function openWindows() {
    return [...generations].flatMap(([id, generation]) => {
      const address = generation.connection.url
      const chats = [...generation.children].flatMap(([chat, child]) => {
        const runtime = readyRuntimes.get(child)
        return runtime ? [{ runtime, address, close: () => closeSafeWindow(id, chat, child, runtime) }] : []
      })
      // A view only shows a package, so nothing in it can be lost.
      const views = [...generation.packageViews].flatMap(([path, view]) => view.ready ? [{
        runtime: view.ready,
        address,
        close: () => closePackageView(generation.packageViews, path).then((result) => result !== "unavailable"),
      }] : [])
      return [...chats, ...views]
    })
  }
  async function closeSafeWindow(generation: number, chat: string, child: Promise<Runtime>, runtime: Runtime) {
    const owner = generations.get(generation)
    // A turn finishes first; its next call to a refused Loginom ends with the reason.
    if (!owner || service.working(chat) || packageQuit || stale.has(chat) || lost.has(chat)) return false
    const state = await runtime.request("packageState", undefined, 5000).catch(() => undefined)
    const observed = Option.getOrUndefined(decodeClosable(state))
    const dirty = observed?.open === true && observed.modified === true
    if (dirty !== unsaved.has(runtime)) {
      if (dirty) unsaved.add(runtime)
      else unsaved.delete(runtime)
      await activeWindowsChanged(generation)
    }
    if (!observed || observed.open === null || (observed.open && observed.modified !== false) || service.working(chat)) return false
    const result = await runtime.request("packageAction", {
      path: observed.path, decision: "clean", close: true, ...(observed.targetId && { targetId: observed.targetId }),
    }, 85_000).catch(() => undefined)
    if (!result || typeof result !== "object" || !("status" in result) || result.status !== "closed") return false
    await runtime.close()
    if (owner.children.get(chat) === child) owner.children.delete(chat)
    if (!owner.children.has(chat)) lost.delete(chat)
    await activeWindowsChanged(generation)
    return true
  }
  let retiring: Promise<void> | undefined
  let retireAgain: ReturnType<typeof globalThis.setTimeout> | undefined
  function retireWindows() {
    globalThis.clearTimeout(retireAgain)
    retireAgain = undefined
    return (retiring ??= (async () => {
      const current = network
      const left = await Promise.all(openWindows().map(async ({ runtime, address, close }) => {
        const restricted = await restrict(runtime, address)
        if (!outdated(runtime, address)) return restricted
        return close()
      }))
      if (windows.closing || (left.every(Boolean) && network === current)) return
      // A person saves in the window itself, or a turn ends: neither reports here.
      retireAgain = globalThis.setTimeout(() => void retireWindows(), options.retireInterval ?? 2000)
      retireAgain.unref()
    })().finally(() => { retiring = undefined }))
  }
  async function setNetwork(next: HostNetwork) {
    if (JSON.stringify(next) === JSON.stringify(network)) return
    network = next
    if (next.mode === "online") return
    for (const start of starting)
      if (!accepts(next, start.address) || (start.repeatable && looser(start.network, start.address))) start.stop.abort(networkClosed(start.address))
    if ([...generations.values()].some(({ connection }) => !accepts(next, connection.url))) {
      for (const controller of dashboardOperations.keys()) controller.abort(new Error("DASHBOARD_CANCELLED"))
      for (const controller of packageOperations) controller.abort(Error("LOGINOM_PACKAGE_FOLDER_CANCELLED"))
    }
    await Promise.all([closeFolderReader(), ...openWindows().map(({ runtime, address }) => restrict(runtime, address))])
    void retireWindows()
  }

  let preparingShutdown: Promise<boolean> | undefined
  function preparePackageViewShutdown() {
    if (preparingShutdown) return preparingShutdown
    closingPackages = true
    // With no package windows, the Host can cancel pending Runtime startup in the close handler.
    if ([...generations.values()].every(({ packageViews }) => packageViews.size === 0)) return true
    return preparingShutdown = Promise.race([closePackageViews(), setTimeout(8000, false, { ref: false })]).then((closed) => {
      if (!closed && !windows.closing) closingPackages = false
      return closed
    }).finally(() => { preparingShutdown = undefined })
  }

  // The write keeps the requested path, and /user is the picker's name for the account folder.
  // The Runtime resolves it before the copy, so its journal holds /<account>.
  function copyRequest(entry: WriteRecord, username: string) {
    const account = (path: string) => path.startsWith("/user/") ? `/${username}/${path.slice(6)}` : path
    return { original: entry.baseline.packagePath && account(entry.baseline.packagePath), paths: entry.paths.map(account) }
  }

  async function readPreparedCopy(entry: WriteRecord, generation = entry.generation) {
    const current = generations.get(generation)
    if (!current || packageCopyScope(current.connection) !== entry.copyScope ||
      writeServer(current.connection.url) !== entry.server) return
    const state = await readPackageCopyJournal(packageCopyJournal(runtimeStateDir, current.connection, entry.chat))
      .catch(() => undefined)
    const pending = Schema.is(PendingCopyJournal)(state) ? state.pending : undefined
    const copy = pending?.next.copy ?? (Schema.is(PreparedCopyJournal)(state) ? state.copy : undefined)
    const request = copyRequest(entry, current.connection.username)
    if (!copy || copy.beginWriteID !== entry.id || copy.original !== request.original ||
        !request.paths.includes(copy.original) || copy.path === copy.original ||
        !copyFolder(copy, current.connection.username)) return
    const missingPaths: string[] = []
    if (pending) {
      const [source, target, stage] = pending.paths
      const directory = posix.dirname(copy.path)
      if (source !== copy.original || target !== copy.path || pending.input.originalPath !== source ||
          pending.input.operationId !== entry.receipt.operationID || pending.before[source] !== copy.baseline ||
          pending.before[target] !== null || pending.after[target] !== copy.baseline ||
          pending.before[stage] !== null || pending.after[stage] !== null ||
          posix.dirname(stage) !== directory || !/^\.agent-copy-[a-f0-9-]{36}\.part$/.test(posix.basename(stage))) return
      missingPaths.push(stage, posix.join(directory, `.${pending.id}.rollback.part`))
    }
    return { ...copy, missingPaths, pendingID: pending?.id }
  }

  async function readCopyForAcceptance(entry: WriteRecord) {
    const { generation } = await service.api.status()
    return await readPreparedCopy(entry, generation) ??
      await readReusableCopy(entry).then((copy) => copy && { ...copy, missingPaths: [], pendingID: undefined })
  }

  async function readReusableCopy(entry: WriteRecord) {
    const current = generations.get((await service.api.status()).generation)
    if (!current || packageCopyScope(current.connection) !== entry.copyScope ||
        writeServer(current.connection.url) !== entry.server) return
    const state = await readPackageCopyJournal(packageCopyJournal(runtimeStateDir, current.connection, entry.chat))
      .catch(() => undefined)
    if (!Schema.is(PreparedCopyJournal)(state)) return
    const copy = state.copy
    const request = copyRequest(entry, current.connection.username)
    if (copy.beginWriteID !== entry.id && copy.original === request.original &&
        request.paths.includes(copy.original) && request.paths.includes(copy.path) && copy.path !== copy.original &&
        copyFolder(copy, current.connection.username)) return copy
  }

  async function readSavedWriteTarget(entry: WriteRecord, signal: AbortSignal, options?: {
    copy?: { path: string; missingPaths: string[] }
    snapshotPaths?: readonly string[]
  }) {
    const { copy, snapshotPaths } = options ?? {}
    const path = copy?.path ?? entry.baseline.packagePath
    if (!path && !snapshotPaths?.length) return
    signal.throwIfAborted()
    const lease = packageQuit ? undefined : service.acquire(randomUUID())
    if (!lease) return
    const chat = createHash("sha256").update(randomUUID()).digest("hex")
    try {
      const current = generations.get(lease.generation)
      if (!current || writeServer(current.connection.url) !== entry.server) return
      if (lease.generation !== entry.generation) {
        if (!snapshotPaths) return
        const original = await connections.identity(entry.generation)
        if (!original || packageCopyScope(original) !== packageCopyScope(current.connection)) return
      }
      const child = await retain(current, chat, launch(current.connection, chat, "dashboard", signal))
      const cancel = () => { void child.close().catch(() => undefined) }
      signal.addEventListener("abort", cancel, { once: true })
      try {
        signal.throwIfAborted()
        if (snapshotPaths) {
          const targets: (typeof AcceptedTarget.Type)[] = []
          for (const path of snapshotPaths) {
            const file = await child.request("write-outcome.readback", {
              packagePath: path, snapshot: true,
              ...(copy?.path === path && { copy: { missingPaths: copy.missingPaths } }),
            }, 25_000)
            signal.throwIfAborted()
            if (!Schema.is(FileObservation)(file)) return
            targets.push({ path, file })
          }
          if ((await service.api.status()).generation === lease.generation) return targets
        } else {
          const digest = await child.request("write-outcome.readback", {
            packagePath: path, ...(copy && { copy: { missingPaths: copy.missingPaths } }),
          }, copy ? 25_000 : 7_000)
          if (Schema.is(SavedCopyDigest)(digest) && (await service.api.status()).generation === lease.generation) return digest
        }
      } finally {
        signal.removeEventListener("abort", cancel)
        try { await child.close() }
        catch (error) { shutdown.failed = true; throw error }
        finally {
          current.children.delete(chat)
          lost.delete(chat)
        }
      }
    } catch {
      signal.throwIfAborted()
    } finally {
      lease.release()
    }
  }

  return {
    ...service,
    acquire(...args: Parameters<typeof service.acquire>) {
      if (!packageQuit) return service.acquire(...args)
    },
    async preparePackageQuit(attempt: string, uncheckedSessions: readonly string[] = []) {
      if (packageQuit || closingPackages) return false
      const expiry = globalThis.setTimeout(() => { void releasePackageQuit(attempt) }, 120_000)
      expiry.unref()
      const lock: PackageQuit = { attempt, children: new Set(), expiry, cancelled: false }
      packageQuit = lock
      if (folderReader) await Promise.race([closeFolderReader(), setTimeout(6000, undefined, { ref: false })])
      const unchecked = new Set(uncheckedSessions.map(chatKey))
      // Service shutdown interrupts these approved turns and preserves their write outcomes.
      const leases = service.updateWorkState(unchecked)
      const unavailable = () => [...lost, ...stale].some((chat) => !unchecked.has(chat))
      const tracked = [...generations.values()].flatMap((entry) =>
        [...entry.children].flatMap(([chat, child]) => unchecked.has(chat) ? [] : [child]),
      )
      if (!leases.activeWork && !leases.unsettledWork && !unavailable() && !packageOperations.size && !dashboardOperations.size) {
        const ready = tracked.map((child) => readyRuntimes.get(child))
        if (ready.every((child) => child !== undefined)) {
          for (const child of ready) {
            lock.children.add(child)
          }
          const [results, viewersClosed] = await Promise.all([
            Promise.all(ready.map((child) => child.request("preparePackageQuit", attempt, 6000).catch(() => false))),
            Promise.race([closePackageViews(), setTimeout(6000, false, { ref: false })]),
          ])
          if (viewersClosed && packageQuit === lock && !lock.cancelled && !unavailable() && results.every((result) => result === true))
            return true
        }
      }
      await releasePackageQuit(attempt)
      return false
    },
    releasePackageQuit,
    preparePackageViewShutdown,
    beginClose,
    async updateWorkState() {
      if (lost.size || stale.size || startupCleanup.failed || shutdown.failed)
        throw Error("LOGINOM_RUNTIME_UNAVAILABLE")
      const states = await Promise.all(
        [...generations.values()].flatMap((generation) =>
          [...generation.children.values()].map(async (child) => {
            const result = await (await child).request("work", undefined, 5000)
            if (
              !result ||
              typeof result !== "object" ||
              !("activeWork" in result) ||
              typeof result.activeWork !== "boolean" ||
              !("unsettledWork" in result) ||
              typeof result.unsettledWork !== "boolean" ||
              !("dispatching" in result) ||
              typeof result.dispatching !== "boolean"
            )
              throw Error("LOGINOM_REPLY_INVALID")
            return result
          }),
        ),
      )
      const leases = service.updateWorkState()
      return {
        activeWork: leases.activeWork || states.some((state) => state.activeWork),
        unsettledWork: leases.unsettledWork || states.some((state) => state.unsettledWork),
        dispatching: states.some((state) => state.dispatching),
      }
    },
    browserRecovery: options.browserRecovery === true,
    references,
    async readPackageReferences(input: ReadReferences, signal?: AbortSignal) {
      signal?.throwIfAborted()
      if (!Schema.is(ReadReferences)(input)) throw Error("LOGINOM_PACKAGE_FOLDER_INVALID")
      const current = generations.get(input.generation)
      if (!current) return referencesNotChecked("unavailable")
      const target = await readReferenceTarget(runtimeStateDir, input, current.connection, signal)
      if (!target) return referencesNotChecked("no_copy")
      const asked = Date.now()
      const scan = () => enqueuePackageStorage({ kind: "scan", until: asked + folderTurn }, (reading) => scanPackageReferences(
        { ...target, homeFolder: `/${current.connection.username}` },
        (work, stop, deadline) => withPackageRuntime(input.generation, "packageScan", stop, async (runtime) => {
          const request = async (operation: "packageList" | "packageRead", path: string) => {
            stop.throwIfAborted()
            const stopped = Promise.withResolvers<never>()
            const abort = () => stopped.reject(stop.reason)
            stop.addEventListener("abort", abort, { once: true })
            try {
              return await Promise.race([runtime.request(operation, path, Math.max(1, deadline - Date.now())), stopped.promise])
            } finally {
              stop.removeEventListener("abort", abort)
            }
          }
          await work({
            list: async (folder) => decodePackageStorageListing(await request("packageList", folder), folder),
            read: async (path) => {
              const content = await request("packageRead", path)
              if (typeof content !== "string" || content.length > Math.ceil(16 * 1024 * 1024 / 3) * 4)
                throw Error("LOGINOM_REPLY_INVALID")
              const bytes = Buffer.from(content, "base64")
              if (bytes.toString("base64") !== content) throw Error("LOGINOM_REPLY_INVALID")
              return new Uint8Array(bytes)
            },
          })
        }, deadline + shortLoginShutdownTimeout),
        reading,
        Math.min(60_000, asked + folderReadTime - Date.now()),
      ), signal)
      while (true) {
        const result = await scan().catch((error: unknown) => {
          if (!(error instanceof Error && error.message === giveWay)) throw error
          signal?.throwIfAborted()
          if (Date.now() - asked >= folderTurn) throw Error("LOGINOM_PACKAGE_FOLDER_BUSY", { cause: error })
        })
        if (result) return result
      }
    },
    async readPackageFolders(input: ReadFolder, signal?: AbortSignal) {
      signal?.throwIfAborted()
      if (!Schema.is(ReadFolder)(input)) throw Error("LOGINOM_PACKAGE_FOLDER_INVALID")
      if (input.query === undefined)
        return decodeFolderListings({ listings: [await browseFolder(input, signal)], skippedFolders: [], truncated: false }, input)
      const ready = await packageStorage(input, signal)
      return decodeFolderListings({
        listings: "listings" in ready ? ready.listings : undefined,
        skippedFolders: "skippedFolders" in ready ? ready.skippedFolders : undefined,
        truncated: "truncated" in ready ? ready.truncated : undefined,
      }, input)
    },
    async uploadPackage(input: UploadInput, signal?: AbortSignal) {
      if (!Schema.is(UploadInput)(input) || !validUpload(input)) throw Error("LOGINOM_PACKAGE_FOLDER_INVALID")
      const username = generations.get(input.generation)?.connection.username
      const ready = await packageStorage(input, signal)
      const uploaded = "uploaded" in ready ? ready.uploaded : undefined
      if (!username || !Schema.is(Package)(uploaded) || uploaded.path !== `/${username}/${input.name}` || uploaded.name !== input.name)
        throw Error("LOGINOM_PACKAGE_UPLOAD_UNCERTAIN")
      return uploaded
    },
    async storedPackageSchema(input: StoredPackage, signal?: AbortSignal) {
      const bytes = await storedPackageBytes(input, signal, true)
      return bytes ? savedPackageSchema(basename(input.path), bytes) : null
    },
    async inspectStoredPackage(input: StoredPackage, signal?: AbortSignal) {
      if (!Schema.is(StoredPackage)(input)) throw Error("LOGINOM_PACKAGE_FOLDER_INVALID")
      // The runtime refuses to start with such a path, and that reads as a broken connection.
      const username = generations.get(input.generation)?.connection.username
      if (username !== undefined && !packageFolderPath.test(input.path) && !input.path.startsWith(`/${username}/`))
        throw Error("LOGINOM_PACKAGE_PATH_OUTSIDE")
      const ready = await packageStorage(input, signal, { packageInspect: true })
      const result = decodePackageInspection("packageInspection" in ready ? ready.packageInspection : undefined)
      if (result.path !== input.path) throw Error("LOGINOM_REPLY_INVALID")
      return result
    },
    async storedPackageVariables(input: StoredPackage, signal?: AbortSignal) {
      const bytes = await storedPackageBytes(input, signal)
      if (!bytes) return null
      const { extractPackageVariables } = await import("./package-docs/extract-bytes")
      return extractPackageVariables(bytes)
    },
    async readDashboard(input: DashboardRead, signal?: AbortSignal): Promise<PublicationSource | null> {
      if (!Schema.is(DashboardRead)(input)) throw new Error("DASHBOARD_INPUT_INVALID")
      const result = await dashboardOperation("dashboardRead", input, signal)
      if (!Schema.is(Schema.NullOr(PublicationSource))(result)) throw new Error("LOGINOM_REPLY_INVALID")
      return result
    },
    async publishDashboard(input: DashboardPublish, signal?: AbortSignal): Promise<PublicationWrite> {
      if (!Schema.is(DashboardPublish)(input)) throw new Error("DASHBOARD_INPUT_INVALID")
      const result = await dashboardOperation("dashboardPublish", input, signal)
      if (!Schema.is(PublicationWrite)(result)) throw new Error("DASHBOARD_WRITE_UNKNOWN")
      return result
    },
    async listDashboardVersions(input: DashboardRead, signal?: AbortSignal): Promise<readonly PublicationRef[]> {
      if (!Schema.is(DashboardRead)(input)) throw new Error("DASHBOARD_INPUT_INVALID")
      const result = Schema.decodeUnknownOption(PublicationSet, { onExcessProperty: "error" })(
        await dashboardOperation("dashboardVersions", input, signal),
      )
      if (Option.isNone(result)) throw new Error("LOGINOM_REPLY_INVALID")
      return result.value
    },
    async deleteDashboard(input: DashboardDelete, signal?: AbortSignal): Promise<DashboardDeleteResult> {
      if (!Schema.is(DashboardDelete)(input)) throw new Error("DASHBOARD_INPUT_INVALID")
      const result = decodeDashboardDeleteResult(await dashboardOperation("dashboardDelete", input, signal), input.expected.length)
      if (Option.isNone(result)) throw new Error("DASHBOARD_DELETE_UNKNOWN")
      return result.value
    },
    async close() {
      const prepared = preparePackageViewShutdown()
      if (prepared !== true && !await prepared) throw Error("LOGINOM_PACKAGE_VIEW_CLOSE_BLOCKED")
      beginClose()
      await cleaningRuns
      await Promise.allSettled([...dashboardOperations.values(), packageTail])
      await service.close()
      // Startup failures and retired or unexpectedly exited children retain
      // cleanup uncertainty even if a later runtime succeeds.
      if (startupCleanup.failed || shutdown.failed || validationCache.failed) throw new Error("LOGINOM_RUNTIME_CLEANUP_FAILED")
      await rm(validationCache.directory, { recursive: true, force: true }).catch(() => { throw new Error("LOGINOM_RUNTIME_CLEANUP_FAILED") })
      await references.close()
      if (packageScanCleanupFailed) throw Error("LOGINOM_RUNTIME_CLEANUP_FAILED")
    },
    api: {
      ...service.api,
      // The new connection starts once nobody uses the current one.
      save(...input: Parameters<typeof service.api.save>) {
        void closeFolderReader()
        return service.api.save(...input)
      },
      async acknowledgeRecovery(input: Parameters<typeof service.api.acknowledgeRecovery>[0]) {
        await closeFolderReader()
        const view = await service.api.acknowledgeRecovery(input)
        recoveries.clear()
        return view
      },
    },
    setNetwork,
    windowPanel,
    onWindowPanel(listener: (sessionID: SessionID, action: WindowPanelAction) => void) {
      panelListeners.add(listener)
      return () => {
        panelListeners.delete(listener)
      }
    },
    onWindowsChanged(listener: () => void) {
      windowListeners.add(listener)
      return () => {
        windowListeners.delete(listener)
      }
    },
    async listWindows() {
      const { generation } = await service.api.status()
      const current = generations.get(generation)
      if (!current || windows.closing) return []
      return [...current.children.entries()].flatMap(([chat, child]) => {
        const sessionID = conversations.get(child)
        const snapshot = windowSnapshots.get(child)
        if (!readyRuntimes.has(child) || !sessionID || !snapshot) return []
        const runtime = readyRuntimes.get(child)
        const asks = runtime && unsaved.has(runtime) && outdated(runtime, current.connection.url) && !service.working(chat)
        return [{ sessionID, generation, ...(asks && { leaving: true as const }), ...snapshot }]
      })
    },
    async verifyInstallationResources(settings: { reusePrewarm?: boolean } = {}) {
      // Drain prewarming before replacing its cache; setup must finish the full
      // pass even if an unconfigured profile's Host is closed immediately after.
      await verifiedResources
      return verifyInstallationResources({
        root,
        resources,
        resourceVersion,
        signal: resourceController.signal,
        // A fresh CLI already hashed every resource in this invocation. Revalidate
        // metadata and require the durable cache, rather than hash the tree twice.
        forceHash: !(settings.reusePrewarm && prewarmHashedAll),
      }).catch((error: unknown) => {
        // Preserve setup's missing-Help classification before connection.check.
        // The verifier already recorded its original filesystem diagnostic.
        if (
          error &&
          typeof error === "object" &&
          "code" in error &&
          "path" in error &&
          (error.code === "ENOENT" || error.code === "ENOTDIR") &&
          typeof error.path === "string"
        ) {
          const missing = relative(join(resources, "help"), error.path)
          if (!isAbsolute(missing) && missing !== ".." && !missing.startsWith(".." + sep))
            throw new Error("LOGINOM_KNOWLEDGE_UNAVAILABLE", { cause: error })
        }
        throw error
      })
    },
    journal,
    recoveries,
    writes,
    async packageCopyStatus(input: typeof CopyStatusRequest.Type): Promise<typeof CopyStatus.Type> {
      const selected = await conversationCopy(input)

      if (!selected || (input.generation !== undefined && selected.generation !== input.generation)) return { kind: "unavailable" }
      const { generation, current, chat, file } = selected
      const readStatus = async (): Promise<typeof CopyStatus.Type> => {
        const status = Schema.decodeUnknownSync(CopyStatus)(await readPackageCopyStatus(file, input))
        if (status.kind !== "draft" && status.kind !== "saved") return status

        const scope = packageCopyScope(current.connection)
        const server = writeServer(current.connection.url)
        const pending = writes?.pending(chat).filter((entry) => entry.operation === "packageCopy.save-version" &&
          entry.copyScope === scope && entry.server === server) ?? []
        const selected = pending.find((entry) => entry.copySave?.revision === input.revision)?.copySave
        if (selected) return { kind: "pending", action: "save-version", ...(selected.fingerprint && { fingerprint: selected.fingerprint }) }

        const legacy = pending.filter((entry) => !entry.copySave)
        if (legacy.some((entry) => entry.copyRetryKey === packageCopySaveKey(input)))
          return { kind: "pending", action: "save-version" }
        if (!legacy.length || status.kind !== "saved") return status

        const fingerprint = legacyPackageSaveFingerprint(await readPackageCopyJournal(file), input, status.path)
        if (fingerprint && legacy.some((entry) => entry.copyRetryKey === packageCopySaveKey({ revision: input.revision, fingerprint })))
          return { kind: "pending", action: "save-version", fingerprint }
        return status
      }
      let status = await readStatus()

      if (input.generation !== undefined && status.kind === "draft") {
        const { read } = selected.files()
        const review = await import("./package-review-project").then(async ({ refreshPackageReview }) =>
          refreshPackageReview(input.copyPath, input.revision, await readPackageCopyJournal(file), read),
        ).catch(() => ({ kind: "unavailable" as const }))

        status = await readStatus()
        if (status.kind === "draft" && review) status = { ...status, review }
      }

      if ((await service.api.status()).generation !== generation) return { kind: "unavailable" }
      return status
    },
    async packageCopyCompare(input: typeof CopyCompareRequest.Type): Promise<typeof CopyComparison.Type> {
      const failed = { kind: "skipped", reason: "failed" } as const
      const selected = await conversationCopy(input)
      if (!selected) return failed

      const { comparePackageCopy } = await import("./package-review-project")
      const files = selected.files()
      const comparison = await readPackageCopyJournal(selected.file)
        .then((journal) => comparePackageCopy(input.copyPath, journal, {
          ...files,
          async review(path) {
            const target = packageChild(selected.generation, selected.chat)
            const runtime = target && readyRuntimes.get(target.child)
            // Only a window that is already open and idle: comparing never starts a runtime and never meets a step of the agent.
            const release = runtime && reserveBrowserDispatch(selected.chat)
            if (release) await runtime.request("packageCopy", { action: "review", path, deadlineAt: Date.now() + 10_000 }, 15_000)
              .catch(() => undefined).finally(release)
            return readPackageCopyJournal(selected.file)
          },
          async unsaved() {
            const window = Option.getOrUndefined(decodeWindowNow(await conversationPackageState(input.sessionID)))
            if (!window || window.open === null) return
            const path = files.canonical(input.copyPath)
            const held = window.open && window.path !== null && files.canonical(window.path) === path
            if (held && window.modified !== false) return window.modified ?? undefined
            // A window that the person opened for viewing can have changes too, and it is not asked.
            return selected.current.packageViews.has(path) ? undefined : false
          },
        }))
        .catch(() => failed)
      return (await service.api.status()).generation === selected.generation ? comparison : failed
    },
    writeServer(generation: number) {
      const current = generations.get(generation)
      if (!current) throw Error("LOGINOM_GENERATION_UNAVAILABLE")
      return writeServer(current.connection.url)
    },
    // The server of the active connection, read from its stored identity: no runtime needs to be up.
    async currentWriteServer() {
      const { generation } = await service.api.status()
      const identity = generation ? await connections.identity(generation).catch(() => undefined) : undefined
      return identity ? writeServer(identity.url) : undefined
    },
    async rollbackPackageCopy(generation: number, chat: string, runtime: Runtime) {
      if (!writes) return
      const current = generations.get(generation)
      if (!current) throw Error("LOGINOM_GENERATION_UNAVAILABLE")
      const scope = packageCopyScope(current.connection)
      const server = writeServer(current.connection.url)
      for (const entry of writes.acceptedCopyPreparations(chat)) {
        const copy = await readPreparedCopy(entry, generation)
        if (!copy?.pendingID || copy.pendingID !== entry.acceptedPublication) continue
        const adopted = await runtime.request("packageCopy.acceptPublication", {
          id: copy.pendingID, writeID: entry.id,
        }, 25_000).catch(() => false)
        if (adopted !== true) return { code: "state_check_required" as const, data: {} }
      }
      for (const entry of writes.pending(chat)) {
        const action = entry.operation === "dock_prepare" ? "begin"
          : entry.operation === "packageCopy.save-version" ? "save-version"
          : entry.operation === "packageCopy.replace-original" ? "replace-original"
          : entry.operation === "packageCopy.restore-previous" ? "restore-previous" : undefined
        if (!action || !entry.copyRetryKey || entry.copyScope !== scope || entry.server !== server ||
            !writes.reserveCheck(entry)) continue
        try {
          const result = await runtime.request("packageCopy.rollback", {
            id: entry.id, action, retryKey: entry.copyRetryKey, operationId: entry.receipt.operationID,
          }, 75_000).catch(() => undefined)
          if (result === "rolled_back") await writes.finish(entry, "not_applied")
          else if (result === "applied") await writes.finish(entry, "applied")
          else if (result !== "not_applicable") {
            if (Schema.is(Schema.Struct({ failure: CopyRollbackBlocked }))(result)) return result.failure
            return { code: "state_check_required" as const, data: {} }
          }
        } finally {
          writes.release(entry)
        }
      }
    },
    async copyWriteTarget(
      generation: number,
      chat: string,
      request: Exclude<CopyRequest, { action: "open" }> | { action: "begin"; originalPath: unknown },
    ) {
      const current = generations.get(generation)
      if (!current) throw Error("LOGINOM_GENERATION_UNAVAILABLE")
      const { connection } = current
      const copyScope = packageCopyScope(connection)
      const file = packageCopyJournal(runtimeStateDir, connection, chat)
      const { paths, legacyRecord } = await readPackageCopyJournal(file)
        .then((state) => ({
          paths: packageCopyPaths(state, request).filter(Schema.is(PackagePath)),
          legacyRecord: legacyCopyTarget(state, request),
        }))
        .catch(() => ({ paths: [], legacyRecord: false }))
      return { copyScope, paths: [...new Set(paths)], ...(legacyRecord && { legacyRecord }) }
    },
    async verifyAcceptedWrite(entry: WriteRecord, runtime: Runtime) {
      for (const { path, file, fileConflict } of writes?.acceptedTargets(entry) ?? []) {
        const current = await runtime.request("write-outcome.readback", { packagePath: path, snapshot: true }, 25_000)
        if (!Schema.is(FileObservation)(current)) throw Error("LOGINOM_ACCEPTED_FILE_UNAVAILABLE")
        if (("missing" in file ? !("missing" in current) : !("sha256" in current) || file.sha256 !== current.sha256))
          throw hostException({ error: "LOGINOM_ACCEPTED_FILE_CHANGED", details: { fileConflict } })
      }
    },
    async checkRecordedStep(
      entry: WriteRecord,
      signal?: AbortSignal,
      accept = false,
      conflict?: typeof WriteCallRef.Type,
    ): Promise<typeof WriteOutcomeResult.Type & { observation: typeof StepCheckResult.Type }> {
      signal?.throwIfAborted()
      const observation = { state: "unavailable", retryAvailable: false } as const
      const unknown = { status: "unknown", step: writeStep("unknown"), observation } as const
      if (!writes || !writes.reserveCheck(entry)) return unknown
      const accepted = { status: "resolved_by_user", step: writeStep("resolved_by_user"), observation } as const
      const copyPreparation = entry.operation === "dock_prepare" && !!entry.copyRetryKey
      const acceptSnapshot = async (signal: AbortSignal) => {
        const copy = copyPreparation ? await readCopyForAcceptance(entry) : undefined
        const path = copy?.path ?? (!copyPreparation && entry.effect === "save" ? entry.baseline.packagePath : undefined)
        if (!path) throw Error("LOGINOM_ACCEPTED_FILE_UNAVAILABLE")
        const targets = await readSavedWriteTarget(entry, signal, {
          snapshotPaths: copy ? [path, copy.original] : [path],
          ...(copy && { copy }),
        })
        const current = copy ? await readCopyForAcceptance(entry) : undefined
        signal.throwIfAborted()
        if (!targets || typeof targets === "string" || !targets[0] || "missing" in targets[0].file ||
            (copy && (!current || current.path !== copy.path || current.beginWriteID !== copy.beginWriteID ||
              current.pendingID !== copy.pendingID || current.baseline !== copy.baseline ||
              (entry.status === "unknown" && copy.beginWriteID === entry.id && !copy.publicationAccepted &&
                targets[0].file.sha256 === copy.baseline))))
          throw Error("LOGINOM_ACCEPTED_FILE_UNAVAILABLE")
        await writes.accept(entry, targets, copy?.pendingID, conflict)
        return { ...accepted, acceptAvailable: true }
      }
      try {
        if (accept && (!signal || !copyPreparation && (entry.effect !== "save" || !entry.baseline.packagePath))) return unknown
        if (entry.status === "resolved_by_user") {
          const acceptAvailable = writes.canReaccept(entry)
          if (signal && accept) {
            if (!acceptAvailable) throw Error("LOGINOM_CALL_BUSY")
            return await acceptSnapshot(signal)
          }
          return { ...accepted, acceptAvailable }
        }
        if (entry.status !== "unknown") return { status: entry.status, step: entry.step ?? writeStep(entry.status), observation }
        if (copyPreparation) {
          if (!signal) return unknown
          if (accept) return await acceptSnapshot(signal)
          const copy = await readPreparedCopy(entry)
          if (!copy) return await readReusableCopy(entry) ? { ...unknown, acceptAvailable: true } : unknown
          const digest = await readSavedWriteTarget(entry, signal, { copy })
          const confirmed = digest ? await readPreparedCopy(entry) : undefined
          signal.throwIfAborted()
          if (confirmed?.path !== copy.path || confirmed.baseline !== copy.baseline ||
              !confirmed.missingPaths.every((path) => copy.missingPaths.includes(path))) return unknown
          const matches = digest === copy.baseline && !copy.publicationAccepted && !confirmed.publicationAccepted
          // The second read can see this same Host write after the pending publication is finalized.
          if (confirmed.pendingID !== copy.pendingID && (confirmed.pendingID !== undefined || !matches)) return unknown
          if (!matches) return { ...unknown, acceptAvailable: true }
          const step = writeStep("applied")
          await writes.finish(entry, "applied", step)
          return { status: "applied", step, readback: "observed", observation }
        }
        const operationId = entry.receipt.operationID
        if (generations.get(entry.generation)?.children.has(entry.chat)) {
          if (!Schema.is(StepOperationId)(operationId)) return unknown
          const result = await checkStepState(entry.chat, operationId, entry.generation, entry.receipt.owner)
          signal?.throwIfAborted()
          if (result !== "owner_lost") {
            if (!entry.receipt.fresh || accept) return unknown
            if (result.state !== "observed") return { ...unknown, observation: result }
            const step = result.step
            const status = stepWriteVerdict(step, result.retryAvailable)
            if (status && (status !== "released" || entry.effect === "node" && !result.resumeAvailable)) {
              await writes.finish(entry, status, step)
              return { status, step, observation: result }
            }
            if (step.outcome === "released") return unknown
            return { ...unknown, ...(step.outcome === "check_required" && { step }), observation: result }
          }
        }
        // The step endpoint reports a live window; only the write RPC reads saved storage.
        if (!signal) return unknown
        const acceptAvailable = entry.effect === "save" && !!entry.baseline.packagePath
        if (accept && acceptAvailable) return await acceptSnapshot(signal)
        // After owner loss, the saved path only provides a byte observation. Matching the baseline
        // can mean a later restore, and a stream matching a Save receipt may outlive its path.
        const digest = await readSavedWriteTarget(entry, signal)
        signal.throwIfAborted()
        const before = entry.baseline.savedDigest
        const readback = !Schema.is(SavedCopyDigest)(digest) ? "unavailable" : !before ? "observed"
          : digest === before ? "unchanged" : "changed"
        return { ...unknown, readback, ...(acceptAvailable && { acceptAvailable }) }
      } finally {
        writes.release(entry)
      }
    },
    knowledge(generation: number) {
      const current = generations.get(generation)
      if (!current) throw new Error("LOGINOM_GENERATION_UNAVAILABLE")
      return current.knowledge
    },
    async catalog(generation: number) {
      const current = generations.get(generation)
      if (!current) throw new Error("LOGINOM_GENERATION_UNAVAILABLE")
      await current.ready
      return structuredClone(await current.catalog)
    },
    resetRestarts(chat: string) {
      restarts.delete(chat)
      lost.delete(chat)
    },
    // The open window keeps the user's unsaved work, so a step that settled after all does not cost the window.
    stepSettled(chat: string) {
      if (!unresolvedStep.delete(chat) || !stale.delete(chat)) return
      for (const [generation, current] of generations) {
        const child = current.children.get(chat)
        if (child && conversations.get(child) && windowSnapshots.has(child)) void activeWindowsChanged(generation)
      }
    },
    markRuntimeStale(chat: string, cause: "uncertain" | "read-cleanup" | "unresolved-step" = "uncertain") {
      if (cause === "read-cleanup") windowRestarts.add(chat)
      if (cause !== "unresolved-step") unresolvedStep.delete(chat)
      if (stale.has(chat)) return
      if (cause === "unresolved-step") unresolvedStep.add(chat)
      stale.add(chat)
      for (const [generation, current] of generations) {
        const child = current.children.get(chat)
        if (child && conversations.get(child) && windowSnapshots.has(child)) void activeWindowsChanged(generation)
      }
    },
    markSampleCleanupPending(generation: number, chat: string) {
      const child = generations.get(generation)?.children.get(chat)
      if (child) sampleCleanupPending.add(child)
    },
    async retireRuntime(chat: string) {
      const staleRuntime = stale.delete(chat)
      unresolvedStep.delete(chat)
      const closing: Promise<void>[] = []
      for (const [generationID, generation] of generations) {
        const child = generation.children.get(chat)
        if (!child) continue
        if (!staleRuntime) {
          if (!sampleCleanupPending.has(child)) continue
          const runtime = await child
          const attempt = "sample-retirement"
          const result = await runtime.request("prepareSampleRetirement", attempt, 10_000).catch(() => undefined)
          if (result !== "ready" || generation.children.get(chat) !== child) {
            if (await runtime.request("releasePackageQuit", attempt, 4_000).catch(() => false) !== true &&
              generation.children.get(chat) === child) throw Error("LOGINOM_RUNTIME_UNAVAILABLE")
            if (result === "released") sampleCleanupPending.delete(child)
            continue
          }
          // Keep input locked through close so a package cannot be opened after the empty-window check.
          windowRestarts.add(chat)
        }
        generation.children.delete(chat)
        if (!staleRuntime && conversations.get(child) && windowSnapshots.has(child))
          void activeWindowsChanged(generationID)
        closing.push(
          child
            .then((runtime) => runtime.close())
            .then(
              () => undefined,
              () => undefined,
            ),
        )
      }
      if (!staleRuntime && !closing.length) return
      await Promise.all(closing)
      restarts.delete(chat)
      lost.delete(chat)
    },
    takeWindowRestart(chat: string) {
      return !stale.has(chat) && windowRestarts.delete(chat)
    },
    async interruptAll() {
      for (const controller of dashboardOperations.keys()) controller.abort(new Error("DASHBOARD_CANCELLED"))
      await Promise.allSettled([...dashboardOperations.values()])
      const results = await Promise.allSettled(
        [...generations.values()].flatMap((generation) => [
          generation.knowledge.request("interrupt", { all: true }),
          ...[...generation.children.values()].map(async (child) => {
            const runtime = await runtimeForShutdown(child)
            if (!runtime) return
            // Close already cancels active work and rejects new IPC requests.
            return closingRuntimes.get(runtime) ?? runtime.request("interrupt").catch((error: unknown) => {
              const closing = closingRuntimes.get(runtime)
              if (closing) return closing
              throw error
            })
          }),
        ]),
      )
      if (results.some((result) => result.status === "rejected")) throw new Error("LOGINOM_RUNTIME_INTERRUPT_FAILED")
    },
    uploadDirectory,
    async inputs(generation: number, chat: string, userMessage: string, files: InputFile[]) {
      return inputs.admit(`${generation}:${chat}`, userMessage, files, uploadDirectory(generation))
    },
    async readNodeOutput(chat: string, receipt: NodeOutputReceipt) {
      const status = await service.api.status()
      if (packageQuit || status.generation !== receipt.generation || lost.has(chat) || stale.has(chat)) return null
      const owner = generations.get(receipt.generation)
      if (!owner) return null
      const child = owner.children.get(chat)
      if (!child) return null
      const reply = Schema.decodeUnknownSync(NodeOutputReply)(await (await child).request("nodeOutput", receipt, 21_000))
      if (owner.children.get(chat) !== child) return null
      if (reply.readCleanupPending) {
        sampleCleanupPending.add(child)
        return null
      }
      return reply.sample
    },
    packageState: (sessionID: string) => conversationPackageState(sessionID),
    async packageInventory(sessionIDs: readonly string[]) {
      const chats = new Set([...generations.values()].flatMap((entry) => [...entry.children.keys()]))
      for (const chat of lost) chats.add(chat)
      for (const chat of stale) chats.add(chat)
      return Promise.all(sessionIDs.filter((sessionID) => chats.has(chatKey(sessionID))).map(async (sessionID) => ({
        sessionID,
        state: await conversationPackageState(sessionID, true),
      })))
    },
    async packageAction(input: {
      sessionID: string
      path: string | null
      decision: "save" | "discard" | "clean"
      close: boolean
      targetId?: string
      identity?: WindowIdentity
    }) {
      // The person agreed to lose what is not saved. Only that may end a window whose step nobody can settle.
      const abandons = input.close && input.decision === "discard"
      if (input.decision === "discard" && !input.targetId && !abandons) return { status: "blocked" }
      const chat = chatKey(input.sessionID)
      const { generation } = await service.api.status()
      const target = packageChild(generation, chat)
      const refused = { status: input.decision === "save" ? "not_attempted" : "blocked" }
      if (packageQuit || (input.identity && input.identity.generation !== generation)) return refused
      if (!target) return refused
      const gone = () => lost.has(chat) || stale.has(chat) && !abandons
      if (gone()) return refused
      const child = readyRuntimes.get(target.child)
      if (!child || (input.identity && !hasWindowOpening(child, input.identity.openedAt))) return refused
      if ((await service.api.status()).generation !== generation || target.owner.children.get(chat) !== target.child
          || gone()) return refused
      let abandoned = false
      if (abandons) {
        // A runtime that does not answer is as unfinished as one that says so.
        const work = async () => {
          const now = await child.request("work", undefined, 5000).catch(() => undefined) as Record<string, unknown> | undefined
          return { running: now?.dispatching === true || now?.activeWork === true, unsettled: !now || now.unsettledWork === true || stale.has(chat) }
        }
        let now = await work()
        if (!input.targetId && !now.running && !now.unsettled) return refused
        if (now.running) await child.request("interrupt", undefined, 5000).catch(() => undefined)
        for (const until = Date.now() + 10_000; now.running && Date.now() < until; now = await work()) await setTimeout(200)
        abandoned = now.running || now.unsettled || !input.targetId
      }
      if (abandoned) await child.request("signOut", undefined, 5000).catch(() => undefined)
      const result = abandoned ? { status: "closed" }
        : await child.request("packageAction", { path: input.path, decision: input.decision, close: input.close, targetId: input.targetId }, input.close ? 85000 : 55000)
      if (input.close && result && typeof result === "object" && "status" in result && result.status === "closed") {
        await child.close().catch((error: unknown) => { if (!abandoned) throw error })
        if (abandoned) {
          for (const marks of [stale, unresolvedStep]) marks.delete(chat)
          windowRestarts.add(chat)
        }
        if (target.owner.children.get(chat) === target.child) target.owner.children.delete(chat)
        if (!target.owner.children.has(chat)) lost.delete(chat)
      }
      return result
    },
    hasRuntime(generation: number, chat: string) {
      return generations.get(generation)?.children.has(chat) === true
    },
    reserveBrowserDispatch,
    async assertBrowserDispatchIdle(runtime: Runtime) {
      if (!timedOutStepChecks.has(runtime)) return
      // The Host timeout does not prove the child released its controller.
      const work = await runtime.request("work", undefined, 5000).catch(() => undefined)
      if (!work || typeof work !== "object" || !("dispatching" in work) || work.dispatching !== false)
        throw new Error("LOGINOM_CALL_BUSY")
      timedOutStepChecks.delete(runtime)
    },
    async packageSchema(sessionID: string, target?: typeof PackageWorkflow.Type) {
      const chat = chatId(sessionID)
      const before = await service.api.status()
      const generation = generations.get(before.generation)
      const child = generation?.children.get(chat)
      if (!child || stale.has(chat) || journal.pending().length || recoveries.has(chat)) return null
      const result = await (await child).request("packageSchema", target, target ? 38_000 : 12_000)
      const after = await service.api.status()
      if (
        before.generation !== after.generation || generation?.children.get(chat) !== child ||
        stale.has(chat) || journal.pending().length || recoveries.has(chat)
      ) return null
      if (target && result && typeof result === "object" && "source" in result && result.source === "save_required")
        return { source: "save_required" as const }
      if (target && result && typeof result === "object" && "source" in result && result.source === "saved" &&
        "name" in result && typeof result.name === "string" && "base64" in result && typeof result.base64 === "string" &&
        result.base64.length <= Math.ceil(maxPackageBytes / 3) * 4) {
        const snapshot = await savedPackageSchema(result.name, Buffer.from(result.base64, "base64"))
        if ((await service.api.status()).generation !== before.generation || generation?.children.get(chat) !== child ||
          stale.has(chat) || journal.pending().length || recoveries.has(chat)) return null
        return { ...snapshot, target }
      }
      const snapshot = windowPackageSchema(result)
      return snapshot ? { ...snapshot, generation: before.generation } : null
    },
    async busySnapshot(generation: number, chat: string) {
      const child = generations.get(generation)?.children.get(chat)
      if (!child) return null
      const result = await (await child).request("work", undefined, 5_000)
      if (result && typeof result === "object" && "busy" in result) {
        if (result.busy === null) return null
        const busy = decodeBusySnapshot(result.busy)

        if (busy._tag === "Some") return busy.value
      }
      throw new Error("LOGINOM_REPLY_INVALID")
    },
    async packageAccess(
      input: typeof PackageRecheck.Type,
      run?: { chat: string; generation: number },
      observedBusy = false,
    ): Promise<PackageAccess> {
      const { sessionID, packagePath } = input
      const unavailable = { packagePath, kind: "unavailable" } as const
      const { generation } = await service.api.status()
      if (run && generation !== run.generation) return unavailable
      const children = generations.get(generation)?.children
      if (!children) return unavailable
      const chat = run?.chat ?? chatId(sessionID)
      const current = children.get(chat)
      const live = (key: string, child: Promise<Runtime>) =>
        children.get(key) === child && !lost.has(key) && !stale.has(key)
      if (!current || !live(chat, current) || !readyRuntimes.has(current) || conversations.get(current) !== sessionID)
        return unavailable
      const observe = async (child: Promise<Runtime>, path?: string) => {
        try {
          const runtime = await child
          return Schema.decodeUnknownSync(PackageObservation)(
            await runtime.request("packageAccess", path ? { packagePath: path } : undefined, 5_000),
          )
        } catch {
          return null
        }
      }
      const observed = observedBusy ? null : await observe(current, packagePath)
      if ((await service.api.status()).generation !== generation || !live(chat, current)) return unavailable
      const target = observed?.packages.find((pkg) => pkg.path === packagePath)
      if (!target && !observedBusy) return unavailable
      if (target?.readOnly === false) return { packagePath, kind: "writable" }
      const peers = new Map([...children].filter(([key, child]) => key !== chat && conversations.has(child)))
      const observations = await Promise.all([...peers].map(async ([key, child]) => {
        const seen = readyRuntimes.has(child) && live(key, child) ? await observe(child) : null
        const writes = seen?.packages.some((pkg) => pkg.path === packagePath && !pkg.readOnly)
        return { key, child, sessionId: conversations.get(child), writes }
      }))
      if ((await service.api.status()).generation !== generation || !live(chat, current)) return unavailable
      const holders = observations.filter((peer) => peer.writes && live(peer.key, peer.child))
      const holder = holders.length === 1 ? holders[0] : undefined
      if (holder?.sessionId) return { packagePath, kind: "other_conversation", sessionId: holder.sessionId }
      const lockMarker = observed?.lockMarker ?? "unknown"
      const ownWindowsChecked =
        observations.every((peer) => peer.writes === false && live(peer.key, peer.child)) &&
        [...children].every(([key, child]) => key === chat || !conversations.has(child) || peers.get(key) === child)
      if (!ownWindowsChecked) return { packagePath, kind: "read_only", lockMarker, ownWindowsChecked }
      if (observedBusy || lockMarker === "present") return { packagePath, kind: "other_loginom_session" }
      return { packagePath, kind: "read_only", lockMarker }
    },
    placeWindow(input: WindowPlacement) {
      return windowRequest(input, "placeWindow", input.bounds)
    },
    showWindow(sessionID: string, identity?: WindowIdentity) {
      return windowRequest({ sessionID, identity }, "showWindow")
    },
    async openPackageView(generation: number, path: string) {
      if (options.headless || packageQuit || closingPackages || !Schema.is(PackagePath)(path)) return "unavailable"
      const chat = randomUUID()
      const lease = service.acquire(chat)
      if (!lease) return "unavailable"
      try {
        const owner = generations.get(generation)
        if (!owner || lease.generation !== generation) return "unavailable"
        const views = owner.packageViews
        const canonical = path.startsWith("/user/") ? `/${owner.connection.username}/${path.slice(6)}` : path
        const existing = views.get(canonical)
        if (existing) {
          const runtime = await existing.runtime
          if (existing.closing || views.get(canonical) !== existing) return "unavailable"
          const focus = await runtime.request("showWindow", undefined, 2700)
          if (existing.closing || views.get(canonical) !== existing) return "unavailable"
          return focus === "focused" || Schema.is(BrowserPID)(focus) ? "opened" : "unavailable"
        }
        const view: PackageView = {
          runtime: launch(owner.connection, chat, { packageView: canonical }, undefined, undefined, false, false, value => {
            if (value && typeof value === "object" && "kind" in value && value.kind === "close-package-view")
              void closePackageView(views, canonical)
          }),
        }
        views.set(canonical, view)
        try {
          const runtime = await view.runtime
          view.ready = runtime
          void runtime.exited.then(() => {
            if (view.closing || views.get(canonical) !== view) return
            views.delete(canonical)
            if (!closingPackages && generations.get(generation) === owner) shutdown.failed = true
          })
          return "opened"
        } catch (error) {
          views.delete(canonical)
          throw error
        }
      } catch (error) {
        if (error instanceof Error && error.message === "LOGINOM_PACKAGE_VIEW_FILE_CHANGED") return "file-changed"
        if (error instanceof Error && error.message === "LOGINOM_PACKAGE_VIEW_FILE_NOT_FOUND") return "file-not-found"
        return error instanceof Error && error.message === "LOGINOM_SESSION_LIMIT" ? "session-limit" : "unavailable"
      } finally {
        lease.release()
      }
    },
    closeOwnedPackageView(generation: number, path: string): Promise<PackageViewClose> {
      const owner = generations.get(generation)
      if (!owner) return Promise.resolve("unavailable")
      const canonical = path.startsWith("/user/") ? `/${owner.connection.username}/${path.slice(6)}` : path
      return closePackageView(owner.packageViews, canonical)
    },
    checkStepState,
    async workState(generation: number, chat: string) {
      // Inspect only the existing owner. Losing it is uncertainty, not evidence of idle work.
      if (lost.has(chat) || stale.has(chat)) throw new Error("LOGINOM_RUNTIME_UNAVAILABLE")
      const child = generations.get(generation)?.children.get(chat)
      if (!child) return { activeWork: false, unsettledWork: false, dispatching: false }
      return readRuntimeWork(child)
    },
    async runRecovery(sessionID: string) {
      const chat = chatId(sessionID)
      const hasUnsettledWrites = () => journal.pendingFor(chat) || !!writes?.unsettled(chat).length
      if (hasUnsettledWrites()) return true
      const owners = [...generations.values()].flatMap(({ children }) => {
        const child = children.get(chat)
        return child ? [{ children, child }] : []
      })
      // A stale but reachable Runtime can confirm settlement. A lost Runtime cannot.
      const states = await Promise.allSettled(owners.map(async ({ children, child }) => {
        const work = await readRuntimeWork(child)
        if (children.get(chat) !== child) throw Error("LOGINOM_RUNTIME_UNAVAILABLE")
        return work
      }))
      if (hasUnsettledWrites() || states.some((state) => state.status === "fulfilled" && state.value.unsettledWork))
        return true
      if (states.some((state) => state.status === "rejected") || lost.has(chat) || (!owners.length && stale.has(chat)))
        throw Error("LOGINOM_RUNTIME_UNAVAILABLE")
      return false
    },
    async runtime(
      generation: number,
      chat: string,
      sessionID?: string,
      startup?: { deadline: number; signal: AbortSignal },
    ) {
      if (packageQuit) throw Error("LOGINOM_RUNTIME_UNAVAILABLE")
      const current = generations.get(generation)
      if (!current) throw new Error("LOGINOM_GENERATION_UNAVAILABLE")
      // Also for an open window: it stays only so that a person can save the package.
      browserNetwork(current.connection.url)
      const previous = current.children.get(chat)
      if (previous) {
        if (conversations.has(previous) && !conversations.get(previous) && Schema.is(SessionID)(sessionID)) {
          conversations.set(previous, sessionID)
          if (readyRuntimes.has(previous) && windowSnapshots.has(previous) && !stale.has(chat))
            void activeWindowsChanged(generation)
        }
        return previous
      }
      if (lost.has(chat)) {
        const count = restarts.get(chat) ?? 0
        if (count >= 2) throw new Error("LOGINOM_RUNTIME_UNAVAILABLE")
        restarts.set(chat, count + 1)
        lost.delete(chat)
      }
      const onWindow = options.headless ? undefined : (value: unknown) => {
        if (current.children.get(chat) !== child || stale.has(chat)) return
        const next = decodeWindow(value)
        if (Option.isNone(next)) return
        if (next.value) windowSnapshots.set(child, next.value)
        else if (!windowSnapshots.delete(child)) return
        if (readyRuntimes.has(child) && conversations.get(child)) void activeWindowsChanged(generation)
      }
      const onPanel = (value: unknown) => {
        const session = conversations.get(child)
        if (current.children.get(chat) !== child || stale.has(chat) || !session || !Schema.is(WindowPanelAction)(value)) return
        for (const listener of panelListeners) listener(session, value)
      }
      const child = retain(
        current,
        chat,
        launch(current.connection, chat, "chat", startup?.signal, startup?.deadline, false, false, onWindow, onPanel).then(
          (child) => {
            service.browserStatus(generation, { state: "verified" })
            return child
          },
          (error: unknown) => {
            if (error instanceof Error && Schema.is(Loginom.BrowserFailure)(error.message))
              service.browserStatus(generation, { state: "failed", failure: error.message })
            throw error
          },
        ),
      )
      conversations.set(child, Schema.is(SessionID)(sessionID) ? sessionID : undefined)
      return child
    },
  }
}

function writeServer(url: string) {
  const target = new URL(url)
  return createHash("sha256").update(target.origin).digest("hex")
}

// Owner decision copy-next-to-original: the Runtime copies an own package beside its original, so relative file paths
// keep working, and a shared /common package into the private drafts folder. Copies made earlier stay in the drafts.
function copyFolder(copy: { path: string; original: string }, username: string) {
  const folder = posix.dirname(copy.path)
  return folder === `/${username}/Копии агента` ||
    (!copy.original.startsWith("/common/") && folder === posix.dirname(copy.original))
}
