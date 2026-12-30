import { expect, test } from "bun:test"
import os from "node:os"
import path from "node:path"
import { cp, mkdir, mkdtemp, readdir, rm, symlink, lstat } from "node:fs/promises"
import { parseArtifactSource } from "../src/artifact"
import { agentCommand } from "../src/cli"
import { evalsRoot, loadConfig } from "../src/config"
import { gitInfo } from "../src/preflight"
import { afterAttempt, main, redact, runAttempt, stamp } from "../src/run"
import type { RunSummary } from "../src/report"
import { loadTasks, rubricHash } from "../src/task"
import { readStartupCleanup } from "../src/startup-reconciliation"
import { evaluationContractHash } from "../src/evaluation"
import { createJudgeGate, judgeInfo } from "../src/judge"

test("runAttempt persists generation before delayed judge", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evals-generation-checkpoint-"))
  const config = { ...loadConfig(["--dry-run"], { EVAL_WORKSPACE_ROOT: path.join(root, "workspace") }), skipJudge: false }
  const [task] = await loadTasks(config.tasksDir, ["group-sum-qty"])
  const trace = path.join(root, "judge.jsonl")
  const judge = { command: [process.execPath, path.join(evalsRoot, "fixtures/fake-codex.ts"), "--gate-log", trace, "--delay-ms", "700"],
    model: "fake", reasoning: "high", timeoutMs: 30_000, passThreshold: 70 }
  const hash = evaluationContractHash({ rubric_hash: await rubricHash([task!]), judge: await judgeInfo({ judge }), pass_threshold: judge.passThreshold })
  const runDir = path.join(root, "results")
  const running = runAttempt({ config, command: agentCommand(config), source: parseArtifactSource(config.artifactSource, config.loginom),
    task: task!, attempt: 1, runId: "checkpoint", runDir, signal: new AbortController().signal, profileRecovered: false,
    skipJudge: false, judge, evaluationHash: hash })
  try {
    const startedAt = Date.now()
    while (!await Bun.file(trace).exists() && Date.now() - startedAt < 5_000) await Bun.sleep(10)
    expect(await Bun.file(trace).text()).toContain('"kind":"start"')
    expect(await Bun.file(trace).text()).not.toContain('"kind":"end"')
    const file = path.join(runDir, task!.id, "1/result.json")
    const saved = await Bun.file(file).json()
    expect(saved).toMatchObject({ task_id: task!.id, attempt: 1, status: "completed", exit_code: 0,
      session_id: "ses_fixture01", package_path: expect.any(String), artifact_origin: "receipt",
      evaluation_contract_hash: hash, judge_status: "skipped", judge_attempts: 1, score: null, pass: null })
    expect(saved.cost).toBeGreaterThan(0)
    expect(saved.environment_cleanup.status).not.toBe("confirmed")
    expect(await Bun.file(path.join(runDir, "summary.json")).exists()).toBe(false)
    const finished = await running
    expect(finished.result).toMatchObject({ judge_status: "scored", pass: true, score: 100, evaluation_contract_hash: hash })
    expect(await Bun.file(file).json()).toEqual(finished.result)
  } finally {
    await running
    await rm(root, { recursive: true, force: true })
  }
})

test("runAttempt keeps scored FAIL when a secondary judge log cannot be written", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evals-judge-log-failure-"))
  try {
    const config = { ...loadConfig(["--dry-run"], { EVAL_WORKSPACE_ROOT: path.join(root, "workspace") }), skipJudge: false }
    const [task] = await loadTasks(config.tasksDir, ["group-sum-qty"])
    const runDir = path.join(root, "results")
    const outDir = path.join(runDir, task!.id, "1")
    const trace = path.join(root, "judge.jsonl")
    await mkdir(path.join(outDir, "judge-events-1.jsonl"), { recursive: true })
    const finished = await runAttempt({ config, command: agentCommand(config), source: parseArtifactSource(config.artifactSource, config.loginom),
      task: task!, attempt: 1, runId: "log-failure", runDir, signal: new AbortController().signal, profileRecovered: false,
      skipJudge: false, judgeGate: createJudgeGate(), judge: {
        command: [process.execPath, path.join(evalsRoot, "fixtures/fake-codex.ts"), "--gate-log", trace],
        model: "fake", reasoning: "high", timeoutMs: 30_000, passThreshold: 70, env: { FAKE_CODEX_VERDICT: "fail" } } })
    expect(finished.result).toMatchObject({ status: "completed", judge_status: "scored", score: 0, pass: false, judge_attempts: 1 })
    expect(finished.result).not.toHaveProperty("judge_cleanup_unconfirmed")
    expect(finished.stop).toBe(false)
    expect(await Bun.file(path.join(outDir, "result.json")).json()).toEqual(finished.result)
    expect((await Bun.file(trace).text()).trim().split("\n").map(line => JSON.parse(line)).filter(row => row.kind === "start")).toHaveLength(1)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("runAttempt: startup accepts the emitted cleanup receipt", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evals-attempt-startup-receipt-"))
  try {
    const config = loadConfig(["--dry-run"], { EVAL_WORKSPACE_ROOT: path.join(root, "workspace"), EVAL_PROFILE_DIR: path.join(root, "profile") })
    const [task] = await loadTasks(config.tasksDir, ["calc-data-double"])
    const runDir = path.join(root, "results")
    await runAttempt({ config, command: agentCommand(config), source: parseArtifactSource(config.artifactSource, config.loginom),
      task: task!, attempt: 1, runId: "startup", runDir, signal: new AbortController().signal, profileRecovered: false, skipJudge: true })
    expect(await readStartupCleanup(path.join(runDir, task!.id, "1/cleanup.json"), process.pid))
      .toMatchObject({ status: "confirmed", capture_complete: true, unknownProcesses: [] })
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("main: unfinished v2 admission cannot fall through to legacy dispatch", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evals-v2-admission-"))
  try {
    await expect(main(["--dry-run", "--only", "group-sum-qty"], {
      EVAL_SLOTS_FILE: path.join(root, "slots.json"), EVAL_RESULTS_DIR: path.join(root, "results"), EVAL_WORKSPACE_ROOT: path.join(root, "workspace"),
    })).rejects.toThrow("SLOTS_ADMISSION_UNAVAILABLE")
    expect(await readdir(root)).toEqual([])
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("main: real slots require a recorded resource budget before reading private config or dispatch", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evals-slot-budget-admission-"))
  try {
    await expect(main([], { EVAL_SLOTS_FILE: path.join(root, "slots.json"), EVAL_CLI_MODE: "binary", EVAL_CLI_BIN: "/pinned/cli",
      EVAL_AGENT_MODEL: "openai/gpt-6-luna", JUDGE_MODEL: "gpt-6-sol", LOGINOM_DOCK_API_KEY: "canary" }))
      .rejects.toThrow("RESOURCE_BUDGET_REQUIRED")
    expect(await readdir(root)).toEqual([])
  } finally { await rm(root, { recursive: true }) }
})

test("runAttempt: paths сохраняет вложенные входы без --file и раскрывает внутренний symlink", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evals-staged-paths-"))
  try {
    const root = path.join(directory, "tasks/group-sum-qty")
    await cp(path.join(evalsRoot, "tasks/group-sum-qty"), root, { recursive: true })
    const inputs = ["data/Первый #1/sales.csv", "data/Второй %2/sales.csv"]
    await mkdir(path.dirname(path.join(root, inputs[0]!)), { recursive: true })
    await symlink(path.join(root, "data/sales.csv"), path.join(root, inputs[0]!))
    await Bun.write(path.join(root, inputs[1]!), "amount\n7\n")
    const raw = await Bun.file(path.join(root, "task.json")).json()
    await Bun.write(path.join(root, "task.json"), JSON.stringify({ ...raw, input_mode: "paths", inputs,
      prompt: inputs.map(rel => `{{INPUT_ROOT}}/${rel}`).join(" и ") }))
    const [task] = await loadTasks(path.dirname(root))
    const config = loadConfig(["--dry-run"], { EVAL_WORKSPACE_ROOT: path.join(directory, "workspace") })
    const command = agentCommand(config)
    const argsFile = path.join(directory, "args.json")
    const input = { config, command: { ...command, env: { ...command.env, EVAL_FAKE_ARGS_FILE: argsFile } },
      source: parseArtifactSource(config.artifactSource, config.loginom), task: task!, attempt: 1, runId: "paths",
      runDir: path.join(directory, "results"), signal: new AbortController().signal, profileRecovered: false, skipJudge: true }
    const { result } = await runAttempt(input)
    const workdir = path.join(config.agent.workspaceRoot, "paths/group-sum-qty/1")
    const args = await Bun.file(argsFile).json()
    expect(result.status).toBe("completed")
    expect(args).not.toContain("--file")
    expect(args.at(-1)).not.toContain("{{INPUT_ROOT}}")
    expect(await Bun.file(path.join(directory, "results/group-sum-qty/1/inputs.json")).json()).toMatchObject({ passed: true })
    for (const rel of inputs) {
      expect(args.at(-1)).toContain(path.join(workdir, rel))
      expect(await Bun.file(path.join(workdir, rel)).text()).toBe(await Bun.file(path.join(root, rel)).text())
      expect((await lstat(path.join(workdir, rel))).isSymbolicLink()).toBe(false)
    }
    await mkdir(path.join(directory, "results/group-sum-qty/2/inputs.json"), { recursive: true })
    const refused = await runAttempt({ ...input, attempt: 2 })
    expect(refused.result).toMatchObject({ status: "completed", package_path: result.package_path,
      environment_cleanup: { status: "failed" } })
    expect(refused.stop).toBe(true)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test.each(["write", "delete"])("runAttempt: paths фиксирует %s входа и не вызывает судью", async (change) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evals-changed-paths-"))
  try {
    const config = loadConfig(["--dry-run"], { EVAL_WORKSPACE_ROOT: path.join(directory, "workspace") })
    const [task] = await loadTasks(config.tasksDir, ["group-sum-qty"])
    const command = agentCommand(config)
    const argsFile = path.join(directory, "args.json")
    const pending = runAttempt({ config, command: { ...command, env: { ...command.env,
      EVAL_FAKE_ARGS_FILE: argsFile, EVAL_FAKE_SLEEP_MS: "500" } },
      source: parseArtifactSource(config.artifactSource, config.loginom), task: { ...task!, inputMode: "paths" },
      attempt: 1, runId: "changed", runDir: path.join(directory, "results"), signal: new AbortController().signal,
      profileRecovered: false, skipJudge: false,
      judge: { command: ["bun", path.join(evalsRoot, "fixtures/fake-codex.ts")], model: "fake", reasoning: "high", timeoutMs: 5000, passThreshold: 70 } })
    const deadline = Date.now() + 5000
    while (!(await Bun.file(argsFile).exists()) && Date.now() < deadline) await Bun.sleep(5)
    expect(await Bun.file(argsFile).exists()).toBe(true)
    const staged = path.join(config.agent.workspaceRoot, "changed/group-sum-qty/1/data/sales.csv")
    if (change === "write") await Bun.write(staged, "changed")
    if (change === "delete") await rm(staged)
    const { result } = await pending
    expect(result).toMatchObject({ status: "failed", pass: false, judge_status: "skipped", judge_attempts: 0,
      checklist: [{ id: "inputs-unchanged", passed: false, evidence: "inputs.json" }] })
    expect(result.errors.join(" ")).toContain("INPUTS_CHANGED")
    const evidence = await Bun.file(path.join(directory, "results/group-sum-qty/1/inputs.json")).json()
    expect(evidence.passed).toBe(false)
    expect(evidence.before).not.toBe(evidence.after)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test("runAttempt: live binary без выделенного Loginom останавливается до агента и судьи", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evals-storage-admission-run-"))
  try {
    await mkdir(path.join(directory, "profile"))
    const dry = loadConfig(["--dry-run"], { EVAL_WORKSPACE_ROOT: path.join(directory, "workspace") })
    const config = { ...dry, dryRun: false, profileDir: path.join(directory, "profile"),
      agent: { ...dry.agent, cliMode: "binary" as const, cliBin: "/usr/bin/false" } }
    const [task] = await loadTasks(path.join(evalsRoot, "tasks"), ["group-sum-qty"])
    const { result, stop } = await runAttempt({ config, command: agentCommand(config),
      source: parseArtifactSource(`dir:${directory}`, config.loginom), task: task!, attempt: 1,
      runId: "storage", runDir: path.join(directory, "results"), signal: new AbortController().signal,
      profileRecovered: false, skipJudge: false })
    expect(result.status).toBe("harness_error")
    expect(result.harness_error).toContain("выделенный Docker-контейнер")
    expect(result.judge_attempts).toBe(0)
    expect(result.session_id).toBeNull()
    expect(stop).toBe(true)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test("runAttempt: отказ подготовки границы до dispatch даёт harness_error и stop без судьи", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evals-boundary-admission-"))
  try {
    await mkdir(path.join(directory, "profile"))
    const dry = loadConfig(["--dry-run"], { EVAL_WORKSPACE_ROOT: path.join(directory, "workspace") })
    const config = { ...dry, profileDir: path.join(directory, "profile"),
      agent: { ...dry.agent, cliMode: "binary" as const, cliBin: path.join(directory, "missing-cli") } }
    const [task] = await loadTasks(path.join(evalsRoot, "tasks"), ["group-sum-qty"])
    const { result, stop } = await runAttempt({ config, command: agentCommand(config),
      source: parseArtifactSource(config.artifactSource, config.loginom), task: task!, attempt: 1,
      runId: "boundary", runDir: path.join(directory, "results"), signal: new AbortController().signal,
      profileRecovered: false, skipJudge: false })
    expect(result.status).toBe("harness_error")
    expect(result.judge_status).toBe("skipped")
    expect(result.judge_attempts).toBe(0)
    expect(stop).toBe(true)
    expect(result.harness_error).toContain("Изоляция")
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test("afterAttempt: сохраняет БД сессии в закрытом архиве перед следующим dispatch", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evals-attempt-history-"))
  try {
    const profileDir = path.join(directory, "profile")
    await mkdir(profileDir)
    const config = { ...loadConfig(["--dry-run"], { EVAL_WORKSPACE_ROOT: path.join(directory, "workspace") }), profileDir }
    const command = agentCommand(config)
    await Bun.write(path.join(profileDir, "data/loginom-ai-agent.db"), "session evidence")
    const [task] = await loadTasks(config.tasksDir, ["calc-data-double"])
    const runDir = path.join(directory, "results")
    const { result } = await runAttempt({ config, command, source: parseArtifactSource(config.artifactSource, config.loginom),
      task: task!, attempt: 1, runId: "history", runDir, signal: new AbortController().signal, profileRecovered: false, skipJudge: true })
    const out = path.join(runDir, task!.id, "1")
    expect(await afterAttempt(config, { ...command, cleanupDir: path.join(out, "management") }, result, out)).not.toHaveProperty("stop")
    const cleanup = await Bun.file(path.join(out, "cleanup.json")).json()
    const history = cleanup.stages.find((stage: { stage: string }) => stage.stage === "profile_history")
    expect(history).toHaveProperty("path")
    expect(await Bun.file(path.join(history.path, "data/loginom-ai-agent.db")).text()).toBe("session evidence")
    expect(await Bun.file(path.join(profileDir, "data/loginom-ai-agent.db")).exists()).toBe(false)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test("main --dry-run --repeat 2: статусы по фикстурам, попытки в подпапках, summary без судьи", async () => {
  const result = await main(["--dry-run", "--repeat", "2", "--label", "dry"])
  const runDir = result.runDir
  try {
    expect(result.code).toBe(0)
    const summary = (await Bun.file(path.join(runDir!, "summary.json")).json()) as RunSummary
    expect(summary.label).toBe("dry")
    expect(summary.config.repeat).toBe(2)
    expect(summary.config.parallel).toBe(1)
    expect(summary.slots).toMatchObject([{ id: "default", username: "user", state: "planned", liveQualified: false }])
    expect(summary.metrics.total).toBe(6)
    expect(summary.metrics.completed).toBe(2)
    expect(summary.metrics.mean_score).toBeNull()
    expect(summary.judge).toBeNull()
    const byTask = Object.fromEntries(summary.tasks.map((task) => [task.id, task]))
    const attempts = byTask["group-sum-qty"]!.attempts
    expect(attempts.map((item) => item.status)).toEqual(["completed", "completed"])
    expect(attempts.map((item) => item.slot_id)).toEqual(["default", "default"])
    expect(attempts[0]!.artifact_origin).toBe("receipt")
    expect(attempts[0]!.judge_status).toBe("skipped")
    expect(Object.keys(attempts[0]!).includes("stop")).toBe(false)
    expect(byTask["filter-active-rows"]!.attempts[0]).toMatchObject({ status: "failed", exit_code: 1, failure_kind: "tool", score: null, judge_status: "skipped" })
    expect(byTask["calc-data-double"]!.attempts[0]).toMatchObject({ status: "no_artifact", score: null, pass: null, judge_status: "skipped" })
    expect(await Bun.file(path.join(runDir!, "group-sum-qty", "2", "artifact", "package.lgp")).exists()).toBe(true)
    expect(await Bun.file(path.join(runDir!, "group-sum-qty", "1", "prompt.txt")).text()).toContain("Сохрани готовый пакет как")
    expect(await Bun.file(path.join(runDir!, "report.md")).exists()).toBe(true)
    const config = await Bun.file(path.join(runDir!, "config.json")).json()
    expect(config.dock.apiKey).toBe("<unset>")
  } finally {
    if (runDir) await rm(runDir, { recursive: true, force: true })
  }
}, 60_000)

test("stamp: YYYYMMDD-HHmmss", () => {
  expect(stamp(new Date("2026-09-18T12:34:56.789Z"))).toBe("20260918-123456")
})

test("main --dry-run: совпавшие время и SHA не перезаписывают прежние результаты", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evals-run-collision-"))
  try {
    const git = await gitInfo()
    const now = Date.now()
    const previous = Array.from({ length: 41 }, (_, index) => path.join(directory, "results",
      `${stamp(new Date(now + (index - 20) * 1000))}-${git?.sha ?? "nogit"}${git?.dirty ? "-dirty" : ""}`))
    await Promise.all(previous.map(async (dir) => {
      await mkdir(dir, { recursive: true })
      await Bun.write(path.join(dir, "config.json"), "previous config")
      await Bun.write(path.join(dir, "summary.json"), "previous summary")
    }))
    const result = await main(["--dry-run", "--only", "group-sum-qty", "--label", "new run"], {
      EVAL_RESULTS_DIR: path.join(directory, "results"), EVAL_WORKSPACE_ROOT: path.join(directory, "workspace"),
    })
    expect(result.code).toBe(0)
    expect(previous).not.toContain(result.runDir)
    const summary = await Bun.file(path.join(result.runDir, "summary.json")).json() as RunSummary
    expect(summary.run_id).toBe(path.basename(result.runDir))
    expect(summary.label).toBe("new run")
    await Promise.all(previous.map(async (dir) => {
      expect(await Bun.file(path.join(dir, "config.json")).text()).toBe("previous config")
      expect(await Bun.file(path.join(dir, "summary.json")).text()).toBe("previous summary")
    }))
  } finally { await rm(directory, { recursive: true, force: true }) }
}, 30_000)

test("main --dry-run: параллельные прогоны сохраняют отдельные результаты и workspace", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evals-parallel-runs-"))
  try {
    const runs = await Promise.all(["first", "second"].map(async (label) => ({ label,
      ...await main(["--dry-run", "--only", "group-sum-qty", "--label", label], {
        EVAL_RESULTS_DIR: path.join(directory, "results"), EVAL_WORKSPACE_ROOT: path.join(directory, "workspace"),
      }),
    })))
    expect(new Set(runs.map((run) => run.runDir)).size).toBe(runs.length)
    await Promise.all(runs.map(async (run) => {
      expect(run.code).toBe(0)
      const summary = await Bun.file(path.join(run.runDir, "summary.json")).json() as RunSummary
      expect(summary.label).toBe(run.label)
      expect(summary.run_id).toBe(path.basename(run.runDir))
      expect((await Bun.file(path.join(run.runDir, "config.json")).json()).label).toBe(run.label)
      expect(await Bun.file(path.join(directory, "workspace", summary.run_id, "group-sum-qty/1/sales.csv")).text())
        .toBe(await Bun.file(path.join(evalsRoot, "tasks/group-sum-qty/data/sales.csv")).text())
    }))
  } finally { await rm(directory, { recursive: true, force: true }) }
}, 30_000)

test("main: failed cleanup пишет summary/result/report, сохраняет качество и не запускает второй кейс", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evals-pipeline-"))
  const profile = path.join(directory, "profile")
  const tasks = path.join(directory, "tasks")
  const server = Bun.serve({ port: 0, fetch: () => Response.json({ status: "ok", result: { revision: "fixture" } }) })
  try {
    for (const id of ["a-cleanup-failure", "b-next"]) {
      await cp(path.join(evalsRoot, "tasks/calc-data-double"), path.join(tasks, id), { recursive: true })
      const file = path.join(tasks, id, "task.json")
      await Bun.write(file, JSON.stringify({ ...await Bun.file(file).json(), id }))
    }
    const env = { EVAL_CLI_MODE: "fake", EVAL_AGENT_MODEL: "fake/model", EVAL_PROFILE_DIR: profile,
      EVAL_RESULTS_DIR: path.join(directory, "results"), EVAL_WORKSPACE_ROOT: path.join(directory, "workspace"),
      EVAL_ARTIFACT_SOURCE: `dir:${path.join(evalsRoot, "fixtures/storage")}`, LOGINOM_DOCK_API_KEY: "fixture-key",
      LOGINOM_URL: `http://127.0.0.1:${server.port}`, LOGINOM_DOCK_BASE_URL: `http://127.0.0.1:${server.port}`,
      EVAL_AGENT_PROVIDER_ID: "fake", EVAL_AGENT_PROVIDER_BASE_URL: "http://fixture", EVAL_AGENT_PROVIDER_API_KEY: "fixture-provider",
      EVAL_AGENT_PROVIDER_MODEL_ID: "model" }
    expect(loadConfig(["--skip-judge"], env).profileDir).toBe(profile)
    const run = await main(["--skip-judge", "--tasks", tasks], env)
    expect(run.code).toBe(1)
    const summary = await Bun.file(path.join(run.runDir, "summary.json")).json() as RunSummary
    expect(summary.stopped_reason).not.toBeNull()
    expect(summary.tasks[0]!.attempts[0]).toMatchObject({ status: "no_artifact", session_id: "ses_fixture03",
      environment_cleanup: { status: "failed" }, tokens: { input: 400 } })
    expect(summary.tasks[1]!.attempts).toEqual([])
    expect(summary.metrics.total).toBe(1)
    expect(summary.metrics.environment_cleanup_error_count).toBe(1)
    expect(await Bun.file(path.join(run.runDir, "report.md")).exists()).toBe(true)
    expect(await Bun.file(path.join(run.runDir, "a-cleanup-failure/1/result.json")).json()).toEqual(summary.tasks[0]!.attempts[0])
    expect(await Bun.file(path.join(`${profile}.harness-lease`, "owner.json")).exists()).toBe(true)
  } finally { server.stop(true); await rm(directory, { recursive: true, force: true }) }
})

// OpenCode 2 keeps provider keys in the profile's database: each attempt's run creates a new one after the archive, and
// it imports data/auth.json (B2.7b2). The key is checked on such a database, after the history left in the profile.
test("main: ключ провайдера проверяется на новой базе, после архива оставшейся истории", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evals-auth-database-"))
  const profile = path.join(directory, "profile")
  const tasks = path.join(directory, "tasks")
  const server = Bun.serve({ port: 0, fetch: () => Response.json({ status: "ok", result: { revision: "fixture" } }) })
  try {
    await cp(path.join(evalsRoot, "tasks/calc-data-double"), path.join(tasks, "key-check"), { recursive: true })
    const file = path.join(tasks, "key-check", "task.json")
    await Bun.write(file, JSON.stringify({ ...await Bun.file(file).json(), id: "key-check" }))
    await Bun.write(path.join(profile, "data/loginom-ai-agent.db"), "leftover database")
    await Bun.write(path.join(profile, "data/auth.json"), JSON.stringify({ fake: { type: "api", key: "fixture-provider-key" } }))
    const env = { EVAL_CLI_MODE: "fake", EVAL_AGENT_MODEL: "fake/model", EVAL_PROFILE_DIR: profile,
      EVAL_RESULTS_DIR: path.join(directory, "results"), EVAL_WORKSPACE_ROOT: path.join(directory, "workspace"),
      EVAL_ARTIFACT_SOURCE: `dir:${path.join(evalsRoot, "fixtures/storage")}`, LOGINOM_DOCK_API_KEY: "fixture-key",
      LOGINOM_URL: `http://127.0.0.1:${server.port}`, LOGINOM_DOCK_BASE_URL: `http://127.0.0.1:${server.port}` }
    const run = await main(["--skip-judge", "--tasks", tasks], env)
    const summary = await Bun.file(path.join(run.runDir, "summary.json")).json() as RunSummary
    expect(summary.stopped_reason).toBeNull()
    expect(summary.tasks[0]!.attempts).toHaveLength(1)
    const archives = (await readdir(`${profile}.history`)).sort()
    const databases = await Promise.all(archives.map((name) => Bun.file(path.join(`${profile}.history`, name, "data/loginom-ai-agent.db")).text()
      .catch(() => null)))
    const archived = (prefix: string) => databases[archives.findIndex((name) => name.startsWith(`${path.basename(run.runDir)}-${prefix}-`))]
    expect(archived("initial")).toBe("leftover database")
    expect(archived("auth")).toBe("fake auth list database")
    expect(await Bun.file(path.join(profile, "data/auth.json")).json()).toEqual({ fake: { type: "api", key: "fixture-provider-key" } })
    expect(await Bun.file(path.join(run.runDir, "summary.json")).text()).not.toContain("fixture-provider-key")
  } finally { server.stop(true); await rm(directory, { recursive: true, force: true }) }
})

test("main --dry-run --only: подмножество задач", async () => {
  const result = await main(["--dry-run", "--only", "group-sum-qty", "--repeat", "1"])
  try {
    const summary = (await Bun.file(path.join(result.runDir!, "summary.json")).json()) as RunSummary
    expect(summary.task_ids).toEqual(["group-sum-qty"])
    expect(summary.metrics.total).toBe(1)
  } finally {
    if (result.runDir) await rm(result.runDir, { recursive: true, force: true })
  }
}, 30_000)

test("redact masks known credentials repeated in other snapshot fields without changing runtime config", () => {
  const config = loadConfig(["--skip-judge"], {
    LOGINOM_PASSWORD: "loginom-private-canary",
    LOGINOM_URL: "https://loginom.test/?key=provider-private-canary",
    LOGINOM_DOCK_API_KEY: "dock-private-canary/Ω",
    LOGINOM_DOCK_BASE_URL: "https://dock.test/?key=loginom-private-canary",
    EVAL_AGENT_MODEL: "fake/fake-model",
    EVAL_AGENT_PROVIDER_ID: "fake", EVAL_AGENT_PROVIDER_BASE_URL: `https://provider.test/?key=${encodeURIComponent("dock-private-canary/Ω")}`,
    EVAL_AGENT_PROVIDER_API_KEY: "provider-private-canary", EVAL_AGENT_PROVIDER_MODEL_ID: "model",
  })
  const original = JSON.stringify(config)
  const snapshot = JSON.stringify(redact(config))
  for (const secret of [config.loginom.password, config.dock.apiKey, config.agent.provider!.apiKey]) {
    expect(snapshot).not.toContain(secret)
    expect(snapshot).not.toContain(encodeURIComponent(secret))
  }
  expect(JSON.stringify(config)).toBe(original)
  expect(redact(config)).toMatchObject({ parallel: 1, loginom: { password: "<set>" }, dock: { apiKey: "<set>" },
    agent: { provider: { apiKey: "<set>" } } })
})

test("redact: password, dock.apiKey и provider.apiKey не попадают в JSON", () => {
  const loaded = loadConfig([], {
    LOGINOM_DOCK_API_KEY: "dock-env",
    EVAL_AGENT_MODEL: "openai/gpt-5.6-sol",
    JUDGE_MODEL: "gpt-6-astra",
    EVAL_AGENT_PROVIDER_ID: "prov",
    EVAL_AGENT_PROVIDER_BASE_URL: "https://example.test",
    EVAL_AGENT_PROVIDER_API_KEY: "prov-env",
    EVAL_AGENT_PROVIDER_MODEL_ID: "model-1",
  })
  const cfg = {
    ...loaded,
    loginom: { ...loaded.loginom, password: "pw-secret" },
    dock: { ...loaded.dock, apiKey: "dock-secret" },
    agent: {
      ...loaded.agent,
      provider: { id: "prov", baseUrl: "https://example.test", apiKey: "prov-secret", modelId: "model-1" },
    },
  }
  const text = JSON.stringify(redact(cfg))
  expect(text).not.toContain("pw-secret")
  expect(text).not.toContain("dock-secret")
  expect(text).not.toContain("prov-secret")
  expect(redact(cfg).loginom.password).toBe("<set>")
  expect(redact(cfg).dock.apiKey).toBe("<set>")
  expect(redact(cfg).agent.provider?.apiKey).toBe("<set>")
})

test("main --dry-run: exit 2 останавливает прогон с CLI exit в stopped_reason", async () => {
  const tasksDir = await mkdtemp(path.join(os.tmpdir(), "evals-stop-tasks-"))
  let runDir: string | null = null
  try {
    await cp(path.join(evalsRoot, "tasks", "group-sum-qty"), path.join(tasksDir, "stop-case"), { recursive: true })
    const raw = (await Bun.file(path.join(tasksDir, "stop-case", "task.json")).json()) as { id: string }
    await Bun.write(path.join(tasksDir, "stop-case", "task.json"), `${JSON.stringify({ ...raw, id: "stop-case" }, null, 2)}\n`)
    await cp(path.join(evalsRoot, "tasks", "calc-data-double"), path.join(tasksDir, "calc-data-double"), { recursive: true })
    const result = await main(["--dry-run", "--tasks", tasksDir, "--repeat", "2"])
    runDir = result.runDir
    expect(result.code).toBe(1)
    const summary = (await Bun.file(path.join(result.runDir!, "summary.json")).json()) as RunSummary
    expect(summary.stopped_reason?.startsWith("CLI exit 2")).toBe(true)
    const stopCase = summary.tasks.find((task) => task.id === "stop-case")
    expect(stopCase?.attempts[0]?.status).toBe("harness_error")
    expect(stopCase?.attempts[0]?.harness_error).not.toBeNull()
    expect(summary.tasks.reduce((count, task) => count + task.attempts.length, 0)).toBeLessThan(4)
  } finally {
    if (runDir) await rm(runDir, { recursive: true, force: true })
    await rm(tasksDir, { recursive: true, force: true })
  }
}, 30_000)

test("runAttempt: ошибка артефакта сохраняет телеметрию и пишет result.json", async () => {
  const loaded = loadConfig(["--dry-run"], {})
  const config = { ...loaded, artifactSource: "dir:/nonexistent/xyz" }
  const [task] = await loadTasks(config.tasksDir, ["group-sum-qty"])
  const runDir = await mkdtemp(path.join(os.tmpdir(), "evals-artifact-"))
  try {
    const { result } = await runAttempt({
      config,
      command: agentCommand(config),
      source: parseArtifactSource(config.artifactSource, config.loginom),
      task: task!,
      attempt: 1,
      runId: "artifact-error",
      runDir,
      signal: new AbortController().signal,
      profileRecovered: false,
      skipJudge: true,
})

    expect(result.status).toBe("harness_error")
    expect(result.harness_error).toMatch(/ENOENT|\/nonexistent\/xyz/)
    expect(result.cost).toBeGreaterThan(0)
    expect(result.exit_code).toBe(0)
    expect(await Bun.file(path.join(runDir, "group-sum-qty", "1", "result.json")).exists()).toBe(true)
  } finally {
    await rm(runDir, { recursive: true, force: true })
  }
}, 30_000)

test("runAttempt: сбой подготовки судьи сохраняет телеметрию и judge_status=error", async () => {
  const tasksDir = await mkdtemp(path.join(os.tmpdir(), "evals-judge-fail-tasks-"))
  const runDir = await mkdtemp(path.join(os.tmpdir(), "evals-judge-fail-"))
  try {
    await cp(path.join(evalsRoot, "tasks", "group-sum-qty"), path.join(tasksDir, "group-sum-qty"), { recursive: true })
    await cp(path.join(evalsRoot, "fixtures", "storage", "not-a-package.lgp"), path.join(tasksDir, "group-sum-qty", "reference.lgp"))
    const [task] = await loadTasks(tasksDir)
    const config = { ...loadConfig(["--dry-run"], {}), skipJudge: false }
    const { result } = await runAttempt({
      config,
      command: agentCommand(config),
      source: parseArtifactSource(config.artifactSource, config.loginom),
      task: task!,
      attempt: 1,
      runId: "bad-ref",
      runDir,
      signal: new AbortController().signal,
      profileRecovered: false,
      skipJudge: false,
      judge: {
        command: ["bun", path.join(evalsRoot, "fixtures", "fake-codex.ts")],
        model: "fake",
        reasoning: "high",
        timeoutMs: 30_000,
        passThreshold: 70,
      },
    })
    expect(result.status).toBe("completed")
    expect(result.judge_status).toBe("error")
    expect(result.judge_summary).toContain(task!.id)
    expect(result.exit_code).toBe(0)
    expect(result.cost).toBeGreaterThan(0)
  } finally {
    await rm(runDir, { recursive: true, force: true })
    await rm(tasksDir, { recursive: true, force: true })
  }
}, 60_000)

test("runAttempt: no_artifact при включённом судье даёт score 0 и judge_status=no_artifact", async () => {
  const config = loadConfig(["--dry-run"], {})
  const [task] = await loadTasks(config.tasksDir, ["calc-data-double"])
  const runDir = await mkdtemp(path.join(os.tmpdir(), "evals-no-artifact-"))
  try {
    const { result } = await runAttempt({
      config,
      command: agentCommand(config),
      source: parseArtifactSource(config.artifactSource, config.loginom),
      task: task!,
      attempt: 1,
      runId: "no-artifact",
      runDir,
      signal: new AbortController().signal,
      profileRecovered: false,
      skipJudge: false,
      judge: {
        command: ["bun", path.join(evalsRoot, "fixtures", "fake-codex.ts")],
        model: "fake",
        reasoning: "high",
        timeoutMs: 30_000,
        passThreshold: 70,
      },
    })
    expect(result.status).toBe("no_artifact")
    expect(result.score).toBe(0)
    expect(result.pass).toBe(false)
    expect(result.judge_status).toBe("no_artifact")
    expect(result.judge_attempts).toBe(0)
    expect((await readdir(path.join(runDir, "calc-data-double", "1"))).includes("judge")).toBe(false)
  } finally {
    await rm(runDir, { recursive: true, force: true })
  }
}, 60_000)

test("runAttempt: с судьёй completed получает score и judge_status=scored", async () => {
  const config = { ...loadConfig(["--dry-run"], {}), skipJudge: false }
  const [task] = await loadTasks(config.tasksDir, ["group-sum-qty"])
  const runDir = await mkdtemp(path.join(os.tmpdir(), "evals-run-"))
  try {
    const { result } = await runAttempt({
      config,
      command: agentCommand(config),
      source: parseArtifactSource(config.artifactSource, config.loginom),
      task: task!,
      attempt: 1,
      runId: "test-run",
      runDir,
      signal: new AbortController().signal,
      profileRecovered: false,
      skipJudge: false,
      judge: { command: ["bun", path.join(evalsRoot, "fixtures", "fake-codex.ts")], model: "fake", reasoning: "high", timeoutMs: 30_000, passThreshold: 70 },
    })
    expect(result).toMatchObject({ status: "completed", score: 100, pass: true, judge_status: "scored", judge_attempts: 1, judge_confidence: "high" })
    expect(result.checklist?.length).toBe(7)
    expect(await Bun.file(path.join(runDir, "group-sum-qty", "1", "judge", "verdict.json")).exists()).toBe(true)
  } finally {
    await rm(runDir, { recursive: true, force: true })
  }
}, 60_000)


test("runAttempt: стартовый timeout host сохраняется без score и поиска артефакта", async () => {
  const config = loadConfig(["--dry-run"], {})
  const [task] = await loadTasks(config.tasksDir, ["group-sum-qty"])
  const runDir = await mkdtemp(path.join(os.tmpdir(), "evals-infra-"))
  try {
    const { result } = await runAttempt({ config, command: agentCommand(config),
      source: { kind: "dir", dir: "/nonexistent/infra" }, task: { ...task!, id: "host-timeout" },
      attempt: 1, runId: "infra", runDir, signal: new AbortController().signal,
      profileRecovered: false, skipJudge: false })
    expect(result).toMatchObject({ status: "infra_error", session_id: null,
      score: null, pass: null, judge_status: "skipped", stderr_head: "LOGINOM_HOST_TIMEOUT\n" })
    expect(await Bun.file(path.join(runDir, "host-timeout", "1", "result.json")).exists()).toBe(true)
  } finally { await rm(runDir, { recursive: true, force: true }) }
})

test("runAttempt: unknown judge process cleanup preserves measurement and forbids continuation", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evals-judge-cleanup-fence-"))
  try {
    const config = loadConfig(["--dry-run"], { EVAL_WORKSPACE_ROOT: path.join(root, "workspace") })
    const [task] = await loadTasks(config.tasksDir, ["group-sum-qty"])
    await mkdir(path.join(root, task!.id, "1/judge-processes-1/process-cleanup.json"), { recursive: true, mode: 0o700 })
    const result = await runAttempt({ config, command: agentCommand(config), source: parseArtifactSource(config.artifactSource, config.loginom),
      task: task!, attempt: 1, runId: "unknown-judge", runDir: root, signal: new AbortController().signal,
      profileRecovered: false, skipJudge: false,
      judge: { command: [process.execPath, path.join(evalsRoot, "fixtures/fake-codex.ts")], model: "fake", reasoning: "high", timeoutMs: 3_000, passThreshold: 70 } })
    expect(result.result).toMatchObject({ status: "completed", exit_code: 0, judge_status: "error", judge_attempts: 1,
      environment_cleanup: { status: "failed" } })
    expect(result.result.environment_cleanup?.error).toContain("Judge process cleanup unconfirmed")
    expect(result.stop).toBe(true)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test("afterAttempt: exit 1 со stale writer восстанавливает профиль до следующей попытки", async () => {
  const profileDir = await mkdtemp(path.join(os.tmpdir(), "evals-stale-"))
  const runDir = await mkdtemp(path.join(os.tmpdir(), "evals-stale-run-"))
  const config = { ...loadConfig(["--dry-run"], {}), profileDir, dryRun: false }
  const command = agentCommand(config)
  const [task] = await loadTasks(config.tasksDir, ["group-sum-qty"])
  try {
    const { result } = await runAttempt({ config, command: { ...command, env: { ...command.env, EVAL_FAKE_RUNTIME_EVENTS: JSON.stringify({ phase: "AMBIGUOUS" }) + "\n", EVAL_FAKE_STALE_WRITER: "1" } },
      source: { kind: "dir", dir: "/nonexistent/infra" }, task: { ...task!, id: "host-timeout" },
      attempt: 1, runId: "infra", runDir, signal: new AbortController().signal,
      profileRecovered: false, skipJudge: false })
    const out = path.join(runDir, "host-timeout/1")
    const receipt = await Bun.file(path.join(out, "cleanup.json")).json()
    const diagnostic = path.join(receipt.processes.runtimeDirectories[0], "execution-events.jsonl")
    const recovery = await afterAttempt(config, { ...command, env: { ...command.env, EVAL_FAKE_ENFORCE_WRITER: "1" } }, result, out)
    expect(recovery).toMatchObject({ recovered: true })
    expect(result.profile_recovered).toBe(true)
    expect(await Bun.file(path.join(profileDir, ".writer", "owner")).exists()).toBe(false)
    expect(await Bun.file(diagnostic).exists()).toBe(false)
  } finally {
    await rm(profileDir, { recursive: true, force: true })
    await rm(runDir, { recursive: true, force: true })
  }
})

test("afterAttempt: отказ архива сохраняет no_artifact, journals и recovery acknowledgement", async () => {
  const runDir = await mkdtemp(path.join(os.tmpdir(), "evals-archive-failure-"))
  const profileDir = await mkdtemp(path.join(os.tmpdir(), "evals-archive-profile-"))
  const config = { ...loadConfig(["--dry-run"], {}), profileDir, dryRun: false }
  const command = agentCommand(config)
  const state = path.join(profileDir, "state.json")
  await Bun.write(state, JSON.stringify({ state: "ready", recoveries: ["pending-operation"] }))
  const task = (await loadTasks(config.tasksDir, ["group-sum-qty"]))[0]!
  const { result } = await runAttempt({ config,
    command: { ...command, env: { ...command.env, EVAL_FAKE_RUNTIME_EVENTS: "invalid secret-password journal" } },
    source: { kind: "dir", dir: path.join(evalsRoot, "fixtures/storage") }, task: { ...task, id: "default" },
    attempt: 1, runId: "archive-failure", runDir, signal: new AbortController().signal, profileRecovered: false, skipJudge: false })
  const out = path.join(runDir, "default/1")
  const receipt = await Bun.file(path.join(out, "cleanup.json")).json()
  const after = await afterAttempt(config, { ...command, env: { ...command.env, EVAL_FAKE_STATE_FILE: state } }, result, out)
  expect(after).toHaveProperty("stop")
  expect(result.status).toBe("no_artifact")
  expect(result.tokens.input).toBe(400)
  expect(result.environment_cleanup?.status).toBe("failed")
  expect(result.environment_cleanup?.error).not.toContain("secret-password")
  expect((await Bun.file(state).json()).recoveries).toEqual(["pending-operation"])
  expect(await Bun.file(path.join(receipt.processes.runtimeDirectories[0], "execution-events.jsonl")).exists()).toBe(true)
})

test("runAttempt: failed cleanup сохраняет исход no_artifact и запрещает продолжение", async () => {
  const profileDir = await mkdtemp(path.join(os.tmpdir(), "evals-failed-cleanup-"))
  const runDir = await mkdtemp(path.join(os.tmpdir(), "evals-failed-cleanup-run-"))
  const config = { ...loadConfig(["--dry-run"], {}), profileDir, dryRun: false }
  const command = agentCommand(config)
  const [task] = await loadTasks(config.tasksDir, ["group-sum-qty"])
  try {
    const { result, stop } = await runAttempt({ config, command: { ...command, env: { ...command.env,
      EVAL_FAKE_CHANGED_WRITER: "1" } }, source: { kind: "dir", dir: path.join(evalsRoot, "fixtures", "storage") },
      task: { ...task!, id: "default" }, attempt: 1, runId: "cleanup", runDir,
      signal: new AbortController().signal, profileRecovered: false, skipJudge: false })
    expect(result).toMatchObject({ status: "no_artifact", exit_code: 0, session_id: "ses_fixture03",
      tokens: { input: 400 }, score: 0, pass: false,
      environment_cleanup: { status: "failed" } })
    expect(stop).toBe(true)
    expect(Object.hasOwn(result, "skill_audit")).toBe(false)
    expect(await Bun.file(path.join(runDir, "default", "1", "result.json")).json()).toMatchObject(result)
  } finally {
    await rm(profileDir, { recursive: true, force: true })
    await rm(`${profileDir}.process-group`, { force: true })
    await rm(runDir, { recursive: true, force: true })
  }
})

test("runAttempt: исключение записи cleanup не стирает уже измеренный no_artifact", async () => {
  const runDir = await mkdtemp(path.join(os.tmpdir(), "evals-cleanup-write-"))
  const config = loadConfig(["--dry-run"], {})
  const task = (await loadTasks(config.tasksDir, ["calc-data-double"]))[0]!
  const out = path.join(runDir, task.id, "1")
  await mkdir(path.join(out, "cleanup.json"), { recursive: true })
  const run = await runAttempt({ config, command: agentCommand(config),
    source: { kind: "dir", dir: path.join(evalsRoot, "fixtures/storage") }, task,
    expectedSkillDigest: "a".repeat(64), attempt: 1, runId: "write-error", runDir, signal: new AbortController().signal, profileRecovered: false, skipJudge: false })
  expect(run.result.status).toBe("no_artifact")
  expect(run.result.tokens.input).toBe(400)
  expect(run.result.session_id).toBe("ses_fixture03")
  expect(run.result.environment_cleanup?.status).toBe("failed")
  expect(run.stop).toBe(true)
  expect(await Bun.file(path.join(out, "run.json")).exists()).toBe(true)
  const saved = await Bun.file(path.join(out, "result.json")).json()
  expect(saved.skill_audit).toBe("not_observed")
  expect(saved).toEqual(run.result)
})

test("main: summary фиксирует переданный variant и эффективный лимит задачи", async () => {
  const tasksDir = await mkdtemp(path.join(os.tmpdir(), "evals-metadata-"))
  let runDir: string | undefined
  try {
    await cp(path.join(evalsRoot, "tasks", "group-sum-qty"), path.join(tasksDir, "group-sum-qty"), { recursive: true })
    const file = path.join(tasksDir, "group-sum-qty", "task.json")
    await Bun.write(file, JSON.stringify({ ...await Bun.file(file).json(), timeout_ms: 123456 }))
    const run = await main(["--dry-run", "--tasks", tasksDir])
    runDir = run.runDir
    const summary = await Bun.file(path.join(runDir, "summary.json")).json()
    expect(summary.agent.variant).toBe(loadConfig(["--dry-run"]).agent.variant)
    expect(summary.config.task_timeout_ms).toEqual({ "group-sum-qty": 123456 })
    expect(summary.config.tasks_dir).toBe(tasksDir)
    expect(summary.harness.git_sha).toBeDefined()
  } finally {
    if (runDir) await rm(runDir, { recursive: true, force: true })
    await rm(tasksDir, { recursive: true, force: true })
  }
})

test("runAttempt: отсутствие артефакта проваливает обязательную oracle-ось", async () => {
  const config = loadConfig(["--dry-run"], {})
  const [task] = await loadTasks(config.tasksDir, ["calc-data-double"])
  const runDir = await mkdtemp(path.join(os.tmpdir(), "evals-missing-oracle-"))
  try {
    const { result } = await runAttempt({ config, command: agentCommand(config),
      source: parseArtifactSource(config.artifactSource, config.loginom), task: { ...task!, oracle: "oracle.csv" },
      attempt: 1, runId: "missing-oracle", runDir, signal: new AbortController().signal,
      profileRecovered: false, skipJudge: false })
    expect(result).toMatchObject({ status: "no_artifact", oracle_pass: false, pass: false })
  } finally { await rm(runDir, { recursive: true, force: true }) }
})


test("main: отказ записи result сохраняет summary и запрещает второй кейс", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evals-pipeline-"))
  const profile = path.join(directory, "profile")
  const tasks = path.join(directory, "tasks")
  const server = Bun.serve({ port: 0, fetch: () => Response.json({ status: "ok", result: { revision: "fixture" } }) })
  try {
    for (const id of ["a-result-write-failure", "b-next"]) {
      await cp(path.join(evalsRoot, "tasks/calc-data-double"), path.join(tasks, id), { recursive: true })
      const file = path.join(tasks, id, "task.json")
      await Bun.write(file, JSON.stringify({ ...await Bun.file(file).json(), id }))
    }
    const env = { EVAL_CLI_MODE: "fake", EVAL_AGENT_MODEL: "fake/model", EVAL_PROFILE_DIR: profile,
      EVAL_RESULTS_DIR: path.join(directory, "results"), EVAL_WORKSPACE_ROOT: path.join(directory, "workspace"),
      EVAL_ARTIFACT_SOURCE: `dir:${path.join(evalsRoot, "fixtures/storage")}`, LOGINOM_DOCK_API_KEY: "fixture-key",
      LOGINOM_URL: `http://127.0.0.1:${server.port}`, LOGINOM_DOCK_BASE_URL: `http://127.0.0.1:${server.port}`,
      EVAL_AGENT_PROVIDER_ID: "fake", EVAL_AGENT_PROVIDER_BASE_URL: "http://fixture", EVAL_AGENT_PROVIDER_API_KEY: "fixture-provider",
      EVAL_AGENT_PROVIDER_MODEL_ID: "model" }
    expect(loadConfig(["--skip-judge"], env).profileDir).toBe(profile)
    const pending = main(["--skip-judge", "--tasks", tasks], env)
    let folders: string[] = []
    for (const _ of Array.from({ length: 100 })) {
      folders = await readdir(path.join(directory, "results")).catch(() => [])
      if (folders.length) break
      await Bun.sleep(10)
    }
    expect(folders).toHaveLength(1)
    await mkdir(path.join(directory, "results", folders[0]!, "a-result-write-failure/1/result.json"), { recursive: true })
    const run = await pending
    expect(run.code).toBe(1)
    const summary = await Bun.file(path.join(run.runDir, "summary.json")).json() as RunSummary
    expect(summary.stopped_reason).not.toBeNull()
    expect(summary.tasks[0]!.attempts[0]).toMatchObject({ status: "no_artifact", session_id: "ses_fixture03",
      environment_cleanup: { status: "failed" }, tokens: { input: 400 } })
    expect(summary.tasks[1]!.attempts).toEqual([])
    expect(summary.metrics.total).toBe(1)
    expect(summary.metrics.environment_cleanup_error_count).toBe(1)
    expect(await Bun.file(path.join(run.runDir, "report.md")).exists()).toBe(true)
    expect(await Bun.file(path.join(`${profile}.harness-lease`, "owner.json")).exists()).toBe(true)
  } finally { server.stop(true); await rm(directory, { recursive: true, force: true }) }
})

test("main --dry-run: сохраняет rubric snapshot без структурного балла skip-judge", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "evals-compare-run-"))
  try {
    const result = await main(["--dry-run", "--repeat", "1"], {
      EVAL_RESULTS_DIR: path.join(directory, "results"),
      EVAL_PROFILE_DIR: path.join(directory, "profile"),
      EVAL_WORKSPACE_ROOT: path.join(directory, "workspace"),
    })
    const saved = await Bun.file(path.join(result.runDir!, "summary.json")).json() as RunSummary
    expect(saved.tasks.find((task) => task.id === "group-sum-qty")?.rubric_snapshot?.version).toBe(1)
    expect(saved.tasks.flatMap((task) => task.attempts).every((attempt) => attempt.structural_score === null)).toBe(true)
    expect(saved.tasks[0]!.rubric_snapshot!.oracle_applicable).toBe(false)
  } finally { await rm(directory, { recursive: true, force: true }) }
})
