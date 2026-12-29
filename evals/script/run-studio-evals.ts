#!/usr/bin/env bun
import os from "node:os"
import path from "node:path"
import { constants } from "node:fs"
import { appendFile, chmod, cp, lstat, mkdir, mkdtemp, open, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises"
import { loadTasks, type Task } from "../src/task"
import { assertNoDebuggers, sandboxCommand, SandboxFailure } from "../src/sandbox"

export const DEFAULT_PORT = 18610
export const PORT_MIN = 18610
export const PORT_MAX = 18649
export const DEFAULT_TIMEOUT_SEC = 600

const evalsRoot = path.resolve(import.meta.dir, "..")
const repoRoot = path.resolve(evalsRoot, "..")
const defaultTasksDir = path.join(evalsRoot, "tasks", "studio-functions")
const defaultStandScript = path.join(evalsRoot, "script", "studio-stand-ephemeral.py")
const defaultWrapperScript = path.join(repoRoot, "scripts", "studio-capabilities", "run-cli-attempt.sh")
const defaultRunnerScript = import.meta.path

const droppedEnvPattern = /^(?:LOGINOM_|EVAL_|JUDGE_|MULTICA_|OPENAI_API_KEY$|CODEX_API_KEY$|ANTHROPIC_API_KEY$|GEMINI_API_KEY$)/i
const allowedProxyKeys = new Set(["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy", "NODE_USE_ENV_PROXY"])
const allowedRuntimeKeys = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TZ",
  "TMPDIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE",
  "PLAYWRIGHT_BROWSERS_PATH", "DISPLAY", "XAUTHORITY",
])

export type CliOptions = {
  attemptWorker: boolean
  dryRun: boolean
  taskIds?: string[]
  tasksDir: string
  cliBin?: string
  model: string
  variant: string
  authFile?: string
  port: number
  outDir: string
  timeoutSec?: number
  gnclientIni?: string
  serverImage?: string
  httpImage?: string
}

export type ExecResult = { exitCode: number; stdout: string; stderr: string; cleanupUnconfirmed?: boolean }
type ExecOptions = { env?: Record<string, string>; cwd?: string; stdin?: string; signal?: AbortSignal }
export type ExecFn = (cmd: string[], opts: ExecOptions) => Promise<ExecResult>

export type TaskSummary = {
  task_id: string
  run_id: string
  verdict: "PASS" | "FAIL" | "DRY_RUN" | "ERROR"
  exit_code: number
  duration_ms: number
  save_count?: number
  lgp_unchanged?: boolean
  provider_errors?: string[]
  failures?: string[]
  teardown_ok: boolean
  error?: string
  oracle_report_path?: string
}

export function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    attemptWorker: false,
    dryRun: false,
    tasksDir: defaultTasksDir,
    model: "openai/gpt-6-astra",
    variant: "medium",
    port: DEFAULT_PORT,
    outDir: path.join(evalsRoot, "results", "studio-evals"),
    gnclientIni: process.env.STUDIO_EPHEMERAL_GNCLIENT_INI ? path.resolve(process.env.STUDIO_EPHEMERAL_GNCLIENT_INI) : undefined,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === "--attempt-worker") {
      options.attemptWorker = true
      continue
    }
    if (arg === "--dry-run") {
      options.dryRun = true
      continue
    }
    const next = argv[i + 1]
    if (next === undefined) throw new Error(`Missing value for ${arg}`)
    if (arg === "--tasks") {
      options.taskIds = next.split(",").map((s) => s.trim()).filter(Boolean)
    } else if (arg === "--tasks-dir") {
      options.tasksDir = path.resolve(next)
    } else if (arg === "--cli-bin") {
      options.cliBin = path.resolve(next)
    } else if (arg === "--model") {
      options.model = next
    } else if (arg === "--variant") {
      options.variant = next
    } else if (arg === "--auth-file") {
      options.authFile = path.resolve(next)
    } else if (arg === "--port") {
      const parsed = Number(next)
      if (!Number.isInteger(parsed) || parsed < PORT_MIN || parsed > PORT_MAX)
        throw new Error(`Port must be an integer in ${PORT_MIN}..${PORT_MAX}, got ${next}`)
      options.port = parsed
    } else if (arg === "--out-dir") {
      options.outDir = path.resolve(next)
    } else if (arg === "--timeout-sec") {
      const parsed = Number(next)
      if (!Number.isInteger(parsed) || parsed < 10 || parsed > 7200)
        throw new Error(`timeout-sec must be an integer in 10..7200, got ${next}`)
      options.timeoutSec = parsed
    } else if (arg === "--gnclient-ini") {
      options.gnclientIni = path.resolve(next)
    } else if (arg === "--server-image") {
      options.serverImage = next
    } else if (arg === "--http-image") {
      options.httpImage = next
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
    i += 1
  }
  if (!options.attemptWorker && !options.dryRun && !options.cliBin)
    throw new Error("--cli-bin is required unless --dry-run is set")
  if (!options.attemptWorker && !options.dryRun && !options.authFile)
    throw new Error("--auth-file is required unless --dry-run is set")
  return options
}

export function buildAttemptEnv(sourceEnv: Record<string, string | undefined>, overrides: Record<string, string> = {}) {
  const clean: Record<string, string> = {}
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue
    if (droppedEnvPattern.test(key)) continue
    if (allowedRuntimeKeys.has(key) || allowedProxyKeys.has(key)) clean[key] = value
  }
  if (Object.entries(clean).some(([key, value]) => /^(?:https?_proxy|all_proxy)$/i.test(key) && value !== "")) {
    clean.NODE_USE_ENV_PROXY = "1"
  }
  clean.LOGINOM_AI_AGENT_PURE = "1"
  clean.LOGINOM_AI_AGENT_DISABLE_PROJECT_CONFIG = "1"
  clean.LOGINOM_AI_AGENT_DISABLE_CLAUDE_CODE_PROMPT = "1"
  return { ...clean, ...overrides }
}

export function redactSecrets(text: string, secrets: string[]) {
  let out = text
  for (const secret of secrets) {
    if (secret && secret.length >= 6) out = out.replaceAll(secret, "<REDACTED>")
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{20,}/gi, "Bearer <REDACTED>")
  out = out.replace(/sk-[A-Za-z0-9_-]{20,}/g, "sk-<REDACTED>")
  return out
}

export function makeRunId(taskId: string) {
  const shortTask = taskId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 12)
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(4, 14)
  const rand = crypto.randomUUID().slice(0, 6)
  return `${shortTask}-${stamp}-${rand}`.slice(0, 32).replace(/-$/, "")
}

export async function archiveProfileDatabaseAndArtifacts(
  profileDir: string,
  workdir: string,
  archiveDir: string,
  attemptDir?: string,
  secrets: string[] = [],
) {
  await mkdir(archiveDir, { recursive: true, mode: 0o700 })
  const dataDir = path.join(profileDir, "data")
  for (const entry of await archiveEntries(dataDir)) {
    if (!entry.isFile() || !/^loginom-ai-agent\.db(?:-wal|-shm|-journal)?$/.test(entry.name)) continue
    const src = path.join(dataDir, entry.name)
    const dest = path.join(archiveDir, entry.name)
    await cp(src, dest)
    await chmod(dest, 0o600)
  }
  const artifactRoots = [path.join(workdir, "artifacts"), ...(await findNestedArtifactDirs(profileDir))]
  for (const root of artifactRoots) {
    if (!(await lstatIfPresent(root))?.isDirectory()) continue
    const dest = path.join(archiveDir, "artifacts")
    await mkdir(dest, { recursive: true, mode: 0o700 })
    await cp(root, dest, { recursive: true, filter: async (source) => {
      const entry = await lstat(source)
      return entry.isFile() || entry.isDirectory()
    } })
  }
  const resolvedArchive = await realpath(archiveDir)
  const seenXlsx = new Set<string>()
  const exportedDir = path.join(archiveDir, "artifacts", "exported")
  const usedNames = new Set<string>()
  const searchRoots = attemptDir ? [workdir, profileDir, attemptDir] : [workdir, profileDir]
  const xlsxFiles = (
    await Promise.all(searchRoots.map((root) => findExportedXlsx(root, resolvedArchive)))
  ).flat()
  for (const [idx, file] of xlsxFiles.entries()) {
    const real = await realpath(file)
    if (seenXlsx.has(real)) continue
    seenXlsx.add(real)
    await mkdir(exportedDir, { recursive: true, mode: 0o700 })
    const base = path.basename(file)
    const targetName = usedNames.has(base) ? `${idx}-${base}` : base
    usedNames.add(targetName)
    const dest = path.join(exportedDir, targetName)
    await cp(file, dest)
    await chmod(dest, 0o600)
  }
  const loginomRoot = path.join(profileDir, "loginom")
  const diagFiles = await findLoginomDiagnostics(loginomRoot)
  if (diagFiles.length > 0) {
    const diagDir = path.join(archiveDir, "loginom-diagnostics")
    await mkdir(diagDir, { recursive: true, mode: 0o700 })
    for (const file of diagFiles) {
      const rel = path.relative(loginomRoot, file).replaceAll(path.sep, "__")
      const content = await readFile(file, "utf8")
      const dest = path.join(diagDir, rel)
      await Bun.write(dest, redactSecrets(content, secrets))
      await chmod(dest, 0o600)
    }
  }
}

async function archiveEntries(dir: string) {
  const info = await lstatIfPresent(dir)
  return info?.isDirectory() ? readdir(dir, { withFileTypes: true }) : []
}

async function findLoginomDiagnostics(root: string, depth = 0): Promise<string[]> {
  if (depth > 8) return []
  const entries = await archiveEntries(root)
  const found: string[] = []
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const full = path.join(root, entry.name)
    if (entry.isFile()) {
      if (
        entry.name === "startup-phases.jsonl" ||
        entry.name === "startup-failures.jsonl" ||
        /^login-failure-.*\.json$/.test(entry.name)
      ) {
        found.push(full)
      }
      continue
    }
    if (entry.isDirectory() && depth < 8) {
      found.push(...(await findLoginomDiagnostics(full, depth + 1)))
    }
  }
  return found
}

async function findExportedXlsx(root: string, resolvedArchive: string, depth = 0): Promise<string[]> {
  if (depth > 8 || !(await lstatIfPresent(root))?.isDirectory()) return []
  const resolvedRoot = await realpath(root)
  if (resolvedRoot === resolvedArchive || resolvedRoot.startsWith(resolvedArchive + path.sep)) return []
  const entries = await readdir(root, { withFileTypes: true })
  const found: string[] = []
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const full = path.join(root, entry.name)
    if (entry.isFile()) {
      if (entry.name.toLowerCase().endsWith(".xlsx")) found.push(full)
      continue
    }
    if (entry.isDirectory() && depth < 8 && !["browsers", "node_modules", "cache"].includes(entry.name)) {
      found.push(...(await findExportedXlsx(full, resolvedArchive, depth + 1)))
    }
  }
  return found
}

async function findNestedArtifactDirs(root: string, depth = 0): Promise<string[]> {
  if (depth > 8) return []
  const entries = await archiveEntries(root)
  const found: string[] = []
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue
    const full = path.join(root, entry.name)
    if (entry.name === "artifacts") {
      found.push(full)
      continue
    }
    if (depth < 8 && !["browsers", "node_modules", "cache"].includes(entry.name)) {
      found.push(...(await findNestedArtifactDirs(full, depth + 1)))
    }
  }
  return found
}

function lstatIfPresent(file: string) {
  return lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  })
}

async function readAuthFile(file: string) {
  if (!(await lstatIfPresent(file))?.isFile()) return
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (info.isFile()) return { info, bytes: await handle.readFile() }
  } finally {
    await handle.close()
  }
}

async function writeAuthFile(file: string, bytes: Uint8Array) {
  const temporary = path.join(path.dirname(file), `.studio-eval-oauth-${crypto.randomUUID()}`)
  const handle = await open(temporary, "wx", 0o600)
  try {
    try {
      await handle.writeFile(bytes)
      await handle.chmod(0o600)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}

function isWithin(file: string, root: string) {
  const relative = path.relative(root, file)
  return relative === "" || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative))
}

async function preserveAttemptAuth(
  attemptDir: string,
  options: CliOptions,
  source: Awaited<ReturnType<typeof readAuthFile>>,
) {
  const profileDir = path.join(attemptDir, "cli-profile")
  const dataDir = path.join(profileDir, "data")
  for (const dir of [attemptDir, profileDir, dataDir]) {
    if (!(await lstatIfPresent(dir))?.isDirectory()) return
  }
  const refreshed = await readAuthFile(path.join(dataDir, "auth.json"))
  if (!refreshed || source?.bytes.equals(refreshed.bytes)) return
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(refreshed.bytes))
  } catch {
    return
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).length === 0) return

  const authFile = options.authFile!
  const installation = path.dirname(path.dirname(await realpath(options.cliBin!)))
  const outDir = await realpath(options.outDir)
  const parent = await realpath(path.dirname(authFile)).catch(() => undefined)
  const privateLocation = (file: string) =>
    ![attemptDir, outDir, installation, "/usr", "/etc", "/proc", "/dev"].some(root => isWithin(file, root))
  if (parent) {
    const target = path.join(parent, path.basename(authFile))
    if (privateLocation(target)) {
      const current = await readAuthFile(target).catch(() => undefined)
      // Avoid replacing a read-only seed or OAuth state published by another process.
      if (current && (current.info.mode & 0o200) && current.info.uid === process.getuid?.() &&
        current.info.dev === source?.info.dev && current.info.ino === source.info.ino && current.bytes.equals(source.bytes)) {
        const saved = await writeAuthFile(target, refreshed.bytes).then(() => true, () => false)
        if (saved) return
      }
    }
  }

  // The host's /tmp is hidden by the sandbox. Never put this state in results.
  const fallbackRoot = await realpath(process.platform === "linux" ? "/tmp" : os.tmpdir())
  if (!privateLocation(fallbackRoot)) throw new Error("No private OAuth state directory")
  const stateDir = await mkdtemp(path.join(fallbackRoot, "studio-eval-oauth-"))
  const stateFile = path.join(stateDir, "auth.json")
  try {
    await writeAuthFile(stateFile, refreshed.bytes)
    options.authFile = stateFile
  } catch (error) {
    await rm(stateDir, { recursive: true, force: true })
    throw error
  }
}

export async function runTaskLifecycle(input: {
  task: Task
  options: CliOptions
  runId: string
  exec: ExecFn
  signal?: AbortSignal
  standScript?: string
  wrapperScript?: string
  runnerScript?: string
}): Promise<TaskSummary> {
  const started = Date.now()
  const standScript = input.standScript ?? defaultStandScript
  const wrapperScript = input.wrapperScript ?? defaultWrapperScript
  const runnerScript = input.runnerScript ?? defaultRunnerScript
  const taskOut = path.join(input.options.outDir, input.task.id)
  const standState = path.join(taskOut, "stand-state")
  const lockDir = path.join(input.options.outDir, "locks")
  const archiveDir = path.join(taskOut, "archive")
  const eventsPath = path.join(taskOut, "events.jsonl")
  const stderrPath = path.join(taskOut, "stderr.txt")
  const inspectPath = path.join(taskOut, "stand-inspect.json")
  const oracleReportPath = path.join(taskOut, "oracle-report.json")
  const seedManifestPath = path.join(standState, "seed-manifest.json")
  const credsPath = path.join(standState, "credentials", "qa_designer.json")

  await mkdir(taskOut, { recursive: true, mode: 0o700 })
  await mkdir(standState, { recursive: true, mode: 0o700 })
  await mkdir(lockDir, { recursive: true, mode: 0o700 })
  await mkdir(archiveDir, { recursive: true, mode: 0o700 })

  if (input.options.dryRun) {
    return {
      task_id: input.task.id,
      run_id: input.runId,
      verdict: "DRY_RUN",
      exit_code: 0,
      duration_ms: Date.now() - started,
      teardown_ok: true,
    }
  }

  let teardownOk = false
  let standStarted = false
  let attemptCleanupConfirmed = true
  let attemptDir: string | undefined
  let authPreserved = true
  let archiveConfirmed = false
  let oracleFailed = false
  let attemptRemovalFailed = false
  const secretsCheckPath = path.join(standState, "secrets-check.json")
  let summary: TaskSummary
  try {
    input.signal?.throwIfAborted()
    standStarted = true
    const upCmd = [
      "python3", standScript, "up",
      "--run-id", input.runId,
      "--port", String(input.options.port),
      "--state-dir", standState,
      "--profile", input.task.standProfile ?? "base",
      ...(input.options.gnclientIni ? ["--gnclient-ini", input.options.gnclientIni] : []),
      ...(input.options.serverImage ? ["--server-image", input.options.serverImage] : []),
      ...(input.options.httpImage ? ["--http-image", input.options.httpImage] : []),
    ]
    const upRes = await input.exec(upCmd, { cwd: evalsRoot })
    if (upRes.exitCode !== 0) throw new Error(`stand up failed (exit=${upRes.exitCode}): ${upRes.stderr.slice(0, 300)}`)

    input.signal?.throwIfAborted()
    const seedRes = await input.exec([
      "python3", standScript, "seed",
      "--state-dir", standState,
      "--task-dir", input.task.dir,
    ], { cwd: evalsRoot })
    if (seedRes.exitCode !== 0) throw new Error(`stand seed failed (exit=${seedRes.exitCode}): ${seedRes.stderr.slice(0, 300)}`)

    input.signal?.throwIfAborted()
    const credsData = await Bun.file(credsPath).json().catch(() => undefined) as { password?: string } | undefined
    const secretValues = typeof credsData?.password === "string" && credsData.password.length > 0 ? [credsData.password] : []
    // The wrapper deletes its own temporary directory before returning.
    const authSource = await readAuthFile(input.options.authFile!)
    attemptDir = await mkdtemp(path.join(await realpath(os.tmpdir()), "studio-eval-attempt-"))
    const timeoutSec = input.options.timeoutSec ?? Math.max(60, Math.ceil((input.task.timeoutMs ?? DEFAULT_TIMEOUT_SEC * 1000) / 1000))
    const attemptEnv = buildAttemptEnv(process.env, {
      STUDIO_EVAL_TASK_ID: input.task.id,
      STUDIO_EVAL_TASK_PROMPT: input.task.prompt,
      STUDIO_EVAL_CLI_BIN: input.options.cliBin!,
      STUDIO_EVAL_AUTH_FILE: input.options.authFile!,
      STUDIO_EVAL_CREDS_FILE: credsPath,
      STUDIO_EVAL_MODEL: input.options.model,
      STUDIO_EVAL_VARIANT: input.options.variant,
      STUDIO_EVAL_EVENTS_PATH: eventsPath,
      STUDIO_EVAL_STDERR_PATH: stderrPath,
      STUDIO_EVAL_ATTEMPT_DIR: attemptDir,
      STUDIO_EVAL_TIMEOUT_SEC: String(timeoutSec),
    })
    const passEnvNames = [
      "STUDIO_EVAL_TASK_ID", "STUDIO_EVAL_TASK_PROMPT", "STUDIO_EVAL_CLI_BIN",
      "STUDIO_EVAL_AUTH_FILE", "STUDIO_EVAL_CREDS_FILE", "STUDIO_EVAL_MODEL",
      "STUDIO_EVAL_VARIANT", "STUDIO_EVAL_EVENTS_PATH", "STUDIO_EVAL_STDERR_PATH",
      "STUDIO_EVAL_ATTEMPT_DIR", "STUDIO_EVAL_TIMEOUT_SEC",
    ]
    input.signal?.throwIfAborted()
    attemptCleanupConfirmed = false
    const cliRes = await input.exec([
      wrapperScript,
      lockDir,
      String(timeoutSec + 600),
      ...passEnvNames.flatMap((name) => ["--pass-env", name]),
      "--",
      process.execPath,
      runnerScript,
      "--attempt-worker",
    ], { env: attemptEnv, cwd: evalsRoot, signal: input.signal })
    attemptCleanupConfirmed = !cliRes.cleanupUnconfirmed &&
      !cliRes.stderr.includes("cleanup deadline reached; remaining PIDs:")
    if (!attemptCleanupConfirmed) {
      throw new Error("Attempt process cleanup was not confirmed; the stand remains available for recovery")
    }
    authPreserved = false
    try {
      await preserveAttemptAuth(attemptDir, input.options, authSource)
      authPreserved = true
    } catch {
      throw new Error(`Could not preserve OAuth state; attempt directory retained for recovery: ${attemptDir}`)
    }
    try {
      await archiveProfileDatabaseAndArtifacts(
        path.join(attemptDir, "cli-profile"), path.join(attemptDir, "work"), archiveDir, attemptDir, secretValues,
      )
      archiveConfirmed = true
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`Could not archive attempt. Directory retained for recovery: ${attemptDir}. ${message}`)
    }
    const receipt = await Bun.file(path.join(attemptDir, "worker-result.json")).json().catch(() => undefined) as
      { exit_code?: number; error?: string } | undefined
    input.signal?.throwIfAborted()
    if (!receipt || receipt.exit_code !== cliRes.exitCode) {
      throw new Error(receipt?.error ?? `Attempt did not complete (wrapper exit=${cliRes.exitCode})`)
    }

    const inspectRes = await input.exec([
      "python3", standScript, "inspect",
      "--state-dir", standState,
      "--output", inspectPath,
    ], { cwd: evalsRoot })
    if (inspectRes.exitCode !== 0) {
      throw new Error(`stand inspect failed (exit=${inspectRes.exitCode}): ${inspectRes.stderr.slice(0, 300)}`)
    }

    const oracleScript = input.task.oracleScript
    if (!oracleScript) throw new Error(`${input.task.id}: oracle_script missing`)
    input.signal?.throwIfAborted()
    await Bun.write(secretsCheckPath, JSON.stringify(secretValues))
    await chmod(secretsCheckPath, 0o600)
    oracleFailed = true
    const oracleRes = await input.exec([
      "python3", path.join(input.task.dir, oracleScript),
      "--events", eventsPath,
      "--stderr", stderrPath,
      "--archive", archiveDir,
      "--stand-inspect", inspectPath,
      "--seed-manifest", seedManifestPath,
      "--secrets-file", secretsCheckPath,
      "--exit-code", String(cliRes.exitCode),
      "--output", oracleReportPath,
    ], { cwd: evalsRoot })

    const report = await Bun.file(oracleReportPath).json().catch(() => undefined) as {
      verdict?: "PASS" | "FAIL"
      save_count?: number
      lgp_unchanged?: boolean
      provider_errors?: string[]
      failures?: string[]
    } | undefined
    if (!report || (report.verdict !== "PASS" && report.verdict !== "FAIL")) {
      throw new Error(`Oracle produced invalid report (exit=${oracleRes.exitCode}). Attempt directory retained: ${attemptDir}`)
    }
    if (oracleRes.exitCode !== (report.verdict === "PASS" ? 0 : 1)) {
      throw new Error(`Oracle verdict ${report.verdict} disagrees with exit=${oracleRes.exitCode}. Attempt directory retained: ${attemptDir}`)
    }
    oracleFailed = false
    summary = {
      task_id: input.task.id,
      run_id: input.runId,
      verdict: report.verdict,
      exit_code: cliRes.exitCode,
      duration_ms: Date.now() - started,
      save_count: report.save_count,
      lgp_unchanged: report.lgp_unchanged,
      provider_errors: report.provider_errors,
      failures: report.failures,
      teardown_ok: false,
      oracle_report_path: oracleReportPath,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    summary = {
      task_id: input.task.id,
      run_id: input.runId,
      verdict: "ERROR",
      exit_code: 1,
      duration_ms: Date.now() - started,
      teardown_ok: false,
      error: message,
    }
  } finally {
    await rm(secretsCheckPath, { force: true }).catch(() => undefined)
    if (attemptDir && attemptCleanupConfirmed && authPreserved && archiveConfirmed && !oracleFailed) {
      attemptRemovalFailed = await rm(attemptDir, { recursive: true, force: true }).then(() => false, () => true)
    }
    if (standStarted && attemptCleanupConfirmed) {
      const down = await input.exec([
        "python3", standScript, "teardown",
        "--state-dir", standState, "--run-id", input.runId,
      ], { cwd: evalsRoot }).catch(() => ({ exitCode: 1, stdout: "", stderr: "teardown threw", cleanupUnconfirmed: true }))
      teardownOk = down.exitCode === 0 && !down.cleanupUnconfirmed
    }
  }
  if (attemptRemovalFailed) {
    const message = `Could not remove attempt directory: ${attemptDir}`
    summary.verdict = "ERROR"
    summary.exit_code = 1
    summary.error = summary.error ? `${summary.error}; ${message}` : message
  }
  summary.teardown_ok = teardownOk
  return summary
}

export async function streamExec(
  cmd: string[],
  opts: {
    env?: Record<string, string>
    cwd?: string
    stdin?: string
    stdoutPath?: string
    stderrPath?: string
    secrets?: string[]
    timeoutMs?: number
    sandboxStatusPath?: string
    onSpawn?: (kill: (signal: NodeJS.Signals) => void) => void
  },
): Promise<{ exitCode: number; timedOut: boolean }> {
  const receipt = opts.sandboxStatusPath ? await open(opts.sandboxStatusPath, "wx", 0o600) : undefined
  const child = await (async () => {
    try {
      return Bun.spawn(cmd, {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        stdio: [opts.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe", ...(receipt ? [receipt.fd] : [])],
      })
    } finally {
      await receipt?.close()
    }
  })()
  const killChild = (sig: NodeJS.Signals) => {
    try {
      child.kill(sig)
    } catch {
      return
    }
  }
  opts.onSpawn?.(killChild)
  if (opts.stdin !== undefined && child.stdin) {
    child.stdin.write(opts.stdin)
    child.stdin.end()
  }

  const state = { timedOut: false }
  const writeQueues = new Map<string, Promise<void>>()
  const enqueueWrite = (filePath: string | undefined, content: string) => {
    if (!filePath || !content) return Promise.resolve()
    const prev = writeQueues.get(filePath) ?? Promise.resolve()
    const next = prev.then(() => appendFile(filePath, content, { mode: 0o600 })).catch(() => undefined)
    writeQueues.set(filePath, next)
    return next
  }
  const secrets = opts.secrets ?? []

  const pumpStream = async (stream: ReadableStream<Uint8Array>, outPath: string | undefined) => {
    const reader = stream.getReader()
    const decoder = new TextDecoder()
    const buf = { pending: "" }
    try {
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        buf.pending += decoder.decode(chunk.value, { stream: true })
        const parts = buf.pending.split("\n")
        buf.pending = parts.pop() ?? ""
        if (parts.length > 0 && outPath) {
          const batch = parts.map((line) => redactSecrets(line, secrets) + "\n").join("")
          await enqueueWrite(outPath, batch)
        }
      }
      buf.pending += decoder.decode()
      if (buf.pending && outPath) {
        await enqueueWrite(outPath, redactSecrets(buf.pending, secrets))
      }
    } catch {
      return
    } finally {
      reader.releaseLock()
    }
  }

  const stdoutDone = pumpStream(child.stdout, opts.stdoutPath)
  const stderrDone = pumpStream(child.stderr, opts.stderrPath)

  let sigkillTimer: ReturnType<typeof setTimeout> | undefined
  const timeoutTimer =
    opts.timeoutMs !== undefined && opts.timeoutMs > 0
      ? setTimeout(() => {
          state.timedOut = true
          killChild("SIGTERM")
          sigkillTimer = setTimeout(() => {
            killChild("SIGKILL")
          }, 10_000)
        }, opts.timeoutMs)
      : undefined

  const exitCode = await child.exited
  if (timeoutTimer !== undefined) clearTimeout(timeoutTimer)
  if (sigkillTimer !== undefined) clearTimeout(sigkillTimer)
  // Avoid hanging if a grandchild inherited stdout/stderr after the CLI exited.
  let drainTimer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([Promise.all([stdoutDone, stderrDone]), new Promise<void>((resolve) => {
    drainTimer = setTimeout(resolve, 5_000)
  })])
  clearTimeout(drainTimer)
  await Promise.all([...writeQueues.values()])
  if (opts.sandboxStatusPath) {
    const status = await Bun.file(opts.sandboxStatusPath).text()
    const records = status.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
    const started = records.some((record) => Number.isSafeInteger(record["child-pid"]) && Number(record["child-pid"]) > 0)
    const completed = records.some((record) => record["exit-code"] === exitCode)
    if (!started || (!state.timedOut && !completed)) throw new SandboxFailure("bubblewrap did not confirm the isolated CLI")
  }
  return { exitCode: state.timedOut ? 124 : exitCode, timedOut: state.timedOut }
}

async function runAttemptWorker() {
  const attemptDir = process.env.STUDIO_EVAL_ATTEMPT_DIR
  const taskId = process.env.STUDIO_EVAL_TASK_ID
  const prompt = process.env.STUDIO_EVAL_TASK_PROMPT
  const cliBin = process.env.STUDIO_EVAL_CLI_BIN
  const authFile = process.env.STUDIO_EVAL_AUTH_FILE
  const credsFile = process.env.STUDIO_EVAL_CREDS_FILE
  const model = process.env.STUDIO_EVAL_MODEL
  const variant = process.env.STUDIO_EVAL_VARIANT
  const eventsPath = process.env.STUDIO_EVAL_EVENTS_PATH
  const stderrPath = process.env.STUDIO_EVAL_STDERR_PATH
  if (!attemptDir || !taskId || !prompt || !cliBin || !authFile || !credsFile || !model || !variant || !eventsPath || !stderrPath) {
    throw new Error("ATTEMPT_WORKER_MISSING_ENV")
  }

  const parsedTimeout = Number(process.env.STUDIO_EVAL_TIMEOUT_SEC ?? DEFAULT_TIMEOUT_SEC)
  const timeoutSec = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : DEFAULT_TIMEOUT_SEC

  await Bun.write(eventsPath, "")
  await chmod(eventsPath, 0o600)
  await Bun.write(stderrPath, "")
  await chmod(stderrPath, 0o600)

  const auth = await readAuthFile(authFile)
  if (!auth) throw new Error("OAuth seed must be a regular file")

  const workdir = path.join(attemptDir, "work")
  const profileDir = path.join(attemptDir, "cli-profile")
  const dataDir = path.join(profileDir, "data")
  const configDir = path.join(profileDir, "config")
  const setupStdoutPath = path.join(attemptDir, "setup-stdout.json")
  await mkdir(workdir, { recursive: true, mode: 0o700 })
  await mkdir(profileDir, { recursive: true, mode: 0o700 })
  await chmod(profileDir, 0o700)

  const creds = await Bun.file(credsFile).json() as { url: string; username: string; password: string }
  const secrets = [creds.password].filter((s) => typeof s === "string" && s.length > 0)
  const logWorker = (line: string) =>
    appendFile(stderrPath, `[worker ${new Date().toISOString()}] ${redactSecrets(line, secrets)}\n`, { mode: 0o600 }).catch(() => undefined)

  let interrupted = false
  const active = { kill: undefined as ((signal: NodeJS.Signals) => void) | undefined }
  const onSigterm = () => {
    interrupted = true
    void logWorker("received SIGTERM; terminating active child")
    active.kill?.("SIGTERM")
  }
  process.on("SIGTERM", onSigterm)

  const env = buildAttemptEnv(process.env, {
    LOGINOM_AI_AGENT_CLI_PROFILE: profileDir,
    LOGINOM_AI_AGENT_EXPERIMENTAL_WEBSOCKETS: "false",
  })
  const setupCmd = [cliBin, "loginom", "setup", "--headless", "--stdin-json", "--format", "json"]
  try {
    const setupBoundary = await sandboxCommand({ cmd: setupCmd, profileDir, workdir, env })
    await assertNoDebuggers()
    await Bun.write(setupStdoutPath, "")
    await chmod(setupStdoutPath, 0o600)
    const setupStarted = Date.now()
    await logWorker("setup start")
    const setup = await streamExec(setupBoundary.cmd, {
      env: setupBoundary.env,
      cwd: setupBoundary.cwd,
      sandboxStatusPath: path.join(attemptDir, "setup-sandbox.jsonl"),
      stdin: JSON.stringify({ url: creds.url, username: creds.username, password: creds.password }),
      stdoutPath: setupStdoutPath,
      stderrPath,
      secrets,
      timeoutMs: 510_000,
      onSpawn: (kill) => {
        active.kill = kill
        if (interrupted) kill("SIGTERM")
      },
    })
    active.kill = undefined
    const rawSetupStdout = await Bun.file(setupStdoutPath).text().catch(() => "")
    await rm(setupStdoutPath, { force: true }).catch(() => undefined)
    if (rawSetupStdout.trim()) {
      await appendFile(stderrPath, `${redactSecrets(rawSetupStdout.trim(), secrets)}\n`, { mode: 0o600 }).catch(() => undefined)
    }
    const parsedSetup = parseSetupOutput(rawSetupStdout)
    const browserState = parsedSetup?.browser?.state ?? "unknown"
    const browserFailure = parsedSetup?.browser?.failure ?? "none"
    await logWorker(
      `setup exit=${setup.exitCode} timedOut=${setup.timedOut} ms=${Date.now() - setupStarted} browser=${browserState} failure=${browserFailure}`,
    )
    if (setup.timedOut) throw new Error("Headless setup timed out")
    if (setup.exitCode !== 0) throw new Error(`Headless setup failed (exit=${setup.exitCode})`)
    if (browserState !== "verified") throw new Error("Headless setup did not verify the browser")

    if (interrupted) throw new Error("Attempt interrupted before model start")
    if (!(await lstatIfPresent(path.join(profileDir, "cli-profile.json")))?.isFile()) {
      throw new Error("Headless setup did not initialize the CLI profile")
    }
    for (const dir of [dataDir, configDir]) {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      if (!(await lstat(dir)).isDirectory()) throw new Error("CLI profile subdirectory must be a directory")
      await chmod(dir, 0o700)
    }
    await writeFile(path.join(dataDir, "auth.json"), auth.bytes, { mode: 0o600, flag: "wx" })
    const configPath = path.join(configDir, "loginom-ai-agent.json")
    const config = await readFile(configPath, { encoding: "utf8", flag: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK })
      .then((text) => JSON.parse(text), (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error
        return {}
      })
    const permission = typeof config.permission === "string" ? { "*": config.permission } : config.permission
    await writeFile(configPath, JSON.stringify({
      ...config, permission: { ...permission, "loginom_*": "allow" },
    }, null, 2), { mode: 0o600, flag: constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW })

    const runStarted = Date.now()
    await logWorker(`run start timeoutSec=${timeoutSec}`)
    const runCmd = [
      cliBin, "run",
      "--headless",
      "--format", "json",
      "--model", model,
      "--variant", variant,
      "--dangerously-skip-permissions",
      "--title", `studio-eval-${taskId}`,
      "--dir", workdir,
      "--", prompt,
    ]
    const runBoundary = await sandboxCommand({ cmd: runCmd, profileDir, workdir, env })
    const run = await streamExec(runBoundary.cmd, {
      env: runBoundary.env,
      cwd: runBoundary.cwd,
      sandboxStatusPath: path.join(attemptDir, "run-sandbox.jsonl"),
      stdoutPath: eventsPath,
      stderrPath,
      secrets,
      timeoutMs: timeoutSec * 1000,
      onSpawn: (kill) => {
        active.kill = kill
        if (interrupted) kill("SIGTERM")
      },
    })
    active.kill = undefined
    await logWorker(`run exit=${run.exitCode} timedOut=${run.timedOut} ms=${Date.now() - runStarted}`)
    return run.exitCode
  } finally {
    process.removeListener("SIGTERM", onSigterm)
  }
}

function parseSetupOutput(raw: string): { browser?: { state?: string; failure?: string } } | undefined {
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const parsed: unknown = JSON.parse(lines[i]!)
      if (typeof parsed === "object" && parsed !== null) {
        return parsed as { browser?: { state?: string; failure?: string } }
      }
    } catch {
      continue
    }
  }
  return undefined
}

export async function defaultExec(cmd: string[], opts: ExecOptions): Promise<ExecResult> {
  opts.signal?.throwIfAborted()
  const child = Bun.spawn(cmd, {
    detached: true,
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    stdin: opts.stdin !== undefined ? "pipe" : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  if (opts.stdin !== undefined && child.stdin) {
    child.stdin.write(opts.stdin)
    child.stdin.end()
  }
  const cancel = () => child.kill("SIGTERM")
  opts.signal?.addEventListener("abort", cancel, { once: true })
  try {
    const [exitCode, stdout, stderr] = await Promise.allSettled([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    const cleanupUnconfirmed = Boolean(child.signalCode) ||
      exitCode.status === "rejected" || stdout.status === "rejected" || stderr.status === "rejected"
    return {
      cleanupUnconfirmed,
      exitCode: exitCode.status === "fulfilled" ? exitCode.value : 1,
      stdout: stdout.status === "fulfilled" ? stdout.value : "",
      stderr: stderr.status === "fulfilled" ? stderr.value : "",
    }
  } finally {
    opts.signal?.removeEventListener("abort", cancel)
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.attemptWorker) {
    const attemptDir = process.env.STUDIO_EVAL_ATTEMPT_DIR
    if (!attemptDir) throw new Error("ATTEMPT_WORKER_MISSING_ENV")
    const receipt = path.join(attemptDir, "worker-result.json")
    try {
      const exitCode = await runAttemptWorker()
      await writeFile(receipt, JSON.stringify({ exit_code: exitCode }), { mode: 0o600 })
      process.exitCode = exitCode
    } catch (error) {
      await writeFile(receipt, JSON.stringify({ error: error instanceof Error ? error.message : String(error) }), { mode: 0o600 })
      throw error
    }
    return
  }
  await mkdir(options.outDir, { recursive: true, mode: 0o700 })
  options.outDir = await mkdtemp(path.join(options.outDir, "run-"))
  process.stdout.write(`Output directory: ${options.outDir}\n`)
  const tasks = await loadTasks(options.tasksDir, options.taskIds)
  if (!options.dryRun && options.cliBin) {
    const installDir = path.dirname(path.dirname(options.cliBin))
    const manifestPath = path.join(installDir, "cli-manifest.json")
    if (!(await Bun.file(manifestPath).exists())) throw new Error(`Missing cli-manifest.json beside ${options.cliBin}`)
  }
  const summaries: TaskSummary[] = []
  const originalAuthFile = options.authFile
  const cancellation = new AbortController()
  let signalExitCode: number | undefined
  for (const [signal, code] of [["SIGHUP", 129], ["SIGINT", 130], ["SIGTERM", 143]] as const) {
    process.on(signal, () => {
      if (cancellation.signal.aborted) return
      signalExitCode = code
      cancellation.abort(new Error(`Run interrupted by ${signal}`))
    })
  }
  for (const task of tasks) {
    if (cancellation.signal.aborted) break
    const runId = makeRunId(task.id)
    const summary = await runTaskLifecycle({ task, options, runId, exec: defaultExec, signal: cancellation.signal })
    summaries.push(summary)
    process.stdout.write(`${task.id}: ${summary.verdict} (exit=${summary.exit_code}, ms=${summary.duration_ms})\n`)
    if (summary.verdict === "ERROR" || !summary.teardown_ok) break
  }

  if (options.authFile !== originalAuthFile) {
    process.stdout.write(`Private OAuth state for subsequent runs: ${options.authFile}\n`)
  }
  const output = {
    timestamp_utc: new Date().toISOString(),
    model: options.model,
    variant: options.variant,
    port: options.port,
    dry_run: options.dryRun,
    summaries,
  }
  await Bun.write(path.join(options.outDir, "summary.json"), JSON.stringify(output, null, 2) + "\n")
  if (signalExitCode !== undefined) process.exitCode = signalExitCode
  else if (summaries.some((s) => s.verdict === "ERROR" || !s.teardown_ok)) process.exitCode = 1
}

if (import.meta.main) {
  main().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    process.exitCode = 2
  })
}
