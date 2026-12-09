import { createHash } from "node:crypto"
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises"
import path from "node:path"
import { childEnvironment } from "../child-environment"
import { superviseProcess, type ProcessCleanup } from "../process-supervisor"
import { assertNoDebuggers, sandboxCommand } from "../sandbox"
import { runObservedTui, runScenarioTui, withScenarioTerminal } from "./scn-02-cli"
import type { openStudioDisplay, WindowObservation } from "./scn-02-observer"
import type { GraphObservation } from "./scn-02"

export const model = "openai/gpt-6.2-sol"
export const variant = "medium"
export const modelTimeoutMs = 1_800_000
export const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")

export type Account = { url: string; username: string; password: string }

export class ProcessCleanupUnconfirmed extends Error {
  constructor(readonly stage: string, readonly receipt: ProcessCleanup | null, cause?: unknown) {
    super(`${stage}: CLI process cleanup unconfirmed`, { cause })
  }
}

export async function installedCli(binary: string, commit: string) {
  const executable = await realpath(binary).catch(() => { throw Error("STUDIO_EVAL_CLI: executable unavailable") })
  const install = path.dirname(path.dirname(executable))
  const manifest = await Bun.file(path.join(install, "cli-manifest.json")).json().catch(() => {
    throw Error("STUDIO_EVAL_CLI: installation manifest unavailable")
  })
  if (manifest.metadata?.sourceDirty !== false)
    throw Error("STUDIO_EVAL_CLI: installation manifest must attest a clean source tree")
  const digest = sha256(await readFile(executable))
  if (!/^[0-9a-f]{40}$/.test(commit) || manifest.metadata?.sourceCommit !== commit ||
    !manifest.files?.some((file: { path: string; sha256: string }) =>
      file.path === path.relative(install, executable) && file.sha256 === digest))
    throw Error("STUDIO_EVAL_CLI: source SHA or binary digest disagrees with installation manifest")
  return { executable, version: String(manifest.metadata.version), digest }
}

export async function prepareAgent(root: string, binary: string, account: Account, authFile: string) {
  const profile = path.join(root, "profile")
  const workspace = path.join(root, "workspace")
  await mkdir(profile, { mode: 0o700 })
  await mkdir(workspace, { mode: 0o700 })

  const auth = await Bun.file(authFile).json().catch(() => { throw Error("OAuth: prepared auth.json unavailable") })
  // Use the existing OAuth login in a fresh profile. Require a live access token so
  // a disposable profile never rotates the shared login's refresh token.
  if (auth?.openai?.type !== "oauth" || typeof auth.openai.access !== "string" ||
    !(auth.openai.expires > Date.now() + modelTimeoutMs + 10 * 60_000))
    throw Error("OAuth: refresh the prepared OpenAI login before running the eval")
  const openai = { ...auth.openai, refresh: "" }

  await assertNoDebuggers()
  const env = {
    ...childEnvironment(process.env),
    LOGINOM_AI_AGENT_CLI_PROFILE: profile,
    LOGINOM_AI_AGENT_PURE: "1",
    LOGINOM_AI_AGENT_DISABLE_PROJECT_CONFIG: "1",
    LOGINOM_AI_AGENT_DISABLE_CLAUDE_CODE_PROMPT: "1",
    LOGINOM_AI_AGENT_EXPERIMENTAL_WEBSOCKETS: "false",
  }
  async function invoke(stage: string, args: string[], stdin: string | ReadableStream<Uint8Array>, timeoutMs: number,
    visual?: { display: Awaited<ReturnType<typeof openStudioDisplay>>; stdout: WritableStream<Uint8Array>; signal: AbortSignal }) {
    const cmd = [binary, ...args]
    const sandbox = await sandboxCommand({ cmd, profileDir: profile, workdir: workspace, env })
    const boundary = visual ? withScenarioTerminal(sandbox, visual.display) : sandbox
    const result = await superviseProcess({
      cmd, cwd: sandbox.cwd, env: boundary.env, sandbox: boundary.cmd, profileDir: profile,
      stdin, timeoutMs, terminal: Boolean(visual), stdout: visual?.stdout, signal: visual?.signal, captureSecrets: [account.password, openai.access],
    }).catch((cause: unknown) => { throw new ProcessCleanupUnconfirmed(stage, null, cause) })
    if (result.processCleanup.status !== "confirmed")
      throw new ProcessCleanupUnconfirmed(stage, result.processCleanup)
    if (result.timedOut) throw Error(`${stage}: exceeded ${timeoutMs / 1000}s`)
    if (result.sandboxError) throw Error(`${stage}: bubblewrap boundary failed`)
    if (!result.processCleanup.capture_complete) throw Error(`${stage}: CLI output capture failed`)
    return result
  }

  const setup = await invoke("loginom setup", ["loginom", "setup", "--headless", "--stdin-json", "--format", "json"],
    JSON.stringify(account), 180_000)
  if (setup.exitCode !== 0)
    throw Error(`loginom setup: CLI exit ${setup.exitCode}${codesSuffix(setup.stdout + setup.stderr)}`)
  const connection = parseJson(setup.stdout, "loginom setup")
  if (connection.browser?.state !== "verified") {
    const status = [connection.state, connection.browser?.state, connection.browser?.failure, connection.browser?.lastCheck?.failure]
      .filter((value): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]{1,60}$/u.test(value))
    throw Error(`loginom setup: browser connection was not verified (${status.join(", ") || "state unavailable"})`)
  }
  await mkdir(path.join(profile, "data"), { recursive: true, mode: 0o700 })
  await mkdir(path.join(profile, "config"), { recursive: true, mode: 0o700 })
  await writeFile(path.join(profile, "data/auth.json"), JSON.stringify({ openai }), { mode: 0o600 })
  await writeFile(path.join(profile, "config/loginom-ai-agent.json"), JSON.stringify({
    provider: { openai: { models: { "gpt-6.2-sol": {
      name: "GPT-6.2 Sol", reasoning: true, tool_call: true, limit: { context: 400000, output: 128000 },
      variants: { medium: { reasoningEffort: "medium" } },
    } } } },
  }), { mode: 0o600 })

  const run = async (prompt: string) => {
    const result = await invoke("model", ["run", "--headless", "--format", "json", "--dir", workspace, "--model", model,
      "--variant", variant, "--dangerously-skip-permissions"], prompt, modelTimeoutMs)
    return readModelReply(result.stdout, result.exitCode)
  }
  const visualTurn = async (openingPrompt: string, prompt: string) => {
    await mkdir(path.join(profile, "state"), { recursive: true, mode: 0o700 })
    await writeFile(path.join(profile, "state/model.json"), JSON.stringify({
      recent: [], favorite: [], variant: { [model]: variant },
    }), { mode: 0o600 })
    return {
      root, profile, model, variant, prompt, limitMs: modelTimeoutMs,
      start: (display: Awaited<ReturnType<typeof openStudioDisplay>>, stdin: ReadableStream<Uint8Array>,
        stdout: WritableStream<Uint8Array>, signal: AbortSignal) =>
        invoke("model", [workspace, "--no-headless", "--model", model, "--dangerously-skip-permissions",
          "--prompt", openingPrompt], stdin, modelTimeoutMs, { display, stdout, signal }),
    }
  }
  const scenario = async (openingPrompt: string, prompt: string, fixture: GraphObservation,
    onObservation: (value: WindowObservation) => void,
    matchesFixture?: (saved: GraphObservation, opened: GraphObservation) => boolean) =>
    runScenarioTui({ ...await visualTurn(openingPrompt, prompt), fixture, onObservation, matchesFixture })
  const observe = async <Observation>(openingPrompt: string, prompt: string,
    begin: (display: Awaited<ReturnType<typeof openStudioDisplay>>) => Promise<() => Promise<Observation>>) =>
    runObservedTui(await visualTurn(openingPrompt, prompt), begin)
  return { run, scenario, observe }

}

type ModelEvent = {
  type: string
  part?: { reason?: string; tokens?: { output: number }; text?: string; tool?: string }
  error?: { name?: string }
}

export function readModelReply(output: string, cliExitCode: number) {
  const events: ModelEvent[] = output.trim().split("\n").map(line => parseJson(line, "model"))
  const cliErrorCodes = events.filter(event => event.type === "error").map(event => event.error?.name ?? "UNKNOWN")
  // The standalone CLI reports unresolved tool failures after a completed model turn.
  // Studio verification, together with the final reply, decides this functional outcome.
  const completedWithToolFailure = cliExitCode === 1 && cliErrorCodes.length > 0 &&
    cliErrorCodes.every(code => code === "CLI_TOOL_FAILED")
  if (!completedWithToolFailure && (cliExitCode !== 0 || cliErrorCodes.length))
    throw Error(`model: CLI exit ${cliExitCode}${codesSuffix(output)}`)

  const lastTool = events.findLastIndex(event => event.type === "tool_use")
  const finalEvents = events.slice(lastTool + 1)
  const reply = finalEvents.filter(event => event.type === "text").map(event => event.part?.text ?? "").join("\n")
  if (!reply.trim() || !finalEvents.some(event => event.type === "step_finish" &&
    event.part?.reason === "stop" && (event.part.tokens?.output ?? 0) > 0))
    throw Error("model: final reply with a completed model turn was not observed")

  const storageTools = events.filter(event => event.type === "tool_use").map(event => event.part?.tool)
    .filter((name): name is string => typeof name === "string" && /^loginom_dock_storage_[a-z_]+$/u.test(name))
  return { reply, storageTools, cliExitCode, cliErrorCodes }
}

function codesSuffix(output: string) {
  const codes = [...new Set(output.match(/\b(?:CLI_[A-Z_]{5,}|LOGINOM_[A-Z_]{5,}|ERR_[A-Z_]{5,}|PROFILE_[A-Z_]{5,}|EACCES|ENOENT|EPERM)\b/gu) ?? [])]
  return codes.length ? ` (${codes.join(", ")})` : ""
}

function parseJson(text: string, stage: string) {
  try {
    return JSON.parse(text)
  } catch {
    throw Error(`${stage}: invalid JSON output`)
  }
}
