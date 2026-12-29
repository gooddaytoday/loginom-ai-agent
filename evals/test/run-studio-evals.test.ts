import { expect, test } from "bun:test"
import path from "node:path"
import { chmod, lstat, mkdtemp, mkdir, readdir, rm, symlink } from "node:fs/promises"
import os from "node:os"
import {
  archiveProfileDatabaseAndArtifacts,
  buildAttemptEnv,
  defaultExec,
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
    await symlink("table-exports", path.join(workdir, "artifacts", "link"))
    await archiveProfileDatabaseAndArtifacts(profile, workdir, archive)
    expect(await Bun.file(path.join(archive, "loginom-ai-agent.db")).text()).toBe("db")
    expect(await Bun.file(path.join(archive, "loginom-ai-agent.db-wal")).text()).toBe("wal")
    expect(await Bun.file(path.join(archive, "loginom-ai-agent.db-shm")).text()).toBe("shm")
    expect(await Bun.file(path.join(archive, "artifacts", "table-exports", "table.xlsx")).text()).toBe("xlsx")
    expect(await readdir(path.join(archive, "artifacts"))).not.toContain("link")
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

test("runner reserves separate evidence directories for concurrent runs with the same output root", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evals-studio-output-"))
  try {
    const script = path.resolve(import.meta.dir, "../script/run-studio-evals.ts")
    const command = [process.execPath, script, "--dry-run", "--tasks", "s04-table-layout", "--out-dir", root]
    const exits = await Promise.all([Bun.spawn(command, { stdout: "ignore" }).exited, Bun.spawn(command, { stdout: "ignore" }).exited])
    expect(exits).toEqual([0, 0])
    const runs = await readdir(root)
    expect(runs).toHaveLength(2)
    const runIds = new Set<string>()
    for (const run of runs) {
      const report = await Bun.file(path.join(root, run, "summary.json")).json()
      expect(report.summaries[0].verdict).toBe("DRY_RUN")
      runIds.add(report.summaries[0].run_id)
    }
    expect(runIds.size).toBe(2)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("cancelling an active attempt awaits wrapper exit and archives evidence before teardown", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evals-studio-cancel-"))
  const controller = new AbortController()
  try {
    const [task] = await loadTasks(path.resolve(import.meta.dir, "../tasks/studio-functions"), ["s04-table-layout"])
    const worker = path.join(root, "worker.ts")
    const ready = path.join(root, "ready")
    await Bun.write(worker, `
      import path from "node:path"
      const profile = path.join(process.env.STUDIO_EVAL_ATTEMPT_DIR ?? process.env.ATTEMPT_DIR, "cli-profile")
      await Bun.write(path.join(profile, "data", "loginom-ai-agent.db"), "saved")
      process.on("SIGTERM", () => { process.exit(0) })
      await Bun.write(${JSON.stringify(ready)}, String(process.pid))
      setTimeout(() => {}, 4000)
    `)
    const outDir = path.join(root, "out")
    const taskOut = path.join(outDir, task!.id)
    const calls: string[] = []
    const lifecycle = runTaskLifecycle({
      task: task!,
      runId: "demo-1",
      options: parseArgs(["--cli-bin", "/usr/bin/true", "--auth-file", "/tmp/auth.json", "--out-dir", outDir]),
      signal: controller.signal,
      runnerScript: worker,
      exec: async (cmd, opts) => {
        if (cmd[0] !== "python3") {
          calls.push("start wrapper")
          const result = await defaultExec(cmd, opts)
          calls.push("wrapper exited")
          return result
        }
        calls.push(cmd[2]!)
        if (cmd[2] === "teardown") {
          expect(await Bun.file(path.join(taskOut, "archive", "loginom-ai-agent.db")).text()).toBe("saved")
        }
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    })
    for (let i = 0; i < 200 && !(await Bun.file(ready).exists()); i++) await Bun.sleep(10)
    const workerPid = Number(await Bun.file(ready).text())
    controller.abort(new Error("Run interrupted by SIGTERM"))
    const summary = await lifecycle
    expect(summary.error).toBe("Run interrupted by SIGTERM")
    expect(summary.teardown_ok).toBe(true)
    expect(calls).toEqual(["up", "seed", "start wrapper", "wrapper exited", "teardown"])
    expect(() => process.kill(workerPid, 0)).toThrow()
  } finally {
    controller.abort()
    await rm(root, { recursive: true, force: true })
  }
})

test.each([
  { seed: "file", error: "bubblewrap" },
  { seed: "missing", error: "OAuth seed must be a regular file" },
  { seed: "directory", error: "OAuth seed must be a regular file" },
  { seed: "symlink", error: "OAuth seed must be a regular file" },
])("the attempt worker refuses to start setup for $seed seed without bubblewrap", async ({ seed, error }) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evals-studio-no-sandbox-"))
  try {
    const script = path.resolve(import.meta.dir, "../script/run-studio-evals.ts")
    const cli = path.join(root, "install", "bin", "cli")
    const marker = path.join(root, "cli-started")
    const creds = path.join(root, "creds.json")
    const auth = path.join(root, "auth.json")
    const attempt = path.join(root, "attempt")
    await mkdir(attempt, { mode: 0o700 })
    await Bun.write(cli, `#!/bin/sh\n: > '${marker}'\nprintf '%s\\n' '{"browser":{"state":"verified"}}'\n`)
    await chmod(cli, 0o700)
    await Bun.write(path.join(root, "install", "cli-manifest.json"), "{}")
    await Bun.write(creds, JSON.stringify({ url: "http://localhost", username: "test", password: "example" }))
    if (seed === "file") await Bun.write(auth, "{}")
    if (seed === "directory") await mkdir(auth)
    if (seed === "symlink") await symlink(creds, auth)
    const run = Bun.spawn([process.execPath, script, "--attempt-worker"], {
      env: {
        PATH: root,
        ATTEMPT_DIR: attempt,
        LOGINOM_AI_AGENT_CLI_PROFILE: path.join(attempt, "cli-profile"),
        STUDIO_EVAL_TASK_ID: "s04-table-layout",
        STUDIO_EVAL_TASK_PROMPT: "Example prompt",
        STUDIO_EVAL_CLI_BIN: cli,
        STUDIO_EVAL_AUTH_FILE: auth,
        STUDIO_EVAL_CREDS_FILE: creds,
        STUDIO_EVAL_MODEL: "example",
        STUDIO_EVAL_VARIANT: "medium",
        STUDIO_EVAL_EVENTS_PATH: path.join(root, "events.jsonl"),
        STUDIO_EVAL_STDERR_PATH: path.join(root, "stderr.txt"),
        STUDIO_EVAL_ATTEMPT_DIR: attempt,
      },
      stdout: "ignore",
      stderr: "pipe",
    })
    const [exit, stderr] = await Promise.all([run.exited, new Response(run.stderr).text()])
    expect(await Bun.file(marker).exists()).toBe(false)
    expect(exit).toBe(2)
    expect(stderr).toContain(error)
    if (seed !== "file") expect(await readdir(attempt)).not.toContain("cli-profile")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 12000)

test.each([
  { update: "rotated", verdict: "PASS", retained: "rotated" },
  { update: "worker-error", verdict: "ERROR", retained: "rotated" },
  { update: "archive-error", verdict: "ERROR", retained: "rotated" },
  { update: "read-only-source", verdict: "PASS", retained: "rotated" },
  { update: "malformed", verdict: "PASS", retained: "original" },
  { update: "empty", verdict: "PASS", retained: "original" },
  { update: "empty-object", verdict: "PASS", retained: "original" },
  { update: "array", verdict: "PASS", retained: "original" },
  { update: "symlink", verdict: "PASS", retained: "original" },
  { update: "data-symlink", verdict: "PASS", retained: "original" },
])("OAuth state after a cleaned-up attempt with $update", async ({ update, verdict, retained }) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evals-studio-oauth-"))
  const attemptDirs: string[] = []
  const authSources = new Set<string>()
  const authFile = path.join(root, "auth.json")
  try {
    const [task] = await loadTasks(path.resolve(import.meta.dir, "../tasks/studio-functions"), ["s04-table-layout"])
    const worker = path.join(root, "worker.ts")
    const seen = path.join(root, "seen.json")
    const target = path.join(root, "external", "auth.json")
    const auth = (generation: string) => JSON.stringify({ openai: { type: "oauth", access: `access-${generation}`, refresh: `refresh-${generation}` } })
    await Bun.write(authFile, auth("original"))
    await chmod(authFile, update === "read-only-source" ? 0o400 : 0o644)
    await Bun.write(target, auth("external"))
    await Bun.write(worker, `
      import path from "node:path"
      import { symlink } from "node:fs/promises"
      const attempt = process.env.STUDIO_EVAL_ATTEMPT_DIR
      const profile = path.join(attempt, "cli-profile")
      const data = path.join(profile, "data")
      const auth = path.join(data, "auth.json")
      const seed = await Bun.file(process.env.STUDIO_EVAL_AUTH_FILE).text()
      if (process.env.STUDIO_EVAL_TASK_ID.endsWith("-next")) {
        await Bun.write(${JSON.stringify(seen)}, seed)
        await Bun.write(auth, seed)
      } else {
        const update = ${JSON.stringify(update)}
        if (update === "symlink") {
          await Bun.write(path.join(data, "loginom-ai-agent.db"), "db")
          await symlink(${JSON.stringify(target)}, auth)
        } else if (update === "data-symlink") {
          await Bun.write(path.join(profile, "marker"), "")
          await symlink(${JSON.stringify(path.dirname(target))}, data)
        } else {
          const invalid = { malformed: "{", empty: "", "empty-object": "{}", array: '["oauth"]' }
          await Bun.write(auth, invalid[update] ?? ${JSON.stringify(auth("rotated"))})
        }
        if (update === "worker-error") {
          await Bun.write(path.join(attempt, "worker-result.json"), '{"error":"worker failed"}')
          process.exit(2)
        }
        if (update === "rotated" || update === "archive-error") {
          for (const suffix of ["", "-wal", "-shm"]) {
            await Bun.write(path.join(data, "loginom-ai-agent.db" + suffix), "db" + suffix)
          }
          await Bun.write(path.join(attempt, "work", "artifacts", "result.txt"), "result")
        }
      }
      await Bun.write(path.join(attempt, "worker-result.json"), '{"exit_code":0}')
    `)
    const outDir = path.join(root, "out")
    const options = parseArgs(["--cli-bin", "/usr/bin/true", "--auth-file", authFile, "--out-dir", outDir])
    const archiveDir = path.join(outDir, task!.id, "archive")
    const execAttempt = async (id: string) => runTaskLifecycle({
      task: { ...task!, id },
      options,
      runId: "oauth-test",
      runnerScript: worker,
      exec: async (cmd, opts) => {
        if (cmd[0] !== "python3") {
          attemptDirs.push(opts.env!.STUDIO_EVAL_ATTEMPT_DIR!)
          authSources.add(opts.env!.STUDIO_EVAL_AUTH_FILE!)
          return defaultExec(cmd, opts)
        }
        if (cmd[2] === "seed" && id === task!.id && update === "archive-error") {
          await Bun.write(path.join(archiveDir, "artifacts"), "preexisting file")
        }
        if (cmd[1]!.endsWith("/oracle.py")) {
          await Bun.write(cmd[cmd.indexOf("--output") + 1]!, '{"verdict":"PASS"}')
        }
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    })

    const summary = await execAttempt(task!.id)
    expect(summary).toMatchObject({ verdict, teardown_ok: true })
    const attemptDir = attemptDirs[0]!
    if (update === "archive-error") {
      expect(summary.error).toContain(`Directory retained for recovery: ${attemptDir}`)
      for (const suffix of ["", "-wal", "-shm"]) {
        expect(await Bun.file(path.join(attemptDir, "cli-profile", "data", "loginom-ai-agent.db" + suffix)).text()).toBe("db" + suffix)
      }
      expect(await Bun.file(path.join(attemptDir, "work", "artifacts", "result.txt")).text()).toBe("result")
    } else {
      expect(await lstat(attemptDir).catch(() => undefined)).toBeUndefined()
    }
    if (update === "rotated") {
      for (const suffix of ["", "-wal", "-shm"]) {
        expect(await Bun.file(path.join(archiveDir, "loginom-ai-agent.db" + suffix)).text()).toBe("db" + suffix)
      }
      expect(await Bun.file(path.join(archiveDir, "artifacts", "result.txt")).text()).toBe("result")
    }
    expect(await execAttempt(task!.id + "-next")).toMatchObject({ verdict: "PASS", teardown_ok: true })
    expect(await Bun.file(seen).text()).toBe(auth(retained))
    expect(await Bun.file(target).text()).toBe(auth("external"))
    expect(await readdir(archiveDir, { recursive: true })).not.toContain("auth.json")
    if (retained === "rotated") {
      const source = [...authSources].at(-1)!
      expect((await lstat(source)).mode & 0o777).toBe(0o600)
      expect(path.relative(outDir, source)).toStartWith(".." + path.sep)
      expect(await Bun.file(authFile).text()).toBe(auth(update === "read-only-source" ? "original" : "rotated"))
    }
  } finally {
    await Promise.all(attemptDirs.map((dir) => rm(dir, { recursive: true, force: true })))
    await Promise.all([...authSources].filter((file) => file !== authFile)
      .map((file) => rm(path.dirname(file), { recursive: true, force: true })))
    await rm(root, { recursive: true, force: true })
  }
}, 12000)

test.each([
  { oracleVerdict: "PASS", oracleExit: 1, verdict: "ERROR" },
  { oracleVerdict: "FAIL", oracleExit: 0, verdict: "ERROR" },
  { oracleVerdict: "FAIL", oracleExit: 2, verdict: "ERROR" },
  { oracleVerdict: "FAIL", oracleExit: 1, verdict: "FAIL" },
])("oracle report $oracleVerdict and exit $oracleExit produce $verdict", async ({ oracleVerdict, oracleExit, verdict }) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evals-studio-oracle-exit-"))
  let attemptDir: string | undefined
  try {
    const [task] = await loadTasks(path.resolve(import.meta.dir, "../tasks/studio-functions"), ["s04-table-layout"])
    const authFile = path.join(root, "auth.json")
    await Bun.write(authFile, "{}")
    const summary = await runTaskLifecycle({
      task: task!,
      runId: "oracle-test",
      options: parseArgs(["--cli-bin", "/usr/bin/true", "--auth-file", authFile, "--out-dir", root]),
      exec: async (cmd, opts) => {
        if (cmd[0] !== "python3") {
          attemptDir = opts.env!.STUDIO_EVAL_ATTEMPT_DIR!
          await Bun.write(path.join(attemptDir, "worker-result.json"), '{"exit_code":0}')
        }
        if (cmd[1]!.endsWith("/oracle.py")) {
          return defaultExec([
            "python3", "-c",
            "import json, sys; from pathlib import Path; Path(sys.argv[1]).write_text(json.dumps({'verdict': sys.argv[2]})); sys.exit(int(sys.argv[3]))",
            cmd[cmd.indexOf("--output") + 1]!, oracleVerdict, String(oracleExit),
          ], opts)
        }
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    })
    expect(summary).toMatchObject({ verdict, teardown_ok: true })
    expect(await Bun.file(path.join(attemptDir!, "worker-result.json")).exists()).toBe(verdict === "ERROR")
    if (verdict === "ERROR") expect(summary.error).toContain(attemptDir!)
  } finally {
    if (attemptDir) await rm(attemptDir, { recursive: true, force: true })
    await rm(root, { recursive: true, force: true })
  }
})

test.skipIf(process.getuid?.() === 0)("a diagnostic read failure preserves the unarchived attempt", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evals-studio-diagnostic-"))
  let attemptDir: string | undefined
  let diagnostic: string | undefined
  try {
    const [task] = await loadTasks(path.resolve(import.meta.dir, "../tasks/studio-functions"), ["s04-table-layout"])
    const authFile = path.join(root, "auth.json")
    await Bun.write(authFile, "{}")
    const summary = await runTaskLifecycle({
      task: task!,
      runId: "diagnostic-test",
      options: parseArgs(["--cli-bin", "/usr/bin/true", "--auth-file", authFile, "--out-dir", root]),
      exec: async (cmd, opts) => {
        if (cmd[0] !== "python3") {
          attemptDir = opts.env!.STUDIO_EVAL_ATTEMPT_DIR!
          diagnostic = path.join(attemptDir, "cli-profile", "loginom", "startup-phases.jsonl")
          await Bun.write(diagnostic, "startup evidence")
          await chmod(diagnostic, 0)
          await Bun.write(path.join(attemptDir, "worker-result.json"), '{"exit_code":0}')
        }
        if (cmd[1]!.endsWith("/oracle.py")) {
          await Bun.write(cmd[cmd.indexOf("--output") + 1]!, '{"verdict":"PASS"}')
        }
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    })
    expect(summary).toMatchObject({ verdict: "ERROR", teardown_ok: true })
    expect(summary.error).toContain(`Directory retained for recovery: ${attemptDir}`)
    expect(await Bun.file(path.join(root, task!.id, "archive", "loginom-diagnostics", "startup-phases.jsonl")).exists()).toBe(false)
    await chmod(diagnostic!, 0o600)
    expect(await Bun.file(diagnostic!).text()).toBe("startup evidence")
  } finally {
    if (attemptDir) await rm(attemptDir, { recursive: true, force: true })
    await rm(root, { recursive: true, force: true })
  }
})

test.skipIf(process.getuid?.() === 0)("runTaskLifecycle reports a removal error after a passing oracle", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evals-studio-removal-"))
  let attemptDir: string | undefined
  try {
    const [task] = await loadTasks(path.resolve(import.meta.dir, "../tasks/studio-functions"), ["s04-table-layout"])
    const authFile = path.join(root, "auth.json")
    await Bun.write(authFile, "{}")
    const summary = await runTaskLifecycle({
      task: task!,
      runId: "removal-test",
      options: parseArgs(["--cli-bin", "/usr/bin/true", "--auth-file", authFile, "--out-dir", root]),
      exec: async (cmd, opts) => {
        if (cmd[0] !== "python3") {
          attemptDir = opts.env!.STUDIO_EVAL_ATTEMPT_DIR!
          await Bun.write(path.join(attemptDir, "worker-result.json"), '{"exit_code":0}')
          await chmod(attemptDir, 0o500)
        }
        if (cmd[1]!.endsWith("/oracle.py")) {
          await Bun.write(cmd[cmd.indexOf("--output") + 1]!, '{"verdict":"PASS"}')
        }
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    })
    expect(summary).toMatchObject({
      verdict: "ERROR",
      exit_code: 1,
      teardown_ok: true,
      error: `Could not remove attempt directory: ${attemptDir}`,
    })
    expect(await Bun.file(summary.oracle_report_path!).json()).toEqual({ verdict: "PASS" })
  } finally {
    if (attemptDir) {
      await chmod(attemptDir, 0o700)
      await rm(attemptDir, { recursive: true, force: true })
    }
    await rm(root, { recursive: true, force: true })
  }
})

test.skipIf(process.platform !== "linux" || !Bun.which("bwrap")).each([
  { exit: 7, browser: "unknown", error: "Headless setup failed (exit=7)" },
  { exit: 0, browser: "unverified", error: "Headless setup did not verify the browser" },
  { exit: 0, browser: "verified", error: undefined },
])("setup bootstraps the profile before run (exit $exit, browser $browser)", async ({ exit, browser, error }) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evals-studio-setup-error-"))
  try {
    const [task] = await loadTasks(path.resolve(import.meta.dir, "../tasks/studio-functions"), ["s04-table-layout"])
    const cli = path.join(root, "install", "bin", "cli")
    const auth = path.join(root, "auth.json")
    const taskOut = path.join(root, "out", task!.id)
    await Bun.write(path.join(root, "install", "cli-manifest.json"), "{}")
    const authSeed = '{ "openai": {} }'
    await Bun.write(auth, authSeed)
    await Bun.write(cli, `#!/bin/sh
set -eu
profile="$LOGINOM_AI_AGENT_CLI_PROFILE"
if [ "$1" = run ]; then
  test -f "$profile/cli-profile.json"
  test "$(stat -c %a "$profile/data/auth.json")" = 600
  test "$(cat "$profile/data/auth.json")" = '${authSeed}'
  test "$(stat -c %a "$profile/data")" = 700
  test "$(stat -c %a "$profile/config")" = 700
  grep -Fq '"loginom_*": "allow"' "$profile/config/loginom-ai-agent.json"
  grep -q '"fixture_permission": "deny"' "$profile/config/loginom-ai-agent.json"
  grep -q '"fixture_setting": true' "$profile/config/loginom-ai-agent.json"
  echo 'model command ran'
  exit 0
fi
test "$*" = 'loginom setup --headless --stdin-json --format json'
test "$(stat -c %a "$profile")" = 700
if [ ! -e "$profile/cli-profile.json" ]; then
  entries=$(ls -A "$profile")
  if [ -n "$entries" ] && [ "$entries" != .writer ]; then
    echo PROFILE_FORMAT_INVALID >&2
    exit 1
  fi
  printf '%s' '{"format":"loginom-cli","version":1,"channel":"stable"}' > "$profile/cli-profile.json"
  mkdir -m 700 "$profile/data" "$profile/config"
  printf '%s' '{"permission":{"fixture_permission":"deny"},"fixture_setting":true}' > "$profile/config/loginom-ai-agent.json"
fi
mkdir -p artifacts
printf '%s' 'setup evidence' > artifacts/setup.txt
printf '%s\\n' '{"browser":{"state":"${browser}"}}'
exit ${exit}
`)
    await chmod(cli, 0o700)

    const actions: string[] = []
    const summary = await runTaskLifecycle({
      task: task!,
      runId: "demo-1",
      options: parseArgs(["--cli-bin", cli, "--auth-file", auth, "--out-dir", path.dirname(taskOut)]),
      exec: async (cmd, opts) => {
        if (cmd[0] !== "python3") {
          actions.push("wrapper")
          return defaultExec(cmd, opts)
        }
        if (cmd[1]!.endsWith("/oracle.py")) {
          actions.push("oracle")
          await Bun.write(cmd[cmd.indexOf("--output") + 1]!, JSON.stringify({ verdict: "PASS" }))
        } else {
          const action = cmd[2]!
          actions.push(action)
          if (action === "up") {
            await Bun.write(path.join(taskOut, "stand-state", "credentials", "qa_designer.json"),
              JSON.stringify({ url: "http://localhost", username: "test", password: "example" }))
          }
          if (action === "teardown") {
            expect(await Bun.file(path.join(taskOut, "archive", "artifacts", "setup.txt")).text()).toBe("setup evidence")
          }
        }
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    })
    expect(summary).toMatchObject(error
      ? { verdict: "ERROR", error, teardown_ok: true }
      : { verdict: "PASS", teardown_ok: true })
    expect(actions).toEqual(["up", "seed", "wrapper", ...(error ? [] : ["inspect", "oracle"]), "teardown"])
    expect(await Bun.file(path.join(taskOut, "events.jsonl")).text()).toBe(error ? "" : "model command ran\n")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 12000)

test("the runner keeps the stand when the wrapper cannot confirm descendant cleanup", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "evals-studio-uncertain-"))
  try {
    const [task] = await loadTasks(path.resolve(import.meta.dir, "../tasks/studio-functions"), ["s04-table-layout"])
    const calls: string[] = []
    const summary = await runTaskLifecycle({
      task: task!,
      runId: "demo-1",
      options: parseArgs(["--cli-bin", "/usr/bin/true", "--auth-file", "/tmp/auth.json", "--out-dir", root]),
      exec: async (cmd, opts) => {
        if (cmd[0] !== "python3") {
          calls.push("wrapper")
          await rm(opts.env!.STUDIO_EVAL_ATTEMPT_DIR!, { recursive: true })
          return { exitCode: 143, stdout: "", stderr: "cleanup deadline reached; remaining PIDs: unknown" }
        }
        calls.push(cmd[2]!)
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    })
    expect(summary).toMatchObject({ verdict: "ERROR", teardown_ok: false })
    expect(calls).toEqual(["up", "seed", "wrapper"])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
