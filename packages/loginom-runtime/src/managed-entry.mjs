import { packageCopyJournal } from "./package-copy-source.mjs"
import { maxCopyPackageBytes, packageCopyStorage } from './package-copy-storage.mjs'
import { PackageCopyError, packageCopyPath } from '../client/lib/package-copy.mjs'
import { createRequire } from "node:module"
import { randomUUID } from "node:crypto"
import { isAbsolute, join } from "node:path"
import { tmpdir } from "node:os"
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { AsyncLocalStorage, createHook } from "node:async_hooks"
import { once } from "node:events"
import { setFlagsFromString } from "node:v8"
import { verifyResources } from "./resources.mjs"
import { validateStartInput, validNetwork } from "./start-input.mjs"
import { closeManagedResources, writeCloseDiagnostics } from "./managed-resources-close.mjs"
import { observeLoginomWindow } from "./window-observer.mjs"
import { dashboardStorage } from "./dashboard-storage.mjs"
import { packageViewStartupTimeout, runtimeExitTimeout, shortLoginShutdownTimeout } from "./short-login-timeouts.mjs"
import { publishValidationPhases, validationPhasesPath } from "./validation-phases.mjs"
import { runtimeCallTimeout } from "./call-timeout.mjs"
import { createExecutionJournal } from "../client/lib/execution-journal.mjs"
import { loginBrowser, loginomAddress, reauthenticateReloadedPage } from "./connection-check.mjs"
import { admitStartupArtifacts, artifactFailure } from "../client/lib/artifacts.mjs"
import { startupDiagnostic } from "../client/lib/catalog.mjs"
import { browserDownloadsPath } from "../client/lib/browser-downloads.mjs"
import { placeBrowserWindow, prepareBrowserWindow, showBrowserWindow } from "./browser-window.mjs"
import { observeLoginomReplies, withStepProgress } from "../client/lib/step-progress.mjs"
import { createProtectedOperation } from "./protected-operation.mjs"
import { createWindowGuard } from "./window-guard.mjs"
import { createWindowPanel } from "./window-panel.mjs"
import { withLoginomMetadata, withUploadFeedFields } from "../client/lib/loginom-feed-metadata.mjs"

function normalizePackageGuid(value) {
  const bare = value.replace(/^\{([^{}]+)\}$/, "$1")
  return /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(bare) ? bare.toLowerCase() : value
}

// The node identity comes from the bounded runtime receipt. Captions come from
// the owned workflow snapshot and are optional when the window cannot be read.
function stepNode(result, graph) {
  const receipt = result.structuredContent
  const node = receipt?.node
  const validID = (id) => typeof id === "string" && id.length > 0 && id.length <= 256
  if (receipt?.result_version !== "user-v1" || receipt.state !== "settled"
    || !validID(node?.document_id) || !validID(node.workflow_id) || !validID(node.node_id)) return
  const nodeID = normalizePackageGuid(node.node_id)
  const ref = { document_id: node.document_id, workflow_id: node.workflow_id, node_id: nodeID }
  if (graph?.document !== ref.document_id || graph.workflow !== ref.workflow_id) return ref
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.navigation_path)) return ref
  const matches = graph.nodes.filter((item) => typeof item.guid === "string" && normalizePackageGuid(item.guid) === nodeID)
  if (matches.length !== 1 || typeof matches[0].label !== "string" || !matches[0].label.trim()) return ref
  const names = [graph.name, ...graph.navigation_path, matches[0].label]
    .flatMap((name) => typeof name === "string" && name.trim() ? [name.trim()] : [])
  const label = names.join(" › ")
  return label.length <= 2048 ? { ...ref, label } : ref
}

// Every call of the browser library compiles a program of its own, so its cache never finds one again and only grows: V8 keeps the text
// and the compiled code of each, up to gigabytes in a long conversation, and an idle process never gives them back.
setFlagsFromString("--no-compilation-cache")

const require = createRequire(new URL("../client/package.json", import.meta.url))
const sampleCleanupUnconfirmed = Error("LOGINOM_NODE_OUTPUT_CLEANUP_UNCONFIRMED")
process.umask(0o077)
const toolInvocation = new AsyncLocalStorage()
const state = {
  starting: false,
  startupController: new AbortController(),
  startupCleanupFailed: false,
  shortLogin: false,
  startupDiagnostics: [],
  startupPhase: "runtime.start",
  startupStarted: performance.now(),
  startupStateDir: undefined,
  closing: undefined,
  closeDeadline: undefined,
  bridge: undefined,
  client: undefined,
  controller: undefined,
  nodeOutput: undefined,
  schemaRead: undefined,
  updateWindow: undefined,
  session: undefined,
  browser: undefined,
  packageStorage: undefined,
  packageAction: false,
  packageReleased: false,
  packageQuit: undefined,
  windowPage: undefined,
  windowControl: false,
  windowBaseline: undefined,
  windowPlacement: undefined,
  windowAttempt: undefined,
  windowRestore: undefined,
  placingWindow: undefined,
  browserProfile: undefined,
  browserServer: undefined,
  lastLoginomReplyAt: null,
  protectedOperation: undefined,
  panel: undefined,
  packageCopyReview: undefined,
  inputs: new Map(),
  owner: undefined,
  uploadDirectory: undefined,
  uploadReceiptScope: randomUUID(),
  timers: new Map(),
  exiting: false,
}
// In-memory MCP shares this process with Playwright, whose completed operations
// can leave referenced Promise.race timeout losers. Retain them during resource
// cleanup; after checked close they must not postpone normal isolate disposal.
createHook({
  init(id, type, _trigger, resource) {
    if (type !== "Timeout") return
    if (state.exiting) { resource.unref(); return }
    state.timers.set(id, resource)
  },
  destroy(id) { state.timers.delete(id) },
}).enable()
const requests = new Set()
async function startupPhase(event, journal = join(state.startupStateDir, "startup-phases.jsonl")) {
  state.startupPhase = event.phase
  await appendFile(journal, JSON.stringify({ version: 1,
    recorded_at: new Date().toISOString(), generation: state.owner.generation, chat: state.owner.chat,
    elapsed_ms: Math.round(performance.now() - state.startupStarted), ...event,
  }) + "\n", { mode: 0o600 }).catch(() => undefined)
}
const terminalRows = []
const terminalTrace = (stage) => {
  if (state.session?.directory)
    terminalRows.push(JSON.stringify({ version: 1, stage, recorded_at: new Date().toISOString() }) + "\n")
}
async function flushTerminalTrace() {
  if (!terminalRows.length) return
  terminalTrace("exit_event")
  await writeCloseDiagnostics(state.session.directory, "terminal-close.jsonl", terminalRows.splice(0), state.closeDeadline)
}
let forcedExit = false
const exitWithTerminalTrace = (code) => {
  if (forcedExit) return
  forcedExit = true
  void flushTerminalTrace().catch(() => undefined).then(() => process.exit(code))
}
const send = (message, disconnect = false) => {
  if (disconnect) terminalTrace("reply_sending")
  if (process.connected)
    process.send(message, (error) => {
      if (!disconnect) return
      terminalTrace(error ? "reply_failed" : "reply_flushed")
      if (!error && process.connected) {
        // disconnect() clears process.channel even when an incomplete frame
        // keeps the underlying pipe open. Release its event-loop reference first.
        process.channel?.unref()
        process.disconnect()
      }
      terminalTrace("disconnect_returned")
      // Node may postpone 'disconnect' while an incomplete later IPC frame is
      // buffered. The reply is flushed and admitted work/resources are already
      // drained; use the same checked stop path without waiting for that frame.
      stop(error ? 1 : 0)
    })
}
function close(deadline) {
  if (state.closing) return state.closing
  if (Number.isSafeInteger(deadline)) state.closeDeadline = deadline
  state.controller?.abort()
  state.nodeOutput?.controller.abort()
  state.startupController.abort(Error("LOGINOM_HOST_CLOSED"))
  state.closing = closeManagedResources(state, requests, { deadline }).catch(error => {
    if (error?.message === "LOGINOM_PACKAGE_VIEW_CLOSE_BLOCKED") state.closing = undefined
    throw error
  })
  return state.closing
}
async function yieldNodeOutput() {
  const sample = state.nodeOutput
  if (sample) {
    sample.controller.abort()
    await sample.pending.catch(() => undefined)
  }
  if (state.bridge.hasUnconfirmedNodeOutputCleanup() && !await state.bridge.recheckNodeOutputCleanup())
    throw sampleCleanupUnconfirmed
}
const stop = (exitCode = 0) => {
  if (state.stopping) return
  state.stopping = true
  terminalTrace("stop_requested")
  // Separate shutdown allowance, never an extension of an admitted operation.
  const timer = setTimeout(() => {
    terminalTrace("cleanup_budget_exhausted_lock_may_remain")
    setTimeout(() => exitWithTerminalTrace(1), runtimeExitTimeout).unref()
    void Promise.resolve().then(() => state.browser?.close()).finally(() => exitWithTerminalTrace(1))
  }, state.shortLogin || state.viewingPackage ? shortLoginShutdownTimeout - runtimeExitTimeout : 30_000)
  void close().then(
    () => {
      clearTimeout(timer)
      terminalTrace("exit_requested")
      // Let Node dispose the isolate before joining V8 workers. process.exit()
      // can deadlock after 'exit' when a worker needs foreground GC (#66171).
      // The owner still requires the close ACK and actual clean process exit.
      process.channel?.unref()
      if (process.connected) process.disconnect()
      process.exitCode = exitCode
      state.exiting = true
      state.timers.forEach(timer => timer.unref())
      state.timers.clear()
      setTimeout(() => {
        terminalTrace("exit_fallback")
        exitWithTerminalTrace(exitCode)
      }, 3000).unref()
    },
    () => { clearTimeout(timer); terminalTrace("cleanup_rejected_lock_may_remain"); exitWithTerminalTrace(1) },
  )
}
process.once("beforeExit", () => { void flushTerminalTrace().catch(() => undefined) })
process.on("disconnect", () => stop())
process.on("SIGTERM", () => stop())
process.on("SIGINT", () => stop())
process.on("SIGHUP", () => stop())
process.on("message", (message) => {
  const request = handle(message)
  requests.add(request)
  void request
    .finally(() => requests.delete(request))
    .catch(() => {
      process.exitCode = 1
    })
})
function reserveBrowserCall() {
  const schemaRead = state.schemaRead
  if (schemaRead) {
    state.controller.abort()
    state.schemaRead = undefined
  }
  const controller = new AbortController()
  state.controller = controller
  return { controller, schemaRead }
}

async function handle(message) {
  if (!message || typeof message !== "object" || typeof message.id !== "string" || typeof message.operation !== "string") return
  try {
    if (state.closing && message.operation !== "close") throw Error("LOGINOM_RUNTIME_CLOSING")
    if (state.packageQuit && !["close", "releasePackageQuit", "packageState", "work", "interrupt"].includes(message.operation))
      throw Error("LOGINOM_RUNTIME_CLOSING")
    if (message.operation === "start") {
      if (state.starting) throw Error("LOGINOM_ALREADY_STARTED")
      state.starting = true
      const input = message.input
      const { acceptanceCleanupPackage, closeSavedPackageOnShutdown, browserRecovery, validationHttpCache, validationLogout } = validateStartInput(input)
      if (input.packageScan !== undefined && typeof input.packageScan !== "boolean") throw Error("LOGINOM_START_INVALID")
      const packageScan = input.packageScan === true
      const packageStorage = packageScan || input.packageFolder !== undefined
      const viewing = input.packageView !== undefined
      if (viewing) {
        const { packageStoragePath } = await import("./package-folder-path.mjs")
        if (input.headless !== false || input.validation || packageStorage || acceptanceCleanupPackage
            || closeSavedPackageOnShutdown || browserRecovery || typeof input.packageView !== "string"
            || input.packageView.length > 1024 || !packageStoragePath.test(input.packageView) || !/\.lgp$/i.test(input.packageView))
          throw Error("LOGINOM_START_INVALID")
      }
      state.viewingPackage = viewing
      state.shortLogin = validationLogout || packageStorage
      const packageReader = packageStorage ? await import("./package-folder.mjs") : undefined
      if (input.packageQuery !== undefined && (packageScan || !packageReader || typeof input.packageQuery !== "string" || input.packageQuery.length > 1024))
        throw Error("LOGINOM_START_INVALID")
      if (input.packageUpload !== undefined && (!packageReader || packageScan || input.packageFolder !== "/user" || input.packageQuery !== undefined))
        throw Error("LOGINOM_START_INVALID")
      if (input.packageDownload !== undefined && (input.packageDownload !== true || input.packagePath === undefined))
        throw Error("LOGINOM_START_INVALID")
      if (input.packagePath !== undefined && (!packageReader || packageScan || input.packageQuery !== undefined
          || input.packageUpload !== undefined || !packageReader.isPackageFolder(input.packagePath, input.connection.username)
          || !input.packagePath.startsWith(input.packageFolder + "/") || !/\.lgp$/i.test(input.packagePath)))
        throw Error("LOGINOM_START_INVALID")
      const folderOwner = input.packagePath !== undefined ? input.connection.username : undefined
      if (packageReader && ((packageScan ? input.packageFolder !== undefined : !packageReader.isPackageFolder(input.packageFolder, folderOwner))
          || input.validation === true || (packageScan && input.desktopWindow) || acceptanceCleanupPackage
          || closeSavedPackageOnShutdown || browserRecovery)) throw Error("LOGINOM_START_INVALID")
      if (input.packageBrowserProfile !== undefined && (!packageReader || process.platform !== "win32"
          || typeof input.packageBrowserProfile !== "string" || !isAbsolute(input.packageBrowserProfile)))
        throw Error("LOGINOM_START_INVALID")
      state.owner = { chat: input.chat, generation: input.generation, attempt: randomUUID() }
      state.startupStateDir = input.startupLogDir ?? input.stateDir
      state.startupStarted = performance.now()
      state.uploadDirectory = `/${input.connection.username}`
      // Match the existing supervisor allowance; retries never restart it.
      const startupTimeout = viewing ? packageViewStartupTimeout : input.validation === true ? 210_000 : 120_000
      const deadline = Math.min(Date.now() + startupTimeout, input.startupDeadline ?? Infinity)
      await startupPhase({ phase: "resources.verify", status: "starting" })
      // Every start rechecks file metadata against the Host's profile cache;
      // a changed file is hashed again and a mismatch refuses the start.
      const resources = await verifyResources(input.resources, { manifestHash: input.resourceManifestHash,
        cachePath: input.resourceCachePath, cacheVersion: input.resourceCacheVersion,
        signal: state.startupController.signal })
      await startupPhase({ phase: "resources.verify", status: "ready",
        duration_ms: Math.round(performance.now() - state.startupStarted), ...resources.verification })
      // A new process must never overwrite the receipts or browser state of a crashed attempt.
      const profileStarted = performance.now()
      await startupPhase({ phase: "runtime.profile", status: "starting" })
      const directory = join(
        input.stateDir,
        "generations",
        String(input.generation),
        "chats",
        input.chat,
        "attempts",
        state.owner.attempt,
      )
      await mkdir(directory, { recursive: true, mode: 0o700 })
      // Chromium creates nested files below user-data-dir. The normal Desktop
      // state path is already close to MAX_PATH on Windows, so a valid profile
      // can otherwise fail before Loginom authentication even starts.
      const browserProfile =
        process.platform === "win32" ? input.packageBrowserProfile ?? await mkdtemp(join(tmpdir(), "lb"))
          : join(directory, "browser-profile")
      // The supervisor removes the package list's own profile.
      state.browserProfile = input.packageBrowserProfile ? undefined : browserProfile
      // Retention in any Host of this profile leaves the attempt alone while this process lives, and afterwards finds the
      // Windows profile by the recorded path.
      await writeFile(join(directory, "owner.json"), JSON.stringify({ version: 1, pid: process.pid,
        ...(process.platform === "win32" ? { profile: state.browserProfile } : {}) }) + "\n", { mode: 0o600, flag: "wx" })
        .catch(() => undefined)
      await startupPhase({ phase: "runtime.profile", status: "ready", duration_ms: Math.round(performance.now() - profileStarted) })
      const knownSecrets = [input.connection.apiKey, input.connection.password]
      const login = {
        browserPath: resources.browserPath,
        profile: browserProfile,
        // Host resets this directory on credential changes and after normal shutdown.
        httpCachePath: validationHttpCache ? join(input.stateDir, "http-cache") : undefined,
        candidate: input.connection,
        headless: input.headless === true,
        desktopWindow: input.desktopWindow,
        windowBounds: input.windowBounds,
        network: input.network,
        signal: state.startupController.signal,
        deadline,
        onPhase: startupPhase,
        onRetry: createExecutionJournal({ directory, knownSecrets, metadata: { sessionId: input.chat,
          clientRevision: resources.manifestHash, actionManifestDigest: resources.manifest.actionManifestSha256 } }),
      }
      if (viewing) {
        const { packageView, showPackageViewProgress } = await import("./package-view.mjs")
        const path = input.packageView
        const { page, context } = await loginBrowser({
          ...login, keepOpen: true, reportSessionLimit: true, cleanupAbandonedLogin: true,
          onWindowPage: page => showPackageViewProgress(page, input.connection.url, path),
        })
        state.browser = context
        state.windowPage = page
        context.once("close", () => { if (!state.closing) stop(1) })
        state.packageView = packageView(page, {
          ...input, path, deadline, manifestUri: input.actionManifestUri, manifestSha256: input.actionManifestSha256,
          requestClose: () => send({ windowSnapshot: { kind: "close-package-view" } }),
        })
        await state.packageView.open()
        send({ id: message.id, result: { ready: true, protocol: 1, generation: input.generation, chat: input.chat } })
        return
      }
      if (input.validation === true) {
        const journal = validationPhasesPath(state.startupStateDir, input.chat)
        let address
        try {
          ;({ address } = await loginBrowser({ ...login, validationLogout, onPhase: event => startupPhase(event, journal) }))
        } catch (error) {
          if (!input.validationJournalByHost) await publishValidationPhases(state.startupStateDir, input.chat)
          throw error
        }
        if (!input.validationJournalByHost) await publishValidationPhases(state.startupStateDir, input.chat, true)
        send({ id: message.id, result: { checked: true, protocol: 1, generation: input.generation, ...(address ? { address } : {}) } })
        return
      }
      if (packageReader) {
        const owner = { origin: new URL(input.connection.url).origin, username: input.connection.username }
        if (input.packagePath !== undefined && input.packageInspect === true) {
          const { inspectStoredPackage } = await import("./package-inspect.mjs")
          const packageInspection = await loginBrowser({ ...login, headless: true, validationLogout: true, reportSessionLimit: true,
            readAuthenticated: (page, readDeadline) => inspectStoredPackage(page, {
              ...owner, path: input.packagePath, signal: state.startupController.signal, deadline: readDeadline,
            }),
          })
          send({ id: message.id, result: { packageInspection, protocol: 1, generation: input.generation } })
          return
        }
        if (input.packagePath !== undefined) {
          const packageBytes = await loginBrowser({ ...login, validationLogout: true, reportSessionLimit: true,
            readAuthenticated: (page, readDeadline) => packageReader.readStoredPackage(page, {
              ...owner, path: input.packagePath, signal: state.startupController.signal, deadline: readDeadline,
              unsizedStream: true,
            }),
          })
          send({ id: message.id, result: { packageBytes, protocol: 1, generation: input.generation } })
          return
        }
        if (input.packageUpload) {
          const uploaded = await loginBrowser({ ...login, validationLogout: true, reportSessionLimit: true,
            readAuthenticated: (page, readDeadline) => packageReader.uploadPackage(page, {
              ...owner, upload: input.packageUpload, temporary: input.chat,
              signal: state.startupController.signal, deadline: readDeadline,
            }),
          })
          send({ id: message.id, result: { uploaded, protocol: 1, generation: input.generation } })
          return
        }
        let scanReady = false
        const { readResult, readMs } = await loginBrowser({ ...login, validationLogout: true, reportSessionLimit: true,
          readAuthenticated: async (page, readDeadline) => {
            const signal = state.startupController.signal
            if (packageScan) {
              signal.throwIfAborted()
              const finished = once(signal, "abort")
              state.packageStorage = packageReader.packageScanStorage(page, { ...owner, signal })
              scanReady = true
              send({ id: message.id, result: { packageScan: true, protocol: 1, generation: input.generation } })
              await finished
              state.packageStorage = undefined
              return {}
            }
            const started = performance.now()
            const readResult = await packageReader.readPackageFolders(page, {
              folder: input.packageFolder, query: input.packageQuery, ...owner,
              signal, deadline: readDeadline,
            })
            return { readResult, readMs: Math.round(performance.now() - started) }
          } }).catch(error => {
            if (!scanReady) throw error
            state.startupCleanupFailed = true
            return {}
          })
        if (scanReady) return
        await startupPhase({ phase: "packages.read", status: "ready", duration_ms: readMs })
        send({ id: message.id, result: { ...readResult, protocol: 1, generation: input.generation } })
        return
      }
      // Connection validation and package listing do not load the executor.
      const { createSession } = await import("../client/lib/session.mjs")
      const { createBridge } = await import("../client/lib/bridge.mjs")
      state.windowControl = Boolean(input.desktopWindow && !login.headless)
      let openedAt
      const authenticated = await loginBrowser({ ...login, keepOpen: true, downloadsPath:browserDownloadsPath(directory),
        onWindowPage: async (page) => {
          state.windowPage = page
          if (state.windowControl)
            state.windowBaseline = await prepareBrowserWindow(page, login.windowBounds, state.startupController.signal,
              transition => { state.windowRestore = transition })
        },
        onContextCreated: context => {
          openedAt = Date.now()
          state.browser = context
          observeLoginomReplies(context, new URL(input.connection.url).origin, () => {
            state.lastLoginomReplyAt = Date.now()
          })
        } })
      state.browser = authenticated.context
      const loginomUrl = loginomAddress(input.connection.url)
      const address = new URL(loginomUrl)
      state.owner.origin = address.origin
      state.owner.pathname = address.pathname
      state.owner.account = input.connection.username
      const config = {
        resources: input.resources,
        // Preparation must bind to the same canonical path used by private login.
        loginomUrl,
        stateDir: input.stateDir,
        agent: "loginom-ai-agent",
        adapterRevision: "1",
        mode: "executor-replay",
        resultProfile: "user-v1",
        actionManifestUri: input.actionManifestUri,
        actionManifestSha256: input.actionManifestSha256,
        // The pinned catalog ships in resources; the knowledge service is not consulted for it.
        bundledCatalog: true,
        replayBootstrap: false,
        replayLoginUser: null,
        // Acceptance-only shutdown cleanup; the bridge binds it to the observed
        // prepared account, so no replay login account is needed here.
        acceptanceCleanupPackage,
        closeSavedPackageOnShutdown,
        browserRecovery,
        storageDirectories: {
          inputs: `/${input.connection.username}`,
          exports: `/${input.connection.username}`,
          packages: `/${input.connection.username}`,
        },
        inputUploadDirectory: `/${input.connection.username}`,
        userFolder: `/${input.connection.username}`,
      }
      const session = await createSession(config, {
        headless: input.headless === true,
        desktopWindow: input.desktopWindow,
        windowBounds: login.windowBounds,
        network: login.network,
        managed: { directory, browserPath: resources.browserPath, browserRoot: resources.browserRoot },
      })
      state.session = session
      const { Client } = require("@modelcontextprotocol/sdk/client/index.js")
      const { InMemoryTransport } = require("@modelcontextprotocol/sdk/inMemory.js")
      const { createConnection } = require("@playwright/mcp")
      state.browserServer = await createConnection(
        JSON.parse(await readFile(session.browserConfig, "utf8")),
        async () => authenticated.context,
      )
      const [browserClientTransport, browserServerTransport] = InMemoryTransport.createLinkedPair()
      await state.browserServer.connect(browserServerTransport)
      state.windowPage ??= authenticated.page
      if (state.windowControl && process.env.LOGINOM_AI_AGENT_LIVE_WINDOW === "1") {
        const { sendDownloadsOut, sendLinksOut } = await import("./window-links.mjs")
        await sendLinksOut(authenticated.context, state.windowPage, state.owner.origin, link => send({ panelAction: { link } }))
        sendDownloadsOut(
          state.windowPage,
          () => Boolean(state.controller || state.nodeOutput || state.packageAction || state.bridge?.hasActiveWork()),
          file => send({ panelAction: { file } }),
        )
      }
      // Only the conversation's window on the person's own computer has a panel. The agent works the same without it. A
      // window the command line opened keeps its plain warning.
      state.protectedOperation = createProtectedOperation(state.windowControl ? undefined : state.windowPage, state.owner.origin)
      if (state.windowControl)
        state.panel = await createWindowGuard(state.windowPage).then(async guard => {
          state.windowGuard = guard
          const panel = await createWindowPanel(state.windowPage, {
            origin: state.owner.origin, onAction: panelAction => send({ panelAction }), guard,
          })
          await startupPhase({ phase: "window.panel", status: "ready", guard: guard !== undefined })
          return panel
        }).catch(
          error => startupPhase({ phase: "window.panel", status: "failed", error: startupDiagnostic(error, knownSecrets) }),
        )
      state.bridge = await createBridge(config, session, { browserTransport: browserClientTransport,
        packageCopy: {
          file: packageCopyJournal(input.stateDir, input.connection, input.chat),
          root: state.uploadDirectory,
          storage: packageCopyStorage(state.windowPage, {url:config.loginomUrl, account:input.connection.username}),
          copyWriteID: () => toolInvocation.getStore()?.copyWriteID,
          reservedPaths: () => toolInvocation.getStore()?.reservedCopyPaths ?? [],
          keptResults: () => toolInvocation.getStore()?.keptResults,
        },
        browserSecrets: knownSecrets,
        lastLoginomReply: () => state.lastLoginomReplyAt,
        nodeOutputPages: () => authenticated.context.pages(),
        // A window without a screen has no person in front of it.
        personTouched: since => input.headless === true ? false : state.windowGuard?.touchedSince(since),
        protectOperation: operationId => state.protectedOperation.begin(operationId, toolInvocation.getStore()?.invocation),
        presentCopyReview: review => { state.packageCopyReview = review },
        reauthenticateReload: binding => reauthenticateReloadedPage(authenticated.context, input.connection, binding),
        presentNodeReply: async (reply, project) => {
          const outputFiles = await session.artifactStore.outputFiles(reply.structuredContent)
          let result = reply
          try {
            const projection = project({ outputFiles, knownSecrets })
            if (projection) {
              // Keep the full export receipt private until the Dock journals it.
              const { export: file, outputConfiguration, ...receipt } = projection
              const nativeError = receipt.error?.source === "loginom" ? receipt.error : undefined
              result = withLoginomMetadata(reply, {
                receipt: nativeError ? { ...receipt, error: undefined } : receipt,
              })
              const snapshot = state.protectedOperation.snapshot()
              const busy = snapshot?.operationId === receipt.operationId ? snapshot : undefined
              const base = result._meta?.loginom
              const own = base?.v === 1 && base.operationId === receipt.operationId
              const error = nativeError && own && base.state === "settled" ? nativeError : undefined
              const configuration = own ? outputConfiguration : undefined
              if (file || error || busy || configuration)
                result = { ...result, _meta: { ...result._meta, loginomFields: {
                  ...result._meta?.loginomFields, ...(file && { export: file }), ...(error && { error }), ...(busy && { busy }),
                  ...(configuration && { outputConfiguration: configuration }),
                } } }
            }
          } catch (error) {
            await login.onRetry({ phase: "feed_projection_failed", error: startupDiagnostic(error, knownSecrets) })
              .catch(() => { session.metadata.localDiagnosticsIncomplete = true })
          }
          return outputFiles.length ? { ...result, _meta: { ...result._meta, outputFiles } } : result
        },
        startup: { deadline, signal: state.startupController.signal, onFailure: (error, detail) => {
          state.startupDiagnostics.push({ ...detail, error: startupDiagnostic(error,
            [input.connection.apiKey, input.connection.password, input.connection.username]) })
        } } })
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
      state.client = new Client({ name: "loginom-ai-agent-host", version: "0.1.0" })
      await state.bridge.server.connect(serverTransport)
      await state.client.connect(clientTransport)
      send({
        id: message.id,
        startupDiagnostics: state.startupDiagnostics.splice(0),
        result: {
          ready: true,
          protocol: 1,
          generation: input.generation,
          chat: input.chat,
          runtimeSessionId: session.metadata.sessionId,
          windowOpenedAt: !login.headless && state.windowPage ? openedAt : undefined,
          manifestHash: resources.manifestHash,
          browserHash: resources.browserHash,
          clientRevision: session.metadata.clientRevision,
        },
      })
      if (input.observeWindow === true && !login.headless && state.windowPage) {
        state.updateWindow = observeLoginomWindow({
          page: state.windowPage,
          openedAt,
          busy: () => !!state.controller || state.packageAction || state.bridge.hasActiveWork(),
          async readPackage() {
            if (state.nodeOutput || state.bridge.hasUnconfirmedNodeOutputCleanup()) return
            // C3.5 owns the live package-open observation.
            const read = state.packageStateRead ??= state.bridge.packageState(state.windowPage, false)
              .finally(() => { state.packageStateRead = undefined })
            const observation = await read
            if (observation?.open === false) return null
            if (observation?.open !== true) return
            const path = observation.path
            const prepared = session.metadata.workspacePreparation?.state?.package_ref
            const name = (prepared?.path === path ? prepared?.name : undefined) ?? path?.split("/").at(-1) ?? null
            return { name, path }
          },
          publish: windowSnapshot => send({ windowSnapshot }),
          signal: state.startupController.signal,
        })
      }
      return
    }
    if (message.operation === "close") {
      await close(message.input?.deadline)
      send({ id: message.id, result: { closed: true } }, true)
      return
    }
    if (state.closing) throw Error("LOGINOM_RUNTIME_CLOSING")
    // The contour closed around an open window. The Host closes it once the package in it is safe.
    if (message.operation === "restrictNetwork") {
      if (!validNetwork(message.input) || !state.browser) throw Error("LOGINOM_REQUEST_INVALID")
      const { restrictBrowser } = await import("../client/lib/browser-network.mjs")
      await restrictBrowser(state.browser, message.input)
      send({ id: message.id, result: true })
      return
    }
    if (state.packageView) {
      if (message.operation === "showWindow") {
        send({ id: message.id, result: await showBrowserWindow(state.windowPage, process.platform, state.startupController.signal) })
        return
      }
      const result = message.operation === "closePackageView" ? await state.packageView.close()
        : message.operation === "readPackageViewReview" ? await state.packageView.readReview(message.input) : undefined
      if (result === undefined) throw Error("LOGINOM_REQUEST_INVALID")
      send({ id: message.id, result })
      return
    }
    if (state.packageStorage) {
      if (message.operation !== "packageList" && message.operation !== "packageRead") throw Error("LOGINOM_REQUEST_INVALID")
      const result = await state.packageStorage[message.operation === "packageList" ? "list" : "read"](message.input)
      send({ id: message.id, result })
      return
    }
    if (!state.client) throw Error("LOGINOM_NOT_READY")
    if (message.operation === "packageAccess") {
      const { observePackages } = await import("./package-access.mjs")
      const page = state.windowPage
      const binding = { origin: state.owner.origin, pathname: state.owner.pathname, account: state.owner.account }
      const result = page ? await observePackages(page, binding, message.input?.packagePath) : null
      send({ id: message.id, result })
      return
    }
    // Shown at once, also while a tool runs: it reads nothing, owns no controller and leaves no trace.
    if (message.operation === "panel") {
      state.panel?.update(message.input)
      send({ id: message.id, result: Boolean(state.controller) || state.bridge.hasActiveWork() })
      return
    }
    if (message.operation === "showWindow") {
      const result = state.windowControl
        ? await showBrowserWindow(state.windowPage, process.platform, state.startupController.signal)
        : "no-window"
      send({ id: message.id, result })
      return
    }
    if (message.operation === "placeWindow") {
      if (!state.windowControl) {
        send({ id: message.id, result: "no-window" })
        return
      }
      if (state.windowPlacement === null) {
        send({ id: message.id, result: "moved" })
        return
      }
      if (state.placingWindow) {
        send({ id: message.id, result: "unchanged" })
        return
      }
      const placing = placeBrowserWindow(state.windowPage, message.input, {
        baseline: state.windowBaseline,
        confirmed: state.windowPlacement,
        attempted: state.windowAttempt,
        restoring: state.windowRestore,
        onBaseline: observed => { state.windowBaseline = observed },
        onAttempt: expected => { state.windowAttempt = expected },
        onRestore: transition => { state.windowRestore = transition },
        mayPlace: () => !state.controller && !state.bridge.hasActiveWork(),
        shutdown: state.startupController.signal,
      })
      state.placingWindow = placing
      try {
        const result = await placing
        if (result === "moved") state.windowPlacement = null
        else if (typeof result !== "string") state.windowPlacement = result
        if (state.windowPlacement !== undefined) {
          state.windowAttempt = undefined
          state.windowRestore = undefined
        }
        send({ id: message.id, result: typeof result === "string" ? result : "placed" })
      } finally {
        state.placingWindow = undefined
      }
      return
    }
    if (state.placingWindow && (message.operation === "call" || message.operation.startsWith("dashboard"))) {
      await state.placingWindow
      if (state.closing) throw Error("LOGINOM_RUNTIME_CLOSING")
    }
    if (message.operation === "packageCopy.rollback" || message.operation === "packageCopy.acceptPublication") {
      if (state.controller || state.nodeOutput || state.packageAction || state.packageReleased) throw Error("LOGINOM_CALL_BUSY")
      const { controller } = reserveBrowserCall()
      try {
        if (state.placingWindow) await state.placingWindow
        controller.signal.throwIfAborted()
        if (state.bridge.hasUnconfirmedNodeOutputCleanup() && !await state.bridge.recheckNodeOutputCleanup())
          throw Error("LOGINOM_NODE_OUTPUT_CLEANUP_UNCONFIRMED")
        const result = message.operation === "packageCopy.acceptPublication"
          ? await state.bridge.acceptPackageCopyPublication(message.input, controller.signal)
          : await state.bridge.rollbackPackageCopy(message.input, controller.signal)
        send({ id:message.id, result })
      } catch (error) {
        if (!(error instanceof PackageCopyError) || error.code !== "rollback_path_occupied") throw error
        send({ id:message.id, result:{ failure:{code:error.code, data:error.data} } })
      } finally {
        state.controller = undefined
      }
      return
    }
    if (message.operation === "packageCopy") {
      const { action, ...input } = message.input ?? {}
      if (!["save-version", "check-save", "undo-save", "replace-original", "restore-previous", "discard", "open", "review"].includes(action))
        throw Error("LOGINOM_REQUEST_INVALID")
      const revision = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
      if ((action === "save-version" && !(revision(input.revision) || typeof input.operationId === "string")) ||
          (["check-save", "discard"].includes(action) && !revision(input.revision)) ||
          (action === "check-save" && typeof input.copyPath !== "string") ||
          (["open", "review"].includes(action) && typeof input.path !== "string") ||
          (action === "replace-original" && typeof input.sourcePath !== "string") ||
          (input.fingerprint !== undefined && !revision(input.fingerprint)) ||
          ((action === "undo-save" || input.recordID !== undefined) && !revision(input.recordID)))
        throw Error("LOGINOM_REQUEST_INVALID")
      if (state.controller || state.nodeOutput || state.packageAction || state.packageReleased) throw Error("LOGINOM_CALL_BUSY")
      const controller = new AbortController()
      state.controller = controller
      try {
        if (state.placingWindow) await state.placingWindow
        if (controller.signal.aborted || state.closing) throw new PackageCopyError("not_applied")
        if (state.bridge.hasUnconfirmedNodeOutputCleanup() && !await state.bridge.recheckNodeOutputCleanup())
          throw new PackageCopyError("not_applied")
        let changedPath
        const output = await state.bridge.packageCopy(action, input, controller.signal, path => { changedPath = path })
        send({ id:message.id, result:{ output, ...(changedPath && { changedPath }) } })
      } catch (error) {
        send({ id:message.id, result:{ failure:error instanceof PackageCopyError
          ? {code:error.code, data:error.data} : {code:"state_check_required", data:{}} } })
      } finally {
        state.controller = undefined
      }
      return
    }
    if (message.operation === "write-outcome.prepare") {
      if ((state.controller && !state.schemaRead) || state.packageAction || state.packageReleased) throw Error("LOGINOM_CALL_BUSY")
      const { controller, schemaRead } = reserveBrowserCall()
      try {
        if (schemaRead) await schemaRead
        await yieldNodeOutput()
        controller.signal.throwIfAborted()
        const { writeIntent } = await import("../client/lib/write-outcome.mjs")
        const pair = message.input.packageArtifact
        const uploadPath = pair && state.session.artifactStore.getUploadGrant(pair.artifactID, pair.uploadGrantID).upload.destination
        const workspace = state.session.metadata.workspacePreparation?.state
        const intent = writeIntent(message.input, workspace, {
          owner: state.owner.attempt, uploadPath, knownOperation: state.bridge.knowsWriteOperation,
        })
        controller.signal.throwIfAborted()
        send({ id: message.id, result: intent })
      } finally {
        state.controller = undefined
      }
      return
    }
    if (message.operation === "write-outcome.readback") {
      const { savedCopyDigest, savedCopySnapshot } = await import("./saved-copy-readback.mjs")
      const { maxPackageBytes } = await import("./package-folder-path.mjs")
      const { controller, schemaRead } = reserveBrowserCall()
      const cancel = () => { void state.browser.close().catch(() => undefined) }
      controller.signal.addEventListener("abort", cancel, { once: true })
      try {
        await schemaRead
        controller.signal.throwIfAborted()
        const { packagePath, copy, snapshot } = message.input
        const read = snapshot === true ? savedCopySnapshot : savedCopyDigest
        const result = await read(state.browser, packagePath, {
          origin: state.owner.origin,
          username: state.owner.account,
          ...(snapshot ? {} : { limit: copy ? maxCopyPackageBytes : maxPackageBytes }),
          ...(copy || snapshot ? { pathname: state.owner.pathname } : {}),
          ...(copy && { copy }),
        })
        controller.signal.throwIfAborted()
        send({ id: message.id, result })
      } finally {
        controller.signal.removeEventListener("abort", cancel)
        state.controller = undefined
      }
      return
    }
    if (["dashboardRead", "dashboardPublish", "dashboardVersions", "dashboardDelete"].includes(message.operation)) {
      if (message.operation === "dashboardVersions" || message.operation === "dashboardDelete") {
        if (message.input?.generation !== state.owner.generation) throw Error("LOGINOM_GENERATION_UNAVAILABLE")
        if (message.input.origin !== state.owner.origin) throw Error("DASHBOARD_ORIGIN_MISMATCH")
      }
      if (state.controller || state.nodeOutput || state.packageAction || state.packageReleased) throw Error("LOGINOM_REQUEST_INVALID")
      const controller = new AbortController()
      state.controller = controller
      const cancellation = { close: undefined }
      const cancel = () => {
        cancellation.close ??= state.browser.close()
        void cancellation.close.catch(() => undefined)
      }
      controller.signal.addEventListener("abort", cancel, { once: true })
      try {
        if (state.bridge.hasUnconfirmedNodeOutputCleanup() && !await state.bridge.recheckNodeOutputCleanup())
          throw sampleCleanupUnconfirmed
        const result = await dashboardStorage(state.browser, message.input, message.operation, controller.signal)
        send({ id: message.id, result })
      } catch (error) {
        if (controller.signal.aborted && (message.operation === "dashboardRead" || message.operation === "dashboardVersions")) throw Error("DASHBOARD_CANCELLED")
        throw error
      } finally {
        controller.signal.removeEventListener("abort", cancel)
        await cancellation.close
        state.controller = undefined
      }
      return
    }
    if (message.operation === "packageSchema") {
      if (state.controller || state.nodeOutput || state.packageAction || state.packageReleased || state.bridge.hasUnconfirmedNodeOutputCleanup()) {
        send({ id: message.id, result: null })
        return
      }
      const controller = new AbortController()
      state.controller = controller
      try {
        state.schemaRead = state.bridge.packageSchema(state.windowPage, message.input, controller.signal).catch(() => null)
        const result = await state.schemaRead
        send({ id: message.id, result: controller.signal.aborted ? null : result })
      } finally {
        if (state.controller === controller) {
          state.controller = undefined
          state.schemaRead = undefined
        }
      }
      return
    }
    if (message.operation === "preparePackageQuit" || message.operation === "prepareSampleRetirement") {
      const sampleRetirement = message.operation === "prepareSampleRetirement"
      const refused = sampleRetirement ? "blocked" : false
      const page = state.windowPage
      const browser = state.browser
      const ownsAllPages = () => {
        const pages = browser.pages()
        return page.isClosed() ? pages.length === 0 : pages.length === 1 && pages.includes(page)
      }
      if (!page || !ownsAllPages() || state.controller || state.nodeOutput || state.packageAction
        || state.packageReleased || state.bridge.hasActiveWork() || state.bridge.hasUnsettledWork()) {
        send({ id: message.id, result: refused })
        return
      }
      const closeNewPage = (newPage) => { if (newPage !== page) void newPage.close().catch(() => undefined) }
      browser.on("page", closeNewPage)
      const lock = state.packageQuit = {
        attempt: message.input,
        page,
        closeNewPage,
        acquisition: Promise.resolve().then(async () => {
          if (page.isClosed()) return
          const session = await browser.newCDPSession(page)
          lock.session = session
          await session.send("Input.setIgnoreInputEvents", { ignore: true })
          lock.inputLocked = true
        }),
      }
      const ready = lock.acquisition.then(async () => {
        await state.packageStateRead
        const cleanupPending = state.bridge.hasUnconfirmedNodeOutputCleanup() && !await state.bridge.recheckNodeOutputCleanup()
        if (lock.cancelled) return refused
        if (sampleRetirement && !cleanupPending) return "released"
        if (!sampleRetirement && cleanupPending) return refused
        const snapshot = await state.bridge.packageState(page, false, true)
        const canClose = snapshot?.open === false || (!sampleRetirement && snapshot?.modified === false)
        if (lock.cancelled || !ownsAllPages() || (!page.isClosed() && lock.inputLocked !== true) || !canClose) return refused
        return sampleRetirement ? "ready" : true
      })
      send({ id: message.id, result: await ready.catch(() => refused) })
      return
    }
    if (message.operation === "releasePackageQuit") {
      const lock = state.packageQuit
      if (!lock || lock.attempt !== message.input || lock.releasing && !lock.page.isClosed()) {
        send({ id: message.id, result: !lock })
        return
      }
      lock.cancelled = true
      const clear = () => {
        state.browser.off("page", lock.closeNewPage)
        if (state.packageQuit === lock) state.packageQuit = undefined
        if (lock.session) void lock.session.detach().catch(() => undefined)
        return true
      }
      if (lock.page.isClosed()) {
        send({ id: message.id, result: clear() })
        return
      }
      let timeout
      let expired = false
      const deadline = new Promise((resolve) => {
        timeout = setTimeout(() => {
          expired = true
          resolve(false)
        }, 2500).unref()
      })
      const acknowledged = lock.acquisition.catch(() => undefined).then(async () => {
        if (expired || state.packageQuit !== lock) return false
        if (lock.session && !lock.page.isClosed()) {
          await lock.session.send("Input.setIgnoreInputEvents", { ignore: false })
        }
        return true
      }).catch(() => false)
      lock.releasing = Promise.race([acknowledged, deadline])
        .then((ok) => ok || lock.page.isClosed() ? clear() : false)
        .finally(() => {
          clearTimeout(timeout)
          lock.releasing = undefined
        })
      send({ id: message.id, result: await lock.releasing })
      return
    }
    if (message.operation === "packageState") {
      const busy = !!state.controller || !!state.nodeOutput || state.packageAction || state.bridge.hasUnconfirmedNodeOutputCleanup()
        || state.bridge.hasActiveWork() || state.bridge.hasUnsettledWork()
      if (busy || message.input?.inventory) {
        const result = await state.bridge.packageState(state.windowPage, busy, message.input?.inventory)
        const unfinished = !message.input?.inventory && (!!state.controller && !state.schemaRead || state.bridge.hasActiveWork() || state.bridge.hasUnsettledWork())
        send({ id: message.id, result: unfinished ? { ...result, unfinished } : result })
        return
      }
      const read = state.packageStateRead ??= state.bridge.packageState(state.windowPage, false)
        .finally(() => { state.packageStateRead = undefined })
      const result = await read
      if (result?.copy && (state.controller || state.bridge.hasActiveWork())) delete result.copy
      send({ id: message.id, result })
      return
    }
    if (message.operation === "packageAction") {
      const refused = { status: message.input.decision === "save" ? "not_attempted" : "blocked" }
      if (state.controller || state.nodeOutput || state.packageAction || state.packageReleased) {
        send({ id: message.id, result: refused })
        return
      }
      state.packageAction = true
      try {
        await state.packageStateRead
        if (state.bridge.hasUnconfirmedNodeOutputCleanup() && !await state.bridge.recheckNodeOutputCleanup()) {
          send({ id: message.id, result: refused })
          return
        }
        const result = await state.bridge.packageAction(state.windowPage, message.input)
        if (result.status === "closed") state.packageReleased = true
        send({ id: message.id, result })
      } finally {
        state.packageAction = false
      }
      return
    }
    // The person closes the window without saving. Signed out, Loginom frees the package at once, not after half an hour.
    if (message.operation === "signOut") {
      await state.windowPage?.evaluate(() => globalThis.bg?.app?.Application?.FInstance?.LogOut())
      send({ id: message.id, result: true })
      return
    }
    if (message.operation === "work") {
      send({
        id: message.id,
        result: {
          activeWork: state.bridge.hasActiveWork(),
          unsettledWork: state.bridge.hasUnsettledWork(),
          ...(state.bridge.hasReadCleanupPending() || state.bridge.hasUnconfirmedNodeOutputCleanup()
            ? { readCleanupPending: true } : {}),
          dispatching: state.controller !== undefined,
          busy: state.protectedOperation.snapshotForWork() ?? null,
        },
      })
      return
    }
    if (message.operation === "admitReference") {
      const reference = message.input?.reference
      if (!reference || reference.chat !== state.owner?.chat || reference.generation !== state.owner?.generation)
        throw Error("LOGINOM_INPUT_INVALID")
      const result = await state.session.artifactStore.admitReference(reference, {
        directory: state.uploadDirectory,
        overwrite: "reject",
      })
      send({ id: message.id, result })
      return
    }
    if (message.operation === "admit") {
      if (typeof message.input.userMessage !== "string" || !message.input.userMessage)
        throw Error("LOGINOM_INPUT_INVALID")
      const previous = state.inputs.get(message.input.userMessage)
      if (previous) {
        send({ id: message.id, result: previous })
        return
      }
      const result = await admitStartupArtifacts(state.session.artifactStore, message.input.files)
      state.inputs.set(message.input.userMessage, result)
      send({ id: message.id, result })
      return
    }
    if (message.operation === "artifactUploadTarget") {
      const { artifactId, grantId } = message.input
      try {
        send({ id: message.id, result: state.session.artifactStore.getUploadTarget(artifactId, grantId) })
      } catch (error) {
        if (error?.code !== "ARTIFACT_GRANT_NOT_FOUND") throw error
        throw Error("LOGINOM_UPLOAD_GRANT_NOT_FOUND")
      }
      return
    }
    if (message.operation === "list") {
      send({
        id: message.id,
        result: { ...(await state.client.listTools()), prepared: state.session.metadata.workspaceReady === true },
      })
      return
    }
    if (message.operation === "nodeOutput") {
      if (state.controller || state.nodeOutput || state.packageAction || state.packageReleased
        || state.bridge.hasUnconfirmedNodeOutputCleanup() || state.placingWindow || state.packageStateRead
        || state.protectedOperation.snapshot()?.active || message.input?.generation !== state.owner.generation) {
        send({ id: message.id, result: { sample: null } })
        return
      }
      const controller = new AbortController()
      const pending = Promise.resolve(state.bridge.readNodeOutput(message.input, controller.signal))
      state.nodeOutput = { controller, pending }
      try {
        const sample = await pending
        const result = state.bridge.hasUnconfirmedNodeOutputCleanup()
          ? { sample: null, readCleanupPending: true }
          : { sample: controller.signal.aborted || state.closing ? null : sample }
        send({ id: message.id, result })
      } finally {
        state.nodeOutput = undefined
      }
      return
    }
    if (message.operation === "interrupt") {
      state.bridge?.cancelArtifactDeliveries?.()
      state.controller?.abort()
      send({ id: message.id, result: { interrupted: true } })
      return
    }
    if (message.operation === "checkStepState") {
      if (message.input.owner !== undefined && message.input.owner !== state.owner.attempt) {
        send({ id: message.id, result: "owner_lost" })
        return
      }
      if (state.controller || state.nodeOutput || state.packageAction || state.packageReleased) {
        send({ id: message.id, result: { state: "busy", retryAvailable: false } })
        return
      }
      const controller = new AbortController()
      state.controller = controller
      try {
        if (state.bridge.hasUnconfirmedNodeOutputCleanup() && !await state.bridge.recheckNodeOutputCleanup()) {
          send({ id: message.id, result: { state: "busy", retryAvailable: false } })
          return
        }
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)])
        send({ id: message.id, result: await state.bridge.checkStepState(message.input.operationId, signal) })
      } finally {
        state.controller = undefined
      }
      return
    }
    if (message.operation === "inspectReviewingSave") {
      // The active call owns the controller and comparison card until it returns.
      const signal = state.controller?.signal
      const result = signal && !signal.aborted
        ? await state.bridge.inspectReviewingSave(message.input?.operationId, signal)
        : undefined
      send({ id: message.id, result: result ?? null })
      return
    }
    if (message.operation !== "call" || state.packageAction || state.packageReleased) throw Error("LOGINOM_REQUEST_INVALID")
    // An earlier call can outlive the time its caller waits. This one runs nothing.
    if (state.controller && !state.schemaRead) throw Error("LOGINOM_CALL_BUSY")
    if (message.input.packageArtifact !== undefined && message.input.name !== "dock_prepare")
      throw Error("LOGINOM_REQUEST_INVALID")
    const checkedCopy = message.input.checkedCopy
    if (checkedCopy !== undefined && (!checkedCopy || message.input.packageArtifact !== undefined ||
        !packageCopyPath(checkedCopy.path) || typeof checkedCopy.sha256 !== "string" ||
        checkedCopy.sha256.length !== 64 || !/^[a-f0-9]+$/.test(checkedCopy.sha256)))
      throw Error("LOGINOM_REQUEST_INVALID")
    const { controller, schemaRead } = reserveBrowserCall()
    state.updateWindow?.()
    const unsubscribeBusy = message.input.stepProgress === true
      ? state.protectedOperation.subscribe(busy => send({ id: message.id, progress: { busy } }))
      : undefined
    try {
      if (schemaRead) await schemaRead
      await yieldNodeOutput()
      controller.signal.throwIfAborted()
      // Allow the bounded owned read and cleanup to return before the outer IPC
      // deadlines. Other tools retain room for a 60-second dock_node_wait.
      const options = {
        signal: controller.signal,
        timeout: runtimeCallTimeout(message.input.name, message.input.arguments),
      }
      if (message.input.planReadExports === true) {
        const { name, arguments: args, approvedReadExports } = message.input
        if (!(name === "dock_node_read" && args?.execution === "execute" || name === "dock_node_apply" && args?.finish === "execute"))
          throw Error("LOGINOM_REQUEST_INVALID")
        send({ id: message.id, result: await state.bridge.planReadExports(name, args, approvedReadExports, controller.signal) })
        return
      }
      const snapshot = () => state.bridge.graphSnapshot(controller.signal).catch(() => null)
      const graphBefore = message.input.graphBefore === true ? await snapshot() : null
      controller.signal.throwIfAborted()
      if (graphBefore) send({ id: message.id, progress: { graphBefore } })
      const before = state.session.metadata.workspacePreparation
      const { name, arguments: args, packageArtifact, scanReceipt, writeReceipt, reportOwner } = message.input
      let dispatched = false
      const copyWriteID = writeReceipt?.owner === state.owner.attempt ? writeReceipt.copyWriteID : undefined
      // D41: paths held by running writes; a new agent copy chooses another name.
      const reservedCopyPaths = copyWriteID !== undefined && Array.isArray(writeReceipt.reservedCopyPaths)
        ? writeReceipt.reservedCopyPaths.filter((path) => typeof path === "string") : []
      const reply = await toolInvocation.run({ invocation: message.input.invocation, copyWriteID, reservedCopyPaths, keptResults: message.input.keptResults }, () => withStepProgress({
        name,
        signal: controller.signal,
        lastReply: () => state.lastLoginomReplyAt,
        send: message.input.stepProgress === true ? progress => send({ id: message.id, progress }) : undefined,
      }, () => state.bridge.trackedStep(name, args, continuation => {
        dispatched = true
        if (continuation) return state.bridge.resumeCheckedStep(args, continuation, {
          ...options, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(options.timeout)]),
        })
        if (packageArtifact !== undefined)
          return state.bridge.prepareLocalPackage(args, packageArtifact, {
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(options.timeout)]),
            onUploadVerified: message.input.stepProgress === true ? (proof) => {
              const reply = withUploadFeedFields(name, { structuredContent: { local_package_upload: proof } }, state.uploadReceiptScope)
              const upload = reply._meta?.loginomFields?.upload
              if (upload) send({ id: message.id, progress: { upload } })
            } : undefined,
          })
        if (checkedCopy && name === "dock_prepare") return state.bridge.prepareCheckedPackage(args, checkedCopy.sha256, options)
        const approvedReadExports = Array.isArray(message.input.approvedReadExports) ? message.input.approvedReadExports : undefined
        if (scanReceipt !== undefined) return state.bridge.applyWithScanReceipt(args, scanReceipt, { ...options, approvedReadExports })
        if (approvedReadExports && (name === "dock_node_read" || approvedReadExports.length))
          return state.bridge.callWithApprovedExports(name, args, approvedReadExports, options)
        return state.client.callTool({ name, arguments: args }, undefined, options)
      }, controller.signal, checkedCopy)))
      const result = withUploadFeedFields(name, reply, state.uploadReceiptScope)
      if (writeReceipt?.saveProof && writeReceipt.owner === state.owner.attempt) {
        const { recordSavedWriteProof } = await import("./saved-copy-readback.mjs")
        await recordSavedWriteProof(state.session.directory, writeReceipt, result,
          state.bridge.verifiedSavedCopyDigest(writeReceipt.operationID)).catch(() => undefined)
      }
      const preparation = state.session.metadata.workspacePreparation
      const prepared = preparation?.state
      const schemaRef = name === "dock_prepare" && !result.isError && preparation !== before
        && prepared?.status === "READY" && state.session.metadata.workspaceReady === true ? {
          source: "window", generation: state.owner.generation,
          document_id: prepared.document_id, workflow_id: prepared.workflow_ref.workflow_id,
        } : null
      const outputFiles = result._meta?.loginom && Array.isArray(result._meta.outputFiles)
        ? result._meta.outputFiles : await state.session.artifactStore.outputFiles(result.structuredContent)
      const pkg = state.session.metadata.workspacePreparation?.state?.package_ref
      const packagePath = message.input.name === "dock_prepare" && result.isError !== true
        && state.session.metadata.workspaceReady === true && pkg?.persisted === true && pkg.read_only === true
        ? pkg.path : undefined
      const writeVerdict = writeReceipt
        ? (await import("../client/lib/write-outcome.mjs")).writeReplyVerdict(result, name, args, !dispatched)
        : undefined
      const recoveryPending = state.bridge.hasUnsettledWork()
      const graphAfter = recoveryPending ? null : await snapshot()
      const node = name.startsWith("dock_node_")
        ? stepNode(result, graphAfter)
        : undefined
      send({
        id: message.id,
        result: {
          result: outputFiles.length || schemaRef || node ? { ...result, _meta: { ...result._meta,
            ...(outputFiles.length ? { outputFiles } : {}),
            ...(schemaRef || node ? { loginomFields: {
              ...result._meta?.loginomFields,
              ...(schemaRef ? { package_schema: schemaRef } : {}),
              ...(node ? { stepNode: node } : {}),
            } } : {}),
          } } : result,
          ...(typeof packagePath === "string" ? { packagePath } : {}),
          ...(name === "dock_prepare" ? { prepared: state.session.metadata.workspaceReady === true } : {}),
          ...(state.packageCopyReview && result.isError !== true ? { packageCopyReview: state.packageCopyReview } : {}),
          recoveryPending,
          ...(state.bridge.hasReadCleanupPending() ? { readCleanupPending: true } : {}),
          activeWork: state.bridge.hasActiveWork(),
          ...(state.bridge.workspaceLost?.() ? { workspaceLost: true } : {}),
          ...(graphAfter ? { graphAfter } : {}),
          ...(writeVerdict ? { writeVerdict } : {}),
          ...(reportOwner ? { writeOwner: state.owner.attempt } : {}),
        },
      })
    } finally {
      unsubscribeBusy?.()
      state.packageCopyReview = undefined
      state.controller = undefined
      state.updateWindow?.()
    }
  } catch (error) {
    if (message.operation === "start" && state.startupStateDir) {
      await appendFile(join(state.startupStateDir, "startup-failures.jsonl"), JSON.stringify({ version: 1,
        recorded_at: new Date().toISOString(), generation: state.owner.generation, chat: state.owner.chat,
        phase: state.startupPhase, elapsed_ms: Math.round(performance.now() - state.startupStarted),
        error: startupDiagnostic(error, [message.input?.connection?.apiKey, message.input?.connection?.password,
          message.input?.connection?.username]),
      }) + "\n", { mode: 0o600 }).catch(() => undefined)
    }
    if (message.operation === "start" && !state.startupDiagnostics.length)
      state.startupDiagnostics.push({ phase: "runtime.start", retry: false,
        error: startupDiagnostic(error, [message.input?.connection?.apiKey, message.input?.connection?.password,
          message.input?.connection?.username]) })
    if (message.operation === "start" && error?.cause?.login) {
      // Validation deletes its generations/chat profile. Retain only the
      // sanitized login failure at the private state root, outside that tree.
      await writeFile(join(message.input.stateDir, `login-failure-${randomUUID()}.json`), JSON.stringify({
        version: 1, recorded_at: new Date().toISOString(), code: error.message, ...error.cause.login,
      }) + "\n", { mode: 0o600, flag: "wx" }).catch(() => undefined)
    }
    if (message.operation === "start" && (error?.message === "LOGINOM_RUNTIME_CLEANUP_FAILED"
        || (state.viewingPackage || message.input?.packageInspect === true) && error?.message === "LOGINOM_LOGOUT_UNCONFIRMED"))
      state.startupCleanupFailed = true
    const code = error === sampleCleanupUnconfirmed ? error.message
      : error?.message !== sampleCleanupUnconfirmed.message && /^(?:LOGINOM|DASHBOARD)_[A-Z_]+$/.test(error?.message ?? "")
        ? error.message : "LOGINOM_RUNTIME_FAILED"
    send({ id: message.id, ...(artifactFailure(error) ?? { error: code }),
      ...(message.operation === "close" && code === "LOGINOM_RUNTIME_CLEANUP_FAILED" && error.audit_error
        ? { audit_error: error.audit_error } : {}),
      ...(message.operation === "start" ? { startupDiagnostics: state.startupDiagnostics.splice(0) } : {}) },
    message.operation === "close" && code !== "LOGINOM_PACKAGE_VIEW_CLOSE_BLOCKED")
    if (message.operation === "start") {
      // Clean up immediately, but keep IPC until the owner requests an acknowledged close.
      // close() retains a rejection so that the later close request reports cleanup failure.
      setImmediate(() => {
        void close().catch(() => undefined)
      })
    }
  }
}
