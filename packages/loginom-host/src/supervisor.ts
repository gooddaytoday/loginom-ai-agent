import childProcess from "node:child_process"
import { randomUUID } from "node:crypto"
import { appendFile, mkdir, rename, rm, writeFile } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import { beforeCleanupDeadline, prepareWindowsBrowserProfile, retireClosedBrowserProfile, retirePickerProfile } from "./browser-profile"
import { hostError, hostException } from "./errors"
import { runtimeNoProxyKey } from "./system-proxy/environment"
import { startupDiagnostic } from "../../loginom-runtime/client/lib/catalog.mjs"
import { packageViewStartupTimeout, runtimeExitTimeout, shortLoginShutdownTimeout } from "../../loginom-runtime/src/short-login-timeouts.mjs"
import { publishValidationPhases } from "../../loginom-runtime/src/validation-phases.mjs"
import { recordLocalDiagnostics } from "../../loginom-runtime/client/lib/local-diagnostics.mjs"
import type { WindowBounds } from "./browser-window"
import type { UploadInput } from "./package-upload"

export type Launch = {
  node: string
  entry: string
  resources: string
  stateDir: string
  startupLogDir?: string
  closeDiagnosticsDir?: string
  generation: number
  chat: string
  connection: { apiKey: string; password: string; url: string; username: string }
  actionManifestUri?: string
  actionManifestSha256?: string
  validation?: boolean
  packageFolder?: string
  packageScan?: boolean
  packageQuery?: string
  packageUpload?: UploadInput
  packagePath?: string
  packageView?: string
  packageDownload?: true
  // Host-owned HTTP cache only; browser profiles and authentication remain fresh.
  validationHttpCache?: boolean
  validationLogout?: boolean
  headless?: boolean
  desktopWindow?: boolean
  windowBounds?: WindowBounds
  environment?: NodeJS.ProcessEnv
  // Acceptance-only: exact saved package path the runtime closes and logs out of during
  // its own shutdown (bridge acceptanceCleanupPackage). Product code never sets it.
  acceptanceCleanupPackage?: string
  // Private owner policy. The runtime derives the path from its confirmed Save.
  closeSavedPackageOnShutdown?: boolean
  // Private launcher capability for temporary browser recovery tools.
  browserRecovery?: boolean
  startupDeadline?: number
  resourceManifestHash?: string
  resourceCachePath?: string
  resourceCacheVersion?: string
}

const guardedCloseTimeout = 45_000
const closeReplyAllowance = 3_000

type ProcessLaunch = Pick<Launch, "node" | "entry" | "stateDir" | "startupLogDir" | "closeDiagnosticsDir" | "generation" | "environment"> & {
  diagnosticSecrets?: string[]
  validationChat?: string
}
export type KnowledgeLaunch = ProcessLaunch & { helpRoot: string }

export class RuntimeStartupError extends Error {
  static cancelledBeforeSpawn(signal: AbortSignal) {
    return new RuntimeStartupError(signal.reason, true, true)
  }

  constructor(
    cause: unknown,
    readonly cleanupConfirmed: boolean,
    readonly cancelled = false,
  ) {
    super(cause instanceof Error ? cause.message : "LOGINOM_RUNTIME_FAILED", { cause })
    this.name = "RuntimeStartupError"
  }
}

function closeAuditError(value: unknown) {
  if (!value || typeof value !== "object" || !("code" in value)) return undefined
  const code = value.code
  if (code === "ARTIFACT_DELIVERY_AUDIT_WRITE_FAILED") {
    const phase = "phase" in value ? value.phase : undefined
    if (phase === "transfer_completed" || phase === "verification_completed" || phase === "artifact_delivery_completed")
      return { code, phase }
  }
  if (code === "ARTIFACT_DELIVERY_AUDIT_DEADLINE" || code === "CLEANUP_AUDIT_DEADLINE" || code === "CLEANUP_AUDIT_WRITE_FAILED")
    return { code }
  return undefined
}

export function runtimeEnvironment(environment: NodeJS.ProcessEnv, platform = process.platform) {
  const env: NodeJS.ProcessEnv = {}
  const keys = [
    "HOME",
    "USERPROFILE",
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "WINDIR",
    "PROGRAMDATA",
    "APPDATA",
    "LOCALAPPDATA",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "NODE_EXTRA_CA_CERTS",
    "NODE_USE_SYSTEM_CA",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
    "NODE_USE_ENV_PROXY",
    "LOGINOM_AI_AGENT_ACCEPTANCE_VIEWPORT",
  ]
  const runtimeNoProxy = environment[runtimeNoProxyKey]
  const runtimeProxy = () => {
    if (!runtimeNoProxy) return env
    let marker: unknown
    try {
      marker = JSON.parse(runtimeNoProxy)
    } catch {
      return env
    }
    if (!Array.isArray(marker) || marker.length !== 4) return env
    const [http, https, systemBypass, userBypass] = marker
    if (typeof http !== "string" || typeof https !== "string" || typeof systemBypass !== "string" || typeof userBypass !== "string") return env
    let removed = false
    for (const [key, value] of Object.entries(env)) {
      const name = key.toUpperCase()
      if ((name === "HTTP_PROXY" && value === http) || (name === "HTTPS_PROXY" && value === https)) {
        delete env[key]
        removed = true
      }
    }
    if (!removed) return env
    for (const key of ["NO_PROXY", "no_proxy"]) if (env[key] === systemBypass) env[key] = userBypass
    if (env.NODE_USE_ENV_PROXY === "1" && !["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"].some((key) => env[key]))
      delete env.NODE_USE_ENV_PROXY
    return env
  }
  if (platform === "linux")
    keys.push(
      "DISPLAY",
      "XAUTHORITY",
      "XDG_RUNTIME_DIR",
      "WAYLAND_DISPLAY",
      "XDG_SESSION_TYPE",
      "XDG_CURRENT_DESKTOP",
      "DBUS_SESSION_BUS_ADDRESS",
      "XDG_CONFIG_HOME",
    )
  if (platform === "win32") {
    const allowed = new Set(keys.map((key) => key.toUpperCase()))
    // Match Windows case-insensitive names, including plain IPC/environment
    // objects. Emit one spelling per key; sorted precedence matches Node spawn.
    Object.keys(environment)
      .sort()
      .forEach((key) => {
        const name = key.toUpperCase()
        if (allowed.has(name) && environment[key] && !(name in env)) env[name] = environment[key]
      })
    return runtimeProxy()
  }
  keys.forEach((key) => {
    if (environment[key]) env[key] = environment[key]
  })
  return runtimeProxy()
}

// One browser child per generation/chat; knowledge has one child per generation.
// Both use the same private transport and acknowledged cleanup contract.
export async function supervise(input: Launch, signal?: AbortSignal, onWindow?: (value: unknown) => void) {
  if (!isAbsolute(input.resources)) throw new Error("LOGINOM_ABSOLUTE_PATH_REQUIRED")
  const picker = input.packageFolder !== undefined || input.packageScan === true
  if ((picker || input.validation) && (!Number.isSafeInteger(input.generation) || input.generation < 1 || !/^[a-zA-Z0-9_-]{1,160}$/.test(input.chat)))
    throw Error("LOGINOM_START_INVALID")
  const pickerProfiles = picker ? [join(input.stateDir, "generations", String(input.generation), "chats", input.chat)] : []
  // Browser validation follows the separate local Help check in Host.
  const runtime = await superviseProcess(
    { ...input, validationChat: input.validation ? input.chat : undefined,
      diagnosticSecrets: [input.connection.apiKey, input.connection.password, input.connection.username] },
    { ...input, environment: undefined, closeDiagnosticsDir: undefined, protocol: 1,
      ...(input.validation ? { validationJournalByHost: true } : {}), ...(onWindow ? { observeWindow: true } : {}) },
    Math.max(0, Math.min(input.packageView ? packageViewStartupTimeout : input.validation ? 210_000 : 120_000,
      (input.startupDeadline ?? Infinity) - Date.now())),
    signal,
    // Both short sessions may have already submitted a login when cancelled.
    picker || input.validationLogout ? shortLoginShutdownTimeout - runtimeExitTimeout
      : input.closeSavedPackageOnShutdown === true || input.acceptanceCleanupPackage || input.packageView ? guardedCloseTimeout : 15_000,
    pickerProfiles,
    onWindow,
    process.platform === "win32",
  )
  const ready = runtime.ready
  if (
    input.packageScan === true
      ? !("packageScan" in ready) || ready.packageScan !== true
      : input.packageFolder !== undefined
        ? !((input.packagePath ? "packageBytes" : input.packageUpload ? "uploaded" : "listings") in ready)
        : input.validation
          ? !("checked" in ready) || ready.checked !== true
          : !("ready" in ready) || ready.ready !== true || !("chat" in ready) || ready.chat !== input.chat
  ) {
    const cleanupConfirmed = await runtime.close().then(
      () => true,
      () => false,
    )
    throw new RuntimeStartupError(new Error("LOGINOM_HANDSHAKE_INVALID"), cleanupConfirmed)
  }
  return runtime
}

export async function superviseKnowledge(input: KnowledgeLaunch, signal?: AbortSignal) {
  if (!isAbsolute(input.helpRoot)) throw new Error("LOGINOM_ABSOLUTE_PATH_REQUIRED")
  const runtime = await superviseProcess(
    input,
    {
      protocol: 1,
      generation: input.generation,
      helpRoot: input.helpRoot,
    },
    120_000,
    signal,
  )
  const ready = runtime.ready
  if (!("started" in ready) || ready.started !== true) {
    const cleanupConfirmed = await runtime.close().then(
      () => true,
      () => false,
    )
    throw new RuntimeStartupError(new Error("LOGINOM_HANDSHAKE_INVALID"), cleanupConfirmed)
  }
  return { ...runtime, ready }
}

async function superviseProcess(
  input: ProcessLaunch,
  start: object,
  timeout = 120_000,
  signal?: AbortSignal,
  closeTimeout = 5000,
  pickerProfiles: readonly string[] = [],
  onWindow?: (value: unknown) => void,
  ownsBrowserProfile = false,
) {
  const startupDeadline = performance.now() + timeout
  if (signal?.aborted) throw RuntimeStartupError.cancelledBeforeSpawn(signal)
  if (![input.node, input.entry, input.stateDir].every(isAbsolute)) throw new Error("LOGINOM_ABSOLUTE_PATH_REQUIRED")
  await mkdir(input.stateDir, { recursive: true, mode: 0o700 })
  const startupFailures = join(input.startupLogDir ?? input.stateDir, "startup-failures.jsonl")
  const diagnosticsDir = input.closeDiagnosticsDir && isAbsolute(input.closeDiagnosticsDir) ? input.closeDiagnosticsDir : undefined
  const attemptId = randomUUID()
  const attemptPath = diagnosticsDir && join(diagnosticsDir, `runtime-attempt-${attemptId}`)
  if (attemptPath) {
    // Register the attempt before spawning so a failed ACK write cannot erase it from acceptance.
    await writeFile(attemptPath + ".expected", "", { mode: 0o600, flag: "wx" })
      .catch((cause: unknown) => {
        throw new RuntimeStartupError(new Error("LOGINOM_RUNTIME_FAILED", { cause }), true)
      })
  }
  if (signal?.aborted) {
    // Leave the attempt pending if the cancellation marker could not be recorded.
    if (attemptPath) await rename(attemptPath + ".expected", attemptPath + ".cancelled-before-spawn").catch(() => undefined)
    throw RuntimeStartupError.cancelledBeforeSpawn(signal)
  }
  const environment = runtimeEnvironment(input.environment ?? process.env)
  const browserProfile = ownsBrowserProfile
    ? await prepareWindowsBrowserProfile(environment, input.stateDir, startupDeadline, signal).catch((cause: unknown) => {
        throw new RuntimeStartupError(new Error("LOGINOM_RUNTIME_FAILED", { cause }), true)
      })
    : undefined
  if (ownsBrowserProfile && !browserProfile) {
    if (attemptPath) void rename(attemptPath + ".expected", attemptPath + ".cancelled-before-spawn").catch(() => undefined)
    if (signal?.aborted) throw RuntimeStartupError.cancelledBeforeSpawn(signal)
    throw new RuntimeStartupError(new Error("LOGINOM_RUNTIME_TIMEOUT"), true)
  }
  const child = childProcess.fork(input.entry, [], {
    execPath: input.node,
    execArgv: ["--use-system-ca"],
    cwd: input.stateDir,
    env: environment,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  })
  const pending = new Map<
    string,
    { operation: string; resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout>; progress?(value: unknown): void }
  >()
  const startupFailure: { value?: ReturnType<typeof knowledgeStartupFailure> } = {}
  let validationChecked = false
  let runtimeSessionId: string | undefined
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }))
    child.on("error", () => {
      // An IPC or kill error after spawn does not prove the worker exited.
      if (child.pid === undefined) resolve({ code: 1, signal: null })
    })
  })
  function fail() {
    pending.forEach((request) => {
      clearTimeout(request.timer)
      request.reject(new Error("LOGINOM_RUNTIME_DISCONNECTED"))
    })
    pending.clear()
  }
  child.on("disconnect", fail)
  child.on("exit", fail)
  child.on("error", fail)
  child.on("message", async (message) => {
    if (!message || typeof message !== "object") return
    if ("windowSnapshot" in message) {
      onWindow?.(message.windowSnapshot)
      return
    }
    if (!("id" in message) || typeof message.id !== "string") return
    const request = pending.get(message.id)
    if (!request) return
    if ("progress" in message) {
      request.progress?.(message.progress)
      return
    }
    pending.delete(message.id)
    clearTimeout(request.timer)
    // Setup may close an admitted knowledge child while its background catalog
    // is still loading. That acknowledged owner cancellation is not a failed start.
    if ("startupDiagnostics" in message && Array.isArray(message.startupDiagnostics)
      && !(closing.promise && "error" in message && message.error === "LOGINOM_KNOWLEDGE_CLOSED")) {
      const events = message.startupDiagnostics.slice(0, 2).flatMap((item: unknown) => {
        if (!item || typeof item !== "object" || !("error" in item)) return []
        return [{ event: "runtime.startup_failure", generation: input.generation, pid: child.pid,
          phase: "phase" in item && typeof item.phase === "string"
            && ["initialize", "listTools", "manifest.read", "knowledge.catalog", "runtime.start"].includes(item.phase)
            ? item.phase : "runtime.start", retry: "retry" in item && item.retry === true,
          error: startupDiagnostic(item.error, input.diagnosticSecrets) }]
      })
      if (events.length) await Promise.allSettled([
        appendFile(startupFailures, events.map((event) =>
          JSON.stringify({ version: 1, recorded_at: new Date().toISOString(), ...event }) + "\n").join(""), { mode: 0o600 }),
        recordLocalDiagnostics(input.stateDir, "startup", events),
      ])
    }
    if ("error" in message) {
      startupFailure.value ??= knowledgeStartupFailure("startupFailure" in message ? message.startupFailure : undefined)
      if (request.operation === "close" && message.error === "LOGINOM_RUNTIME_CLEANUP_FAILED" && "audit_error" in message)
        closing.auditError = closeAuditError(message.audit_error)
      request.reject(
        hostError(message) !== "LOGINOM_HOST_REQUEST_FAILED"
          ? hostException(message)
          : new Error(
              typeof message.error === "string" && /^LOGINOM_[A-Z_]+$/.test(message.error)
                ? message.error
                : "LOGINOM_RUNTIME_FAILED",
            ),
      )
      return
    }
    request.resolve("result" in message ? message.result : undefined)
  })
  function request(operation: string, value?: unknown, timeout = 120_000, progress?: (value: unknown) => void) {
    if (!child.connected) return Promise.reject(new Error("LOGINOM_RUNTIME_DISCONNECTED"))
    const id = randomUUID()
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error("LOGINOM_RUNTIME_TIMEOUT"))
      }, timeout)
      pending.set(id, { operation, resolve, reject, timer, progress })
      child.send({ id, operation, input: value }, (error) => {
        if (error) fail()
      })
    })
  }
  const closing: { promise?: Promise<void>; auditError?: ReturnType<typeof closeAuditError> } = {}
  function close() {
    if (closing.promise) return closing.promise
    closing.promise = (async () => {
      const started = new Date().toISOString()
      const guardedClose = closeTimeout === guardedCloseTimeout
      let closeTimer: ReturnType<typeof setTimeout> | undefined
      const expired = guardedClose ? new Promise<undefined>((resolve) => {
        closeTimer = setTimeout(() => resolve(undefined), closeTimeout)
      }) : undefined
      // The audit leaves time for reply and exit. Both stay eligible through the shared cutoff.
      const deadline = Date.now() + closeTimeout - (guardedClose ? closeReplyAllowance : 0)
      const received = request("close", { deadline }, closeTimeout)
        .then((result) => ({ result, error: null }), (error: unknown) => ({ result: undefined,
          error: error instanceof Error && ["LOGINOM_RUNTIME_TIMEOUT", "LOGINOM_RUNTIME_DISCONNECTED",
            "LOGINOM_RUNTIME_CLEANUP_FAILED", "LOGINOM_PACKAGE_VIEW_CLOSE_BLOCKED"].includes(error.message) ? error.message : "LOGINOM_RUNTIME_FAILED" }))
      const response = (expired ? await Promise.race([received, expired]) : await received)
        ?? { result: undefined, error: "LOGINOM_RUNTIME_TIMEOUT" }
      if (response.error === "LOGINOM_PACKAGE_VIEW_CLOSE_BLOCKED") {
        clearTimeout(closeTimer)
        closing.promise = undefined
        throw Error(response.error)
      }
      const reply = response.result
      const kill = () => { if (!child.killed) child.kill("SIGKILL") }
      try {
        // Windows shares one local cleanup budget between actual exit, profile
        // verification and removal.
        const cleanupDeadline = browserProfile ? performance.now() + runtimeExitTimeout : undefined
        const waitForExit = () => expired ? Promise.race([exited, expired]) : exited
        // Preserve the Runtime's 3 s exit fallback and leave time to confirm a forced exit.
        const exitGrace = cleanupDeadline === undefined ? runtimeExitTimeout
          : response.error === "LOGINOM_RUNTIME_TIMEOUT" ? closeReplyAllowance : runtimeExitTimeout - 500
        const gracefulExit = expired && cleanupDeadline === undefined ? await waitForExit()
          : await beforeCleanupDeadline(performance.now() + exitGrace, waitForExit)
        if (!gracefulExit) kill()
        const exit = gracefulExit ?? (cleanupDeadline !== undefined
          ? await beforeCleanupDeadline(cleanupDeadline, () => exited)
          : expired ? undefined : await beforeCleanupDeadline(performance.now() + runtimeExitTimeout, () => exited))
        const publishValidation = async () => {
          if (exit && input.validationChat)
            await publishValidationPhases(input.startupLogDir ?? input.stateDir, input.validationChat, validationChecked)
        }
        const [profiles, retired] = await Promise.all([
          cleanupDeadline === undefined
            ? Promise.allSettled(pickerProfiles.map((path) =>
                rm(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })))
                .then((results) => results.map((result) => result.status === "fulfilled"))
            : exit ? Promise.all(pickerProfiles.map((path) => retirePickerProfile(path, cleanupDeadline))) : [],
          browserProfile && cleanupDeadline !== undefined
            ? exit ? retireClosedBrowserProfile(browserProfile, input.stateDir, attemptId, cleanupDeadline) : undefined
            : true,
        ])
        const cleanupTimedOut = cleanupDeadline !== undefined &&
          (retired === undefined || profiles.some((removed) => removed === undefined))
        if (cleanupDeadline === undefined) await publishValidation()
        else await beforeCleanupDeadline(cleanupDeadline, publishValidation)
        // Private transport evidence, not a cleanup receipt. Never include the
        // remote reply or exception text; they may contain sensitive values.
        const path = join(diagnosticsDir ?? input.stateDir, `runtime-close-${child.pid}-${attemptId}.json`)
        const temporary = path + ".tmp"
        const diagnostic = writeFile(temporary, JSON.stringify({
          version: 1, pid: child.pid, started_at: started, completed_at: new Date().toISOString(),
          ...(diagnosticsDir ? { attempt_id: attemptId, session_id: runtimeSessionId } : {}),
          request_error: response.error,
          ...(closing.auditError ? { audit_error: closing.auditError } : {}),
          closed_ack: !!reply && typeof reply === "object" && "closed" in reply && reply.closed === true,
          exit_code: exit?.code ?? null, exit_signal: exit?.signal ?? null,
          ...(cleanupTimedOut ? { cleanup_timeout: true } : {}),
          ...(startupFailure.value ? { startup_failure: startupFailure.value } : {}),
        }) + "\n", { mode: 0o600, flag: "wx" })
          .then(() => rename(temporary, path))
          .catch(() => rm(temporary, { force: true }).catch(() => undefined))
        if (cleanupDeadline === undefined) await (expired ? Promise.race([diagnostic, expired]) : diagnostic)
        else await beforeCleanupDeadline(cleanupDeadline, () => diagnostic)
        if (
          retired !== true ||
          profiles.some((removed) => removed !== true) ||
          !reply ||
          typeof reply !== "object" ||
          !("closed" in reply) ||
          reply.closed !== true ||
          !gracefulExit ||
          gracefulExit.code !== 0 ||
          gracefulExit.signal
        )
          throw Object.assign(new Error("LOGINOM_RUNTIME_CLEANUP_FAILED"), closing.auditError
            ? { code: "LOGINOM_RUNTIME_CLEANUP_FAILED", audit_error: closing.auditError } : {})
      } finally {
        clearTimeout(closeTimer)
      }
    })()
    return closing.promise
  }
  const cancel = () => {
    void close().catch(() => undefined)
  }
  signal?.addEventListener("abort", cancel, { once: true })
  const started = performance.now()
  try {
    signal?.throwIfAborted()
    const startTimeout = browserProfile ? Math.max(1, Math.ceil(startupDeadline - performance.now())) : timeout
    const ready = await request("start", browserProfile ? { ...start, windowsBrowserProfile: browserProfile.path } : start, startTimeout)
    signal?.throwIfAborted()
    if (
      !ready ||
      typeof ready !== "object" ||
      !("protocol" in ready) ||
      ready.protocol !== 1 ||
      !("generation" in ready) ||
      ready.generation !== input.generation
    ) {
      throw new Error("LOGINOM_HANDSHAKE_INVALID")
    }
    validationChecked = "checked" in ready && ready.checked === true
    // Managed Runtime uses this UUID in its own cleanup receipt.
    if (diagnosticsDir && "runtimeSessionId" in ready && typeof ready.runtimeSessionId === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(ready.runtimeSessionId)) {
      runtimeSessionId = ready.runtimeSessionId
    }
    return { ready, request, close, exited }
  } catch (cause) {
    await appendFile(startupFailures, JSON.stringify({ version: 1,
      recorded_at: new Date().toISOString(), phase: "runtime.start", generation: input.generation, pid: child.pid,
      elapsed_ms: Math.round(performance.now() - started), error: startupDiagnostic(cause, input.diagnosticSecrets),
    }) + "\n", { mode: 0o600 }).catch(() => undefined)
    const cleanupConfirmed = await close().then(
      () => true,
      () => false,
    )
    // A closed worker does not certify server logout.
    const logoutUnconfirmed = pickerProfiles.length > 0 && cause instanceof Error && cause.message === "LOGINOM_LOGOUT_UNCONFIRMED"
    const cancelled = signal?.aborted === true && !logoutUnconfirmed
    throw new RuntimeStartupError(cancelled && cleanupConfirmed ? signal.reason : cause, cleanupConfirmed, cancelled)
  } finally {
    signal?.removeEventListener("abort", cancel)
  }
}

function knowledgeStartupFailure(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const codes = ["EAI_AGAIN", "ENOTFOUND", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH",
    "ENETDOWN", "EPIPE", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET",
    "ERR_TLS_CERT_ALTNAME_INVALID", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "CERT_HAS_EXPIRED", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "ERR_TLS_HANDSHAKE_TIMEOUT", "ERR_SSL_WRONG_VERSION_NUMBER",
    "ERR_SSL_TLSV1_ALERT_UNKNOWN_CA", "ABORT_ERR"]
  if (Object.keys(record).some(key => !["stage", "error_class", "code", "cause_codes", "aborted", "timeout", "elapsed_ms"].includes(key))
    || typeof record.stage !== "string" || !["connect_initialize", "catalog"].includes(record.stage)
    || typeof record.error_class !== "string" || !["Error", "TypeError", "RangeError", "SyntaxError", "AbortError", "TimeoutError", "AggregateError", "McpError",
      "SseError", "StreamableHTTPError", "Unknown"].includes(record.error_class)
    || !(record.code === null || typeof record.code === "number" && Number.isSafeInteger(record.code) && record.code >= -32768 && record.code <= 599)
    || !Array.isArray(record.cause_codes) || record.cause_codes.length > 16
    || !record.cause_codes.every(code => typeof code === "string" && codes.includes(code))
    || typeof record.aborted !== "boolean" || typeof record.timeout !== "boolean"
    || typeof record.elapsed_ms !== "number" || !Number.isSafeInteger(record.elapsed_ms) || record.elapsed_ms < 0) return undefined
  return { stage: record.stage, error_class: record.error_class, code: record.code, cause_codes: record.cause_codes,
    aborted: record.aborted, timeout: record.timeout, elapsed_ms: record.elapsed_ms }
}
