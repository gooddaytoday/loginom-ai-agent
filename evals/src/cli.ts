import path from "node:path"
import type { EvalConfig } from "./config"
import { evalsRoot, repoRoot } from "./config"
import { superviseProcess } from "./process-supervisor"
import { sandboxCommand, SandboxFailure, assertNoDebuggers } from "./sandbox"
import { assertProfileClean } from "./profile"
import { redactKnownSecrets } from "./output-redaction"
import { childEnvironment } from "./child-environment"
import { readSelectionReceipt } from "./node-selection"
import type { AttemptResult } from "./report"

const saveActions = new Set(["package.save_as", "package.save_checkpoint"])
const nodeTools = new Set(["loginom_dock_node_apply", "loginom_dock_node_resume", "loginom_dock_node_wait"])
const memoryTools = new Set(["loginom_remember", "loginom_forget", "loginom_write", "loginom_edit", "loginom_add_resource"])
const providerNamePattern = /\b(APIError|ProviderAuthError|ProviderModelNotFoundError|ProviderInitError)\b/
const providerTextPattern = /\brate limit\b|\bstatus (4\d\d|5\d\d)\b|\bECONNRESET\b|\bETIMEDOUT\b/i
const receiptLimit = 8 * 1024
const receiptsLimit = 64 * 1024

type Part = {
  type?: string
  tool?: string
  text?: string
  cost?: number
  tokens?: { input?: number; output?: number; reasoning?: number }
  state?: { status?: string; input?: Record<string, unknown>; output?: string; error?: string }
}
type Event = { type?: string; sessionID?: string; part?: Part; status?: { type?: string }; error?: { name?: string; data?: { message?: string; statusCode?: number } } }

export function parseEvents(text: string, secrets: string[] = [], expectedSkillDigest?: string) {
  const events = text.split("\n").flatMap((line) => {
    const parsed = parseJson(line)
    return typeof parsed === "object" && parsed !== null ? [parsed as Event] : []
  })
  const tools = events
    .filter((event) => event.type === "tool_use" && event.part?.type === "tool")
    .map((event) => event.part as Part)
  const completed = (part: Part) => part.state?.status === "completed"
  const saveReceipts = tools
    .filter(
      (part) =>
        part.tool === "loginom_dock_action_run" &&
        completed(part) &&
        saveActions.has(String(part.state?.input?.action_key)),
    )
    .flatMap((part) => {
      const found = packagePath(firstJsonObject(part.state?.output ?? ""))
      return found ? [found] : []
    })
  const receipts = truncateReceipts(
    tools.filter((part) => nodeTools.has(part.tool ?? "") && completed(part)).map((part) => redactKnownSecrets(part.state?.output ?? "", secrets)),
  )
  const preparations = tools.filter(part => part.tool === "loginom_dock_prepare")
  const prepare = preparations.find(completed)
  const preparation = firstJsonObject(prepare?.state?.output ?? "") as { skillRevision?: unknown } | undefined
  const errorEvents = events.filter((event) => event.type === "error")
  const sessionId = events.find(event => typeof event.sessionID === "string")?.sessionID
  const statuses = events.filter(event => event.type === "session.status")
  const providerComplete = Boolean(sessionId) && statuses[0]?.status?.type === "busy" && statuses.at(-1)?.status?.type === "idle" &&
    // A delegated session's model work is not in this stream: `task` in 0.4, `subagent` on OpenCode 2.
    events.every(event => event.sessionID === undefined || event.sessionID === sessionId) && !tools.some(part => part.tool === "task" || part.tool === "subagent") &&
    events.length === text.split("\n").filter(line => line.trim()).length
  const steps = events.filter((event) => event.type === "step_finish").map((event) => event.part)
  const sum = (pick: (part: Part | undefined) => number | undefined) =>
    steps.reduce((acc, part) => acc + (pick(part) ?? 0), 0)
  return {
    sessionId,
    saveReceipts,
    nodeReceipts: receipts.kept,
    nodeReceiptsDropped: receipts.dropped,
    actionManifestSha256: prepare?.state?.output?.match(/"manifest_sha256":"([0-9a-f]{64})"/)?.[1],
    skillAudit: auditSkill(preparations, expectedSkillDigest),
    skillRevision: typeof preparation?.skillRevision === "string" ? preparation.skillRevision : undefined,
    finalText: events.filter((event) => event.type === "text").at(-1)?.part?.text,
    cost: sum((part) => part?.cost),
    tokens: {
      input: sum((part) => part?.tokens?.input),
      output: sum((part) => part?.tokens?.output),
      reasoning: sum((part) => part?.tokens?.reasoning),
    },
    limitEvidence: {
      // runAgent supplies a title; delegated sessions and older/partial streams stay unqualified.
      coverage: { provider: providerComplete ? "complete" : "unavailable", dock: "unavailable", judge: "unavailable" },
      events: [
        ...errorEvents.flatMap(event => event.error?.name === "APIError" && event.error.data?.statusCode === 429
          ? [{ source: "provider" as const, kind: "http" as const, status: 429 as const }] : []),
        ...events.filter(event => event.type === "session.status" && event.status?.type === "retry")
          .map(() => ({ source: "provider" as const, kind: "retry" as const })),
      ],
    },
    errors: errorEvents.flatMap((event) => (event.error?.name ? [event.error.name] : [])),
    errorTexts: errorEvents.map((event) => `${event.error?.name ?? ""} ${event.error?.data?.message ?? ""}`),
    tools: tools.map((part) => ({
      tool: part.tool ?? "?",
      status: part.state?.status ?? "?",
      action: typeof part.state?.input?.action_key === "string" ? part.state.input.action_key : undefined,
      target: targetType(part.state?.input),
      error: part.state?.error,
    })),
    counters: {
      toolCalls: tools.length,
      loginomToolCalls: tools.filter((part) => part.tool?.startsWith("loginom_")).length,
      toolErrors: tools.filter((part) => part.state?.status === "error").length,
      memoryToolCalls: tools.filter((part) => memoryTools.has(part.tool ?? "")).length,
    },
  }
}

export function failureKind(input: { exitCode: number; errors: string[]; errorTexts: string[]; stderr: string }) {
  if (input.errors.includes("CLI_PERMISSION_REJECTED")) return "permission" as const
  if (input.exitCode === 4 || input.errors.some((name) => name === "LOGINOM_RECOVERY_REQUIRED" || name === "LOGINOM_CALL_UNCERTAIN"))
    return "recovery" as const
  if (input.exitCode === 130 || input.errors.includes("CLI_CANCELLED")) return "cancelled" as const
  if ([...input.errors, ...input.errorTexts, input.stderr].some((text) => providerNamePattern.test(text)))
    return "provider" as const
  if (input.errorTexts.some((text) => providerTextPattern.test(text))) return "provider" as const
  if (input.errors.includes("CLI_TOOL_FAILED")) return "tool" as const
  return "other" as const
}
export type FailureKind = ReturnType<typeof failureKind>

const droppedChildEnv = /^(LOGINOM_|EVAL_|JUDGE_|FAKE_CODEX_|RUNNER_AUTH_)/

function auditSkill(preparations: Part[], expectedDigest?: string): AttemptResult["skill_audit"] {
  if (!expectedDigest) return undefined
  if (!preparations.length) return "not_observed"
  return preparations.every(part => {
    const receipt = readSelectionReceipt(part) as { prepared?: unknown; source?: unknown; skillRevision?: unknown } | null
    return part.state?.status === "completed" && receipt?.prepared === true &&
      receipt.source === "bundled" && receipt.skillRevision === expectedDigest
  }) ? "verified" : "mismatch"
}

export function agentCommand(config: EvalConfig, env: Record<string, string | undefined> = process.env): {
  mode: EvalConfig["agent"]["cliMode"]; cmd: string[]; cwd: string; env: Record<string, string>
} {
  const inherited = Object.entries(env).flatMap(([key, value]) =>
    value === undefined || droppedChildEnv.test(key) ? [] : [[key, value] as const],
  )
  const isolated: Record<string, string> = {
    ...(config.slotsFile && config.agent.cliMode === "binary" ? childEnvironment(env) : Object.fromEntries(inherited)),
    LOGINOM_AI_AGENT_CLI_PROFILE: config.profileDir,
    LOGINOM_AI_AGENT_PURE: "1",
    LOGINOM_AI_AGENT_DISABLE_PROJECT_CONFIG: "1",
    LOGINOM_AI_AGENT_DISABLE_CLAUDE_CODE_PROMPT: "1",
    ...(config.slotsFile ? { LOGINOM_AI_AGENT_EXPERIMENTAL_WEBSOCKETS: "false" } : {}),
    ...(config.slotsFile && config.auth ? { LOGINOM_AI_AGENT_SHARED_AUTH_DIR: config.auth.sharedDir } : {}),
  }
  if (config.slotsFile && config.agent.cliMode === "binary" &&
    Object.entries(isolated).some(([name, value]) => /^(?:https?_proxy|all_proxy)$/i.test(name) && value !== ""))
    isolated.NODE_USE_ENV_PROXY = "1"
  // The product CLI entry of OpenCode 2 (B2.7a4) reads its resources from LOGINOM_AI_AGENT_RESOURCES; the bundle
  // variable is what the process supervisor reads the browser from.
  if (config.agent.cliMode === "source")
    return {
      mode: "source" as const,
      cmd: ["bun", "run", "src/loginom-cli.ts"],
      cwd: path.join(repoRoot, "packages", "cli"),
      env: { ...isolated, LOGINOM_AI_AGENT_CLI_BUNDLE: config.agent.bundle, LOGINOM_AI_AGENT_RESOURCES: config.agent.bundle },
    }
  if (config.agent.cliMode === "binary") return { mode: "binary" as const, cmd: [config.agent.cliBin ?? "loginom-ai-agent-cli"], cwd: evalsRoot, env: isolated }
  return { mode: "fake" as const, cmd: ["bun", path.join(evalsRoot, "fixtures", "fake-cli.ts")], cwd: evalsRoot, env: isolated }
}
export type AgentCommand = ReturnType<typeof agentCommand> & { cleanupDir?: string; cleanupSecrets?: string[] }

export async function runAgent(input: {
  command: AgentCommand
  acceptanceProbe?: { condition: string; packagePath: string; inputSha256?: string }
  expectedSkillDigest?: string
  taskId: string
  model: string
  variant?: string
  prompt: string
  files: string[]
  workdir: string
  timeoutMs: number
  outDir: string
  profileDir?: string
  slotId?: string
  signal?: AbortSignal
}) {
  const args = [
    "run",
    "--headless",
    "--format",
    "json",
    "--model",
    input.model,
    "--variant",
    input.variant ?? "default",
    "--title",
    `eval-${input.taskId}`,
    ...input.files.flatMap((file) => ["--file", file]),
    "--dir",
    input.workdir,
    "--",
    input.prompt,
  ]
  if (input.command.mode === "source") throw new SandboxFailure("требуются EVAL_CLI_MODE=binary и EVAL_CLI_BIN")
  if (input.command.mode === "binary") {
    await assertProfileClean(input.profileDir ?? input.command.env.LOGINOM_AI_AGENT_CLI_PROFILE!)
      .catch(() => { throw new SandboxFailure("профиль не очищен или имеет незавершённое состояние") })
    await assertNoDebuggers()
  }
  const cmd = [...input.command.cmd, ...args]
  const boundary = input.command.mode === "binary" ? await sandboxCommand({ cmd, probe: input.acceptanceProbe !== undefined,
    profileDir: input.profileDir ?? input.command.env.LOGINOM_AI_AGENT_CLI_PROFILE!, workdir: input.workdir, env: input.command.env })
    .catch(() => { throw new SandboxFailure("не удалось подготовить binary CLI, профиль или mounts") }) : undefined
  const env: Record<string, string> = boundary?.env ?? { ...input.command.env, EVAL_TASK_ID: input.taskId }
  const processRun = await superviseProcess({
    cmd, cwd: boundary?.cwd ?? input.command.cwd,
    env, sandbox: boundary?.cmd, stdin: boundary && input.acceptanceProbe ?
      (input.acceptanceProbe.condition === "P5" ? input.acceptanceProbe.packagePath : JSON.stringify(input.acceptanceProbe)) : undefined,
    profileDir: input.profileDir, outDir: input.outDir, captureSecrets: input.command.cleanupSecrets,
    timeoutMs: input.timeoutMs, signal: input.signal,
    owner: { kind: "slot", id: input.slotId ?? input.profileDir ?? input.workdir },
  }).catch((error: unknown) => {
    if (boundary) throw new SandboxFailure("не удалось запустить или проверить процессы границы")
    throw error
  })
  const stdout = processRun.stdout
  const stderr = processRun.stderr
  const exitCode = processRun.exitCode
  const parsed = parseEvents(stdout, input.command.cleanupSecrets, input.expectedSkillDigest)
  const run = {
    exitCode,
    timeoutMs: input.timeoutMs,
    connectionEnvironment: { httpProxy: Boolean(env.HTTP_PROXY || env.http_proxy), httpsProxy: Boolean(env.HTTPS_PROXY || env.https_proxy),
      allProxy: Boolean(env.ALL_PROXY || env.all_proxy), noProxy: Boolean(env.NO_PROXY || env.no_proxy), nodeUseEnvProxy: env.NODE_USE_ENV_PROXY === "1" },
    timedOut: processRun.timedOut,
    interrupted: processRun.interrupted,
    startedAt: processRun.startedAt,
    durationMs: processRun.durationMs,
    // Session/artifact/revision bindings are used by cleanup and evidence readers.
    ...parsed,
    ...redactKnownSecrets({ finalText: parsed.finalText, errors: parsed.errors, errorTexts: parsed.errorTexts }, input.command.cleanupSecrets ?? []),
    tools: parsed.tools.map(tool => ({ ...tool, error: redactKnownSecrets(tool.error, input.command.cleanupSecrets ?? []) })),
    processCleanup: processRun.processCleanup,
    sandboxError: processRun.sandboxError,
    failureKind: failureKind({ exitCode, errors: parsed.errors, errorTexts: parsed.errorTexts, stderr }),
    stderrHead: redactKnownSecrets(stderr, input.command.cleanupSecrets ?? []).split("\n").slice(0, 20).join("\n"),
  }
  await Bun.write(path.join(input.outDir, "run.json"), JSON.stringify(run, null, 2)).catch(() => {
    run.processCleanup.status = "failed"
    run.processCleanup.error ??= "Agent run evidence persistence failed"
  })
  return run
}
export type AgentRun = Awaited<ReturnType<typeof runAgent>>

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function packagePath(receipt: unknown) {
  const value = receipt as { output?: { package_ref?: { path?: unknown } }; package_ref?: { path?: unknown } } | undefined
  const found = value?.output?.package_ref?.path ?? value?.package_ref?.path
  return typeof found === "string" ? found : undefined
}

// Dock может добавлять отдельные JSON-документы после квитанции сохранения.
function firstJsonObject(output: string): unknown {
  const text = output.trimStart()
  if (!text.startsWith("{")) return undefined
  let depth = 0
  let quoted = false
  let escaped = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quoted) {
      if (escaped) escaped = false
      else if (char === "\\") escaped = true
      else if (char === '"') quoted = false
      continue
    }
    if (char === '"') quoted = true
    if (char === "{" || char === "[") depth++
    if (char === "}" || char === "]") depth--
    if (depth === 0) return parseJson(text.slice(0, index + 1))
  }
  return undefined
}

function targetType(input: Record<string, unknown> | undefined) {
  const target = input?.target as { type?: unknown } | undefined
  return typeof target?.type === "string" ? target.type : undefined
}

// Квитанции узлов идут судье целиком, но ограничены: длинные усекаются, при переполнении отбрасываются старшие.
function truncateReceipts(receipts: string[]) {
  const limited = receipts.map((receipt) =>
    receipt.length > receiptLimit ? `${receipt.slice(0, receiptLimit)}…[truncated]` : receipt,
  )
  const kept: string[] = []
  let total = 0
  for (const receipt of [...limited].reverse()) {
    if (total + receipt.length > receiptsLimit) break
    kept.unshift(receipt)
    total += receipt.length
  }
  return { kept, dropped: limited.length - kept.length }
}
