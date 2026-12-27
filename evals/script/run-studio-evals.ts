#!/usr/bin/env bun
import path from "node:path"
import { appendFile, chmod, cp, lstat, mkdir, readdir, readlink, realpath, rm, symlink } from "node:fs/promises"
import { loadTasks, type Task } from "../src/task"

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

export type ExecResult = { exitCode: number; stdout: string; stderr: string }
export type ExecFn = (cmd: string[], opts: { env?: Record<string, string>; cwd?: string; stdin?: string }) => Promise<ExecResult>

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
  const dataEntries = await readdir(dataDir).catch(() => [])
  for (const name of dataEntries) {
    if (!/^loginom-ai-agent\.db(?:-wal|-shm|-journal)?$/.test(name)) continue
    const src = path.join(dataDir, name)
    const info = await lstat(src).catch(() => undefined)
    if (!info || !info.isFile() || info.isSymbolicLink()) continue
    const dest = path.join(archiveDir, name)
    await cp(src, dest)
    await chmod(dest, 0o600)
  }
  const artifactRoots = [path.join(workdir, "artifacts"), ...(await findNestedArtifactDirs(profileDir))]
  for (const root of artifactRoots) {
    const info = await lstat(root).catch(() => undefined)
    if (!info || !info.isDirectory() || info.isSymbolicLink()) continue
    const dest = path.join(archiveDir, "artifacts")
    await mkdir(dest, { recursive: true, mode: 0o700 })
    await cp(root, dest, { recursive: true, verbatimSymlinks: false })
  }
  const resolvedArchive = await realpath(archiveDir).catch(() => path.resolve(archiveDir))
  const seenXlsx = new Set<string>()
  const exportedDir = path.join(archiveDir, "artifacts", "exported")
  const usedNames = new Set<string>()
  const searchRoots = attemptDir ? [workdir, profileDir, attemptDir] : [workdir, profileDir]
  const xlsxFiles = (
    await Promise.all(searchRoots.map((root) => findExportedXlsx(root, resolvedArchive)))
  ).flat()
  for (const [idx, file] of xlsxFiles.entries()) {
    const real = await realpath(file).catch(() => path.resolve(file))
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
      const content = await Bun.file(file).text().catch(() => "")
      const dest = path.join(diagDir, rel)
      await Bun.write(dest, redactSecrets(content, secrets))
      await chmod(dest, 0o600)
    }
  }
}

async function findLoginomDiagnostics(root: string, depth = 0): Promise<string[]> {
  if (depth > 8) return []
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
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
  if (depth > 8) return []
  const resolvedRoot = await realpath(root).catch(() => path.resolve(root))
  if (resolvedRoot === resolvedArchive || resolvedRoot.startsWith(resolvedArchive + path.sep)) return []
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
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
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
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

export async function runTaskLifecycle(input: {
  task: Task
  options: CliOptions
  runId: string
  exec: ExecFn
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
  const secretsCheckPath = path.join(standState, "secrets-check.json")
  let summary: TaskSummary
  try {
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

    const seedRes = await input.exec([
      "python3", standScript, "seed",
      "--state-dir", standState,
      "--task-dir", input.task.dir,
    ], { cwd: evalsRoot })
    if (seedRes.exitCode !== 0) throw new Error(`stand seed failed (exit=${seedRes.exitCode}): ${seedRes.stderr.slice(0, 300)}`)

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
      STUDIO_EVAL_ARCHIVE_DIR: archiveDir,
      STUDIO_EVAL_TIMEOUT_SEC: String(timeoutSec),
    })
    const passEnvNames = [
      "STUDIO_EVAL_TASK_ID", "STUDIO_EVAL_TASK_PROMPT", "STUDIO_EVAL_CLI_BIN",
      "STUDIO_EVAL_AUTH_FILE", "STUDIO_EVAL_CREDS_FILE", "STUDIO_EVAL_MODEL",
      "STUDIO_EVAL_VARIANT", "STUDIO_EVAL_EVENTS_PATH", "STUDIO_EVAL_STDERR_PATH",
      "STUDIO_EVAL_ARCHIVE_DIR", "STUDIO_EVAL_TIMEOUT_SEC",
    ]
    const cliRes = await input.exec([
      wrapperScript,
      lockDir,
      String(timeoutSec + 600),
      ...passEnvNames.flatMap((name) => ["--pass-env", name]),
      "--",
      process.execPath,
      runnerScript,
      "--attempt-worker",
    ], { env: attemptEnv, cwd: evalsRoot })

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
    const credsData = await Bun.file(credsPath).json().catch(() => undefined) as { password?: string } | undefined
    const secretValues = typeof credsData?.password === "string" && credsData.password.length > 0 ? [credsData.password] : []
    await Bun.write(secretsCheckPath, JSON.stringify(secretValues))
    await chmod(secretsCheckPath, 0o600)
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
      throw new Error(`oracle produced invalid report (exit=${oracleRes.exitCode})`)
    }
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
    if (standStarted) {
      const down = await input.exec([
        "python3", standScript, "teardown",
        "--state-dir", standState,
      ], { cwd: evalsRoot }).catch(() => ({ exitCode: 1, stdout: "", stderr: "teardown threw" }))
      teardownOk = down.exitCode === 0
    }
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
    onSpawn?: (kill: (signal: NodeJS.Signals) => void) => void
  },
): Promise<{ exitCode: number; timedOut: boolean }> {
  const child = Bun.spawn(cmd, {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    stdin: opts.stdin !== undefined ? "pipe" : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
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
  await Promise.race([Promise.all([stdoutDone, stderrDone]), Bun.sleep(5_000)])
  await Promise.all([...writeQueues.values()])
  return { exitCode: state.timedOut ? 124 : exitCode, timedOut: state.timedOut }
}

async function runAttemptWorker() {
  const attemptDir = process.env.ATTEMPT_DIR
  const profileDir = process.env.LOGINOM_AI_AGENT_CLI_PROFILE
  const taskId = process.env.STUDIO_EVAL_TASK_ID
  const prompt = process.env.STUDIO_EVAL_TASK_PROMPT
  const cliBin = process.env.STUDIO_EVAL_CLI_BIN
  const authFile = process.env.STUDIO_EVAL_AUTH_FILE
  const credsFile = process.env.STUDIO_EVAL_CREDS_FILE
  const model = process.env.STUDIO_EVAL_MODEL
  const variant = process.env.STUDIO_EVAL_VARIANT
  const eventsPath = process.env.STUDIO_EVAL_EVENTS_PATH
  const stderrPath = process.env.STUDIO_EVAL_STDERR_PATH
  const archiveDir = process.env.STUDIO_EVAL_ARCHIVE_DIR
  if (!attemptDir || !profileDir || !taskId || !prompt || !cliBin || !authFile || !credsFile || !model || !variant || !eventsPath || !stderrPath || !archiveDir) {
    throw new Error("ATTEMPT_WORKER_MISSING_ENV")
  }

  const parsedTimeout = Number(process.env.STUDIO_EVAL_TIMEOUT_SEC ?? DEFAULT_TIMEOUT_SEC)
  const timeoutSec = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : DEFAULT_TIMEOUT_SEC

  await Bun.write(eventsPath, "")
  await chmod(eventsPath, 0o600)
  await Bun.write(stderrPath, "")
  await chmod(stderrPath, 0o600)

  const workdir = path.join(attemptDir, "work")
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

  const active = { kill: undefined as ((signal: NodeJS.Signals) => void) | undefined }
  const onSigterm = () => {
    void logWorker("received SIGTERM; terminating active child")
    active.kill?.("SIGTERM")
  }
  process.once("SIGTERM", onSigterm)

  const env = buildAttemptEnv(process.env, { LOGINOM_AI_AGENT_CLI_PROFILE: profileDir })
  try {
    await Bun.write(setupStdoutPath, "")
    await chmod(setupStdoutPath, 0o600)
    const setupStarted = Date.now()
    await logWorker("setup start")
    const setup = await streamExec([cliBin, "loginom", "setup", "--headless", "--stdin-json", "--format", "json"], {
      env,
      cwd: workdir,
      stdin: JSON.stringify({ url: creds.url, username: creds.username, password: creds.password }),
      stdoutPath: setupStdoutPath,
      stderrPath,
      secrets,
      timeoutMs: 510_000,
      onSpawn: (kill) => {
        active.kill = kill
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
    if (setup.exitCode !== 0) {
      return setup.exitCode
    }
    if (browserState !== "verified") {
      await logWorker(`setup browser not verified (state=${browserState}, failure=${browserFailure})`)
      return 1
    }

    await mkdir(dataDir, { recursive: true, mode: 0o700 })
    await mkdir(configDir, { recursive: true, mode: 0o700 })
    await chmod(dataDir, 0o700)
    await chmod(configDir, 0o700)
    const authTarget = path.join(dataDir, "auth.json")
    const existingLink = await readlink(authTarget).catch(() => undefined)
    if (!existingLink) await symlink(authFile, authTarget)
    await Bun.write(path.join(configDir, "loginom-ai-agent.json"), JSON.stringify({ permission: { "loginom_*": "allow" } }, null, 2))

    const runStarted = Date.now()
    await logWorker(`run start timeoutSec=${timeoutSec}`)
    const run = await streamExec([
      cliBin, "run",
      "--headless",
      "--format", "json",
      "--model", model,
      "--variant", variant,
      "--dangerously-skip-permissions",
      "--title", `studio-eval-${taskId}`,
      "--dir", workdir,
      "--", prompt,
    ], {
      env,
      cwd: workdir,
      stdoutPath: eventsPath,
      stderrPath,
      secrets,
      timeoutMs: timeoutSec * 1000,
      onSpawn: (kill) => {
        active.kill = kill
      },
    })
    active.kill = undefined
    await logWorker(`run exit=${run.exitCode} timedOut=${run.timedOut} ms=${Date.now() - runStarted}`)
    return run.exitCode
  } finally {
    process.removeListener("SIGTERM", onSigterm)
    await archiveProfileDatabaseAndArtifacts(profileDir, workdir, archiveDir, attemptDir, secrets)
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

async function defaultExec(cmd: string[], opts: { env?: Record<string, string>; cwd?: string; stdin?: string }): Promise<ExecResult> {
  const child = Bun.spawn(cmd, {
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
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  return { exitCode, stdout, stderr }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.attemptWorker) {
    process.exitCode = await runAttemptWorker()
    return
  }
  await mkdir(options.outDir, { recursive: true, mode: 0o700 })
  const tasks = await loadTasks(options.tasksDir, options.taskIds)
  if (!options.dryRun && options.cliBin) {
    const installDir = path.dirname(path.dirname(options.cliBin))
    const manifestPath = path.join(installDir, "cli-manifest.json")
    if (!(await Bun.file(manifestPath).exists())) throw new Error(`Missing cli-manifest.json beside ${options.cliBin}`)
  }
  const summaries: TaskSummary[] = []
  let activeCleanup: (() => Promise<void>) | undefined
  const onSignal = () => {
    if (activeCleanup) {
      void activeCleanup().finally(() => process.exit(130))
      return
    }
    process.exit(130)
  }
  process.once("SIGINT", onSignal)
  process.once("SIGTERM", onSignal)

  for (const task of tasks) {
    const runId = makeRunId(task.id)
    const standState = path.join(options.outDir, task.id, "stand-state")
    activeCleanup = async () => {
      if (options.dryRun) return
      await defaultExec(["python3", defaultStandScript, "teardown", "--state-dir", standState], { cwd: evalsRoot })
    }
    const summary = await runTaskLifecycle({ task, options, runId, exec: defaultExec })
    // Reflect actual teardown result from finally block by checking stand state cleanup marker.
    const standJsonExists = await Bun.file(path.join(standState, "stand.json")).exists()
    if (!options.dryRun) {
      const credsExists = await Bun.file(path.join(standState, "credentials", "qa_designer.json")).exists()
      summary.teardown_ok = !credsExists && !standJsonExists
    }
    summaries.push(summary)
    process.stdout.write(`${task.id}: ${summary.verdict} (exit=${summary.exit_code}, ms=${summary.duration_ms})\n`)
    activeCleanup = undefined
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
  if (summaries.some((s) => s.verdict === "ERROR")) process.exitCode = 1
}

if (import.meta.main) {
  main().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    process.exitCode = 2
  })
}
