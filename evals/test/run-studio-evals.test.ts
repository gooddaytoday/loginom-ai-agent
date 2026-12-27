import { expect, test } from "bun:test"
import path from "node:path"
import { mkdtemp, mkdir, rm } from "node:fs/promises"
import os from "node:os"
import {
  archiveProfileDatabaseAndArtifacts,
  buildAttemptEnv,
  parseArgs,
  redactSecrets,
  runTaskLifecycle,
  streamExec,
} from "../script/run-studio-evals"
import { loadTasks } from "../src/task"

test("parseArgs validates port range and required live flags", () => {
  expect(() => parseArgs(["--dry-run", "--port", "18500"])).toThrow("18610..18649")
  expect(() => parseArgs(["--dry-run", "--port", "18650"])).toThrow("18610..18649")
  expect(() => parseArgs(["--port", "18610"])).toThrow("--cli-bin")
  const parsed = parseArgs([
    "--dry-run", "--port", "18610", "--tasks", "s01-access-manage,s02-variables",
    "--gnclient-ini", "/tmp/gnclient.ini", "--server-image", "loginom-release-server:7.4.2-6e72ef0f1824",
  ])
  expect(parsed.taskIds).toEqual(["s01-access-manage", "s02-variables"])
  expect(parsed.port).toBe(18610)
  expect(parsed.gnclientIni).toBe("/tmp/gnclient.ini")
  expect(parsed.serverImage).toBe("loginom-release-server:7.4.2-6e72ef0f1824")
})

test("buildAttemptEnv strips forbidden env keys and keeps proxy and isolated runtime dirs", () => {
  const env = buildAttemptEnv({
    PATH: "/usr/bin",
    HOME: "/tmp/home",
    TMPDIR: "/tmp/attempt/tmp",
    XDG_CONFIG_HOME: "/tmp/attempt/config",
    XDG_DATA_HOME: "/tmp/attempt/data",
    XDG_CACHE_HOME: "/tmp/attempt/cache",
    MULTICA_TOKEN: "secret",
    LOGINOM_ADMIN_SECRET: "secret",
    EVAL_JUDGE_KEY: "secret",
    JUDGE_MODEL: "secret",
    OPENAI_API_KEY: "secret",
    HTTP_PROXY: "http://127.0.0.1:10808",
    NO_PROXY: "127.0.0.1,localhost",
  })
  expect(env.MULTICA_TOKEN).toBeUndefined()
  expect(env.LOGINOM_ADMIN_SECRET).toBeUndefined()
  expect(env.EVAL_JUDGE_KEY).toBeUndefined()
  expect(env.JUDGE_MODEL).toBeUndefined()
  expect(env.OPENAI_API_KEY).toBeUndefined()
  expect(env.TMPDIR).toBe("/tmp/attempt/tmp")
  expect(env.XDG_CONFIG_HOME).toBe("/tmp/attempt/config")
  expect(env.XDG_DATA_HOME).toBe("/tmp/attempt/data")
  expect(env.XDG_CACHE_HOME).toBe("/tmp/attempt/cache")
  expect(env.HTTP_PROXY).toBe("http://127.0.0.1:10808")
  expect(env.NODE_USE_ENV_PROXY).toBe("1")
  expect(env.LOGINOM_AI_AGENT_PURE).toBe("1")
})

test("redactSecrets removes literal credentials and bearer tokens", () => {
  const redacted = redactSecrets("pass=MySecretPass123 Bearer abcdefghijklmnopqrstuvwxyz12345 sk-abcdefghijklmnopqrstuvwxyz12345", ["MySecretPass123"])
  expect(redacted).not.toContain("MySecretPass123")
  expect(redacted).not.toContain("abcdefghijklmnopqrstuvwxyz12345")
  expect(redacted).toContain("<REDACTED>")
})

test("archiveProfileDatabaseAndArtifacts copies sqlite db with wal/shm and exported xlsx", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evals-studio-archive-"))
  try {
    const profile = path.join(root, "profile")
    const workdir = path.join(root, "work")
    const archive = path.join(root, "archive")
    await mkdir(path.join(profile, "data"), { recursive: true })
    await mkdir(path.join(workdir, "artifacts", "table-exports"), { recursive: true })
    await Bun.write(path.join(profile, "data", "loginom-ai-agent.db"), "db")
    await Bun.write(path.join(profile, "data", "loginom-ai-agent.db-wal"), "wal")
    await Bun.write(path.join(profile, "data", "loginom-ai-agent.db-shm"), "shm")
    await Bun.write(path.join(workdir, "artifacts", "table-exports", "table.xlsx"), "xlsx")
    await archiveProfileDatabaseAndArtifacts(profile, workdir, archive)
    expect(await Bun.file(path.join(archive, "loginom-ai-agent.db")).text()).toBe("db")
    expect(await Bun.file(path.join(archive, "loginom-ai-agent.db-wal")).text()).toBe("wal")
    expect(await Bun.file(path.join(archive, "loginom-ai-agent.db-shm")).text()).toBe("shm")
    expect(await Bun.file(path.join(archive, "artifacts", "table-exports", "table.xlsx")).text()).toBe("xlsx")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("archiveProfileDatabaseAndArtifacts captures xlsx saved directly in workdir", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evals-studio-xlsx-"))
  try {
    const profile = path.join(root, "profile")
    const workdir = path.join(root, "work")
    const archive = path.join(root, "archive")
    await mkdir(path.join(profile, "data"), { recursive: true })
    await mkdir(workdir, { recursive: true })
    await Bun.write(path.join(workdir, "direct.xlsx"), "direct-xlsx")
    await Bun.write(path.join(profile, "nested.xlsx"), "nested-xlsx")
    await archiveProfileDatabaseAndArtifacts(profile, workdir, archive, root)
    expect(await Bun.file(path.join(archive, "artifacts", "exported", "direct.xlsx")).text()).toBe("direct-xlsx")
    expect(await Bun.file(path.join(archive, "artifacts", "exported", "nested.xlsx")).text()).toBe("nested-xlsx")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("streamExec streams redacted output and enforces timeout", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evals-studio-stream-"))
  try {
    const out = path.join(root, "out.jsonl")
    const err = path.join(root, "err.txt")
    const res = await streamExec([
      process.execPath, "-e",
      "console.log('line1 secret=SuperSecret123'); console.error('err secret=SuperSecret123'); setTimeout(() => {}, 5000)",
    ], {
      stdoutPath: out,
      stderrPath: err,
      secrets: ["SuperSecret123"],
      timeoutMs: 300,
    })
    expect(res.timedOut).toBe(true)
    expect(res.exitCode).toBe(124)
    const stdoutText = await Bun.file(out).text()
    const stderrText = await Bun.file(err).text()
    expect(stdoutText).toContain("line1 secret=<REDACTED>")
    expect(stdoutText).not.toContain("SuperSecret123")
    expect(stderrText).toContain("err secret=<REDACTED>")
    expect(stderrText).not.toContain("SuperSecret123")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("runTaskLifecycle always runs teardown even when seed fails", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evals-studio-lifecycle-"))
  try {
    const taskDir = path.join(root, "s01-demo")
    await mkdir(taskDir, { recursive: true })
    await Bun.write(path.join(taskDir, "SPEC.md"), "# Demo\n")
    await Bun.write(path.join(taskDir, "oracle.py"), "print('ok')\n")
    await Bun.write(path.join(taskDir, "task.json"), JSON.stringify({
      id: "s01-demo",
      title: "Demo",
      suite: "studio-functions",
      stand_profile: "base",
      requires_save: false,
      oracle_script: "oracle.py",
      prompt: "Открой пакет.",
      inputs: [],
      spec: "SPEC.md",
      expected_output: "PASS",
      checklist: [{ id: "ok", text: "ok", required: true }],
    }))
    const [task] = await loadTasks(root)
    const actions: string[] = []
    const summary = await runTaskLifecycle({
      task: task!,
      runId: "demo-1",
      options: parseArgs(["--cli-bin", "/usr/bin/true", "--auth-file", "/tmp/auth.json", "--out-dir", path.join(root, "out")]),
      exec: async (cmd) => {
        const sub = cmd[2] ?? ""
        actions.push(sub)
        if (sub === "seed") return { exitCode: 1, stdout: "", stderr: "seed boom" }
        return { exitCode: 0, stdout: "{}", stderr: "" }
      },
    })
    expect(summary.verdict).toBe("ERROR")
    expect(summary.teardown_ok).toBe(true)
    expect(actions).toEqual(["up", "seed", "teardown"])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
