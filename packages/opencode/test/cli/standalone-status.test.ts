import { afterAll, beforeAll, expect, test } from "bun:test"
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { createHash } from "node:crypto"
import { buildKeychain } from "../../../loginom-host/script/build-keychain"
import { cliCredentials } from "@loginom-ai-agent/loginom-host/connection/cli-credentials"
import { connectionStore } from "@loginom-ai-agent/loginom-host/connection/connection-store"
import { recoveryStore } from "@loginom-ai-agent/loginom-host/connection/recovery-store"
import { writeHelp } from "../../../loginom-runtime/client/test/support/help-fixture.mjs"
import { copyProductSkillsFixture } from "../../../loginom-host/test/fixtures/product-skills"
import { resourceInventory } from "../../../loginom-runtime/src/resource-inventory.mjs"

const host = await realpath(await mkdtemp(join(tmpdir(), "loginom-cli-test-host-")))
beforeAll(async () => {
  await buildNodeHost(host)
}, 60_000)
afterAll(async () => {
  await rm(host, { recursive: true, force: true })
})
// CI provisions the pinned Node through LOGINOM_AI_AGENT_TEST_NODE; locally the Desktop build stages it under resources.
const bundledNode =
  process.env.LOGINOM_AI_AGENT_TEST_NODE ?? resolve(import.meta.dir, "../../../desktop/resources/loginom/bin/node")

test("help says what status shows and where readiness is checked", async () => {
  const child = Bun.spawn([process.execPath, "run", "./src/standalone.ts", "--help"], {
    cwd: resolve(import.meta.dir, "../.."),
    env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" },
    stdout: "pipe",
    stderr: "pipe",
  })
  const out = new Response(child.stdout).text()
  expect(await child.exited).toBe(0)
  expect(await out).toContain(
    "loginom setup/check/status (saved connection and pending recovery; readiness: check)/cancel-pending/recover\n",
  )
})

test("status prints the saved connection and recovery work instead of a new Host's starting phase", async () => {
  const { statusText, statusView } = await import("../../src/cli/loginom-management")
  const base = {
    revision: 1,
    generation: 1,
    url: "https://app.loginom.ai/app/",
    username: "worker",
    folder: "/worker",
    hasPassword: true,
    browser: { state: "unknown" as const },
  }
  const unconfigured = { ...base, generation: 0, revision: 0, state: "unconfigured" as const }
  expect(statusText(statusView(unconfigured))).toBe("Подключение не настроено — `loginom setup`.")
  expect(statusView({ ...unconfigured, state: "starting" }).state).toBe("unconfigured")
  const starting = { ...base, state: "starting" as const }
  expect(statusView(starting)).toEqual({ ...starting, state: "configured" })
  expect(statusView({ ...base, state: "ready" }).state).toBe("ready")
  const configured =
    "Подключение настроено: https://app.loginom.ai/app/, пользователь worker. " +
    "Незавершённых операций нет. Проверить соединение — `loginom check`."
  expect(statusText(statusView(starting))).toBe(configured)
  expect(statusText(statusView({ ...base, state: "ready" }))).toBe(configured)
  const pending = statusView({ ...base, revision: 2, state: "pending" })
  expect(pending.state).toBe("pending")
  expect(statusText(pending)).toBe(
    configured + "\nСохранённое изменение подключения ещё не применено; отменить его — `loginom cancel-pending`.",
  )
  const recovery = (count: number) =>
    statusText(
      statusView({
        ...base,
        state: "recoverable-error",
        recoveries: Array.from({ length: count }, (_, index) => String(index)),
      }),
    )
  const required = (count: string) =>
    "Подключение настроено: https://app.loginom.ai/app/, пользователь worker.\n" +
    `Требуется восстановление: ${count} — проверьте сценарий в Loginom и выполните \`loginom recover\`.`
  expect(recovery(1)).toBe(required("1 операция"))
  expect(recovery(2)).toBe(required("2 операции"))
  expect(recovery(5)).toBe(required("5 операций"))
  expect(recovery(11)).toBe(required("11 операций"))
  expect(recovery(21)).toBe(required("21 операция"))
  expect(
    statusText(statusView({ ...base, state: "recoverable-error", failure: "LOGINOM_RUNTIME_START_FAILED" })),
  ).toBe(
    "Подключение настроено: https://app.loginom.ai/app/, пользователь worker.\n" +
      "Ошибка подключения: LOGINOM_RUNTIME_START_FAILED. Проверить соединение — `loginom check`, настроить заново — `loginom setup`.",
  )
})

test("startup timeout retains the writer through Help close and permits a real status retry", async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "loginom-cli-startup-")))
  const bundle = join(directory, "bundle")
  const profile = join(directory, "profile")
  const closing = join(directory, "closing")
  const release = join(directory, "release")
  const releaseStart = join(directory, "release-start")
  const knowledgePid = join(directory, "knowledge-pid")
  const alias = join(directory, "alias")
  try {
    await mkdir(join(bundle, "bin"), { recursive: true })
    await mkdir(join(bundle, "runtime/src"), { recursive: true })
    await symlink(bundledNode, join(bundle, "bin/node"))
    if (process.platform === "darwin") await buildKeychain(join(bundle, "bin"))
    await cp(host, join(bundle, "host"), { recursive: true })
    await writeFile(join(bundle, "resource-manifest.json"), JSON.stringify({}))
    await writeFile(
      join(bundle, "runtime/src/knowledge-entry.mjs"),
      `import fs from "node:fs";
      process.on("message", message => {
        if (message.operation === "start") {
          fs.writeFileSync(${JSON.stringify(knowledgePid)}, String(process.pid));
          const start = setInterval(() => {
            if (!fs.existsSync(${JSON.stringify(releaseStart)})) return;
            clearInterval(start);
            process.send({ id: message.id, result: {
              protocol: 1, generation: message.input.generation, started: true
            }});
          }, 10);
        }
        if (message.operation === "list") process.send({ id: message.id, result: { tools: [] } });
        if (message.operation === "interrupt") process.send({ id: message.id, result: { interrupted: true } });
        if (message.operation === "close") {
          fs.writeFileSync(${JSON.stringify(closing)}, "closing");
          const gate = setInterval(() => {
            if (!fs.existsSync(${JSON.stringify(release)})) return;
            clearInterval(gate);
            process.send({ id: message.id, result: { closed: true } }, () => process.disconnect());
          }, 10);
        }
      });`,
    )
    const child = Bun.spawn(
      [
        process.execPath,
        "--eval",
        `
      import { standalone } from "./src/cli/standalone.ts";
      import { launchNodeHost } from "@loginom-ai-agent/loginom-host/node-client";
      import { connectionStore } from "@loginom-ai-agent/loginom-host/connection/connection-store";
      import { cliCredentials } from "@loginom-ai-agent/loginom-host/connection/cli-credentials";
      import fs from "node:fs/promises";
      import path from "node:path";
      await standalone(["loginom", "status"], async (args, paths) => {
        await fs.writeFile(${JSON.stringify(alias)}, process.env.TMPDIR);
        const store = connectionStore(path.join(paths.loginom, "connection"), cliCredentials(process.platform, { root: paths.loginom, resources: ${JSON.stringify(bundle)} }));
        await store.stage({ generation: 1, revision: 1, url: "https://example.test", username: "fixture", apiKey: "fixture-key", password: "" });
        await store.activate(1);
        const host = await launchNodeHost({ node: ${JSON.stringify(bundledNode)}, entry: ${JSON.stringify(join(bundle, "host/node-host.mjs"))}, root: paths.loginom, resources: ${JSON.stringify(bundle)}, headless: true }, { start: 5000, close: 10000, terminate: 1000, teardown: 15000 });
        await host.close();
        throw Error("STARTUP_TIMEOUT_EXPECTED");
      }).catch(error => console.log(JSON.stringify({ message: error.message, cleanupConfirmed: error.cleanupConfirmed, cause: error.cause?.message })));
      `,
      ],
      {
        cwd: resolve(import.meta.dir, "../.."),
        env: {
          ...process.env,
          BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
          LOGINOM_AI_AGENT_CLI_PROFILE: profile,
          LOGINOM_AI_AGENT_CHANNEL: "dev",
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const output = new Response(child.stdout).text()
    const errors = new Response(child.stderr).text()
    const timer = setTimeout(() => child.kill("SIGKILL"), 25_000)
    try {
      const startupDeadline = Date.now() + 10_000
      while (!(await Bun.file(knowledgePid).exists())) {
        if (Date.now() >= startupDeadline || child.exitCode !== null)
          throw new Error(`Help did not start: ${await errors}`)
        await Bun.sleep(10)
      }
      // Restored connections now prepare only Help; browser startup remains lazy.
      // Advance beyond the injected startup budget after Help is ready to receive IPC.
      await Bun.sleep(5100)
      expect(await readdir(profile)).toContain(".writer")
      expect(child.exitCode).toBeNull()
      await writeFile(releaseStart, "release")
      // The fixture publishes this marker only after the actual host requests Help cleanup.
      const deadline = Date.now() + 10_000
      while (!(await Bun.file(closing).exists())) {
        if (Date.now() >= deadline || child.exitCode !== null)
          throw new Error(`Help close was not reached: ${await errors}`)
        await Bun.sleep(10)
      }
      expect(await readdir(profile)).toContain(".writer")
      expect(child.exitCode).toBeNull()
      await writeFile(release, "release")
      expect(await child.exited).toBe(0)
      expect(await errors).toBe("")
      expect(JSON.parse(await output)).toEqual({
        message: "LOGINOM_HOST_TIMEOUT",
        cause: "LOGINOM_HOST_TIMEOUT",
        cleanupConfirmed: true,
      })
      expect(await readdir(profile)).not.toContain(".writer")
      const pid = Number(await Bun.file(knowledgePid).text())
      expect(() => process.kill(pid, 0)).toThrow()
      if (process.platform === "linux")
        await expect(realpath(await readFile(alias, "utf8"))).rejects.toMatchObject({ code: "ENOENT" })
      const retry = Bun.spawn(
        [process.execPath, "run", "./src/standalone.ts", "loginom", "status", "--format", "json"],
        {
          cwd: resolve(import.meta.dir, "../.."),
          env: {
            ...process.env,
            BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
            LOGINOM_AI_AGENT_CLI_PROFILE: profile,
            LOGINOM_AI_AGENT_CLI_BUNDLE: bundle,
            LOGINOM_AI_AGENT_CHANNEL: "dev",
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      )
      const status = new Response(retry.stdout).text()
      const retryErrors = new Response(retry.stderr).text()
      expect(await retry.exited).toBe(0)
      expect(await retryErrors).toBe("")
      // Status never waits for Help: a retry on a slower host may report the saved
      // connection as configured before Help is loaded; readiness is `loginom check`.
      const retried = JSON.parse(await status)
      expect(retried).toMatchObject({ generation: 1 })
      expect(["ready", "configured"]).toContain(retried.state)
      expect(await readdir(profile)).not.toContain(".writer")
    } finally {
      clearTimeout(timer)
      await writeFile(releaseStart, "release")
      await writeFile(release, "release")
      child.kill("SIGKILL")
      await child.exited
    }
  } finally {
    if (process.platform === "linux" && (await Bun.file(alias).exists())) {
      const temporary = await readFile(alias, "utf8")
      await rm(resolve(temporary, ".."), { recursive: true, force: true })
    }
    await rm(directory, { recursive: true, force: true })
  }
}, 30_000)

test("standalone exits after failed host cleanup despite retained process handles", async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "loginom-cli-failed-exit-")))
  try {
    const bundle = join(directory, "bundle")
    await mkdir(join(bundle, "bin"), { recursive: true })
    await mkdir(join(bundle, "host"))
    await symlink(bundledNode, join(bundle, "bin/node"))
    if (process.platform === "darwin") await buildKeychain(join(bundle, "bin"))
    await writeFile(
      join(bundle, "host/node-host.mjs"),
      `process.on("message", m => {
      if (m.method === "start") process.send({ id: m.id, result: { protocol: 1, ready: true, pid: process.pid } });
      if (m.method === "connection.status") process.send({ id: m.id, error: "LOGINOM_HOST_CLOSED" });
      if (m.method === "close") process.exit(1);
    });`,
    )
    const entry = join(directory, "entry.ts")
    await writeFile(
      entry,
      `setInterval(() => {}, 1000);
      process.argv = ["bun", "standalone", "loginom", "status", "--format", "json"];
      await import(${JSON.stringify(resolve(import.meta.dir, "../../src/standalone.ts"))});`,
    )
    const child = Bun.spawn([process.execPath, "run", entry], {
      cwd: resolve(import.meta.dir, "../.."),
      env: {
        ...process.env,
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
        LOGINOM_AI_AGENT_CLI_PROFILE: join(directory, "profile"),
        LOGINOM_AI_AGENT_CLI_BUNDLE: bundle,
      },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    })
    const output = new Response(child.stdout).text()
    const errors = new Response(child.stderr).text()
    const deadline = { fired: false }
    const timer = setTimeout(() => {
      deadline.fired = true
      child.kill("SIGKILL")
    }, 8_000)
    try {
      expect(await child.exited).toBe(1)
      expect(deadline.fired).toBe(false)
      expect(await errors).toContain("LOGINOM_HOST_CLEANUP_FAILED")
      expect(await output).toContain("LOGINOM_HOST_CLOSED")
      expect(await readdir(join(directory, "profile"))).toContain(".writer")
    } finally {
      clearTimeout(timer)
      child.kill()
      await child.exited
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 12_000)

test("actual standalone status launches bundled Node and releases the isolated profile", async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "loginom-cli-status-")))
  try {
    const bundle = join(directory, "bundle")
    await mkdir(join(bundle, "bin"), { recursive: true })
    await symlink(bundledNode, join(bundle, "bin/node"))
    if (process.platform === "darwin") await buildKeychain(join(bundle, "bin"))
    await cp(host, join(bundle, "host"), { recursive: true })
    const child = Bun.spawn([process.execPath, "run", "./src/standalone.ts", "loginom", "status", "--format", "json"], {
      cwd: resolve(import.meta.dir, "../.."),
      env: {
        ...process.env,
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
        LOGINOM_AI_AGENT_CLI_PROFILE: join(directory, "profile"),
        LOGINOM_AI_AGENT_CLI_BUNDLE: bundle,
        XDG_CONFIG_HOME: join(directory, "desktop-config"),
        XDG_DATA_HOME: join(directory, "desktop-data"),
        XDG_STATE_HOME: join(directory, "desktop-state"),
        XDG_CACHE_HOME: join(directory, "desktop-cache"),
      },
      stdout: "pipe",
      stderr: "pipe",
    })
    const out = new Response(child.stdout).text()
    const errors = new Response(child.stderr).text()
    expect(await child.exited).toBe(0)
    expect(await errors).toBe("")
    expect(JSON.parse(await out)).toMatchObject({ state: "unconfigured", generation: 0 })
    const text = Bun.spawn([process.execPath, "run", "./src/standalone.ts", "loginom", "status"], {
      cwd: resolve(import.meta.dir, "../.."),
      env: {
        ...process.env,
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
        LOGINOM_AI_AGENT_CLI_PROFILE: join(directory, "profile"),
        LOGINOM_AI_AGENT_CLI_BUNDLE: bundle,
      },
      stdout: "pipe",
      stderr: "pipe",
    })
    const textOutput = new Response(text.stdout).text()
    expect(await text.exited).toBe(0)
    expect(await textOutput).toBe("Подключение не настроено — `loginom setup`.\n")
    expect((await readdir(directory)).sort()).toEqual(["bundle", "profile"])
    expect(await readdir(join(directory, "profile"))).not.toContain(".writer")
    expect(await readdir(join(directory, "profile", "loginom"))).not.toContain("runtime")
    const resourceProbe = Bun.spawn(
      [
        process.execPath,
        "--eval",
        `
        import { standalone } from './src/cli/standalone.ts';
        import { standaloneRun } from './src/cli/standalone-run.ts';
        await standalone(['run', '--command=loginom-automation', 'probe'], (args, paths) => standaloneRun(args, paths));
        console.log(JSON.stringify({ resources: process.env.LOGINOM_AI_AGENT_RESOURCES }));
      `,
      ],
      {
        cwd: resolve(import.meta.dir, "../.."),
        env: {
          ...process.env,
          BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
          LOGINOM_AI_AGENT_CLI_PROFILE: join(directory, "profile"),
          LOGINOM_AI_AGENT_CLI_BUNDLE: bundle,
          LOGINOM_AI_AGENT_RESOURCES: "/untrusted/shell/resources",
        },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const probeOutput = new Response(resourceProbe.stdout).text()
    const probeErrors = new Response(resourceProbe.stderr).text()
    expect(await resourceProbe.exited).toBe(2)
    expect(await probeErrors).toBe("LOGINOM_CONFIG_REQUIRED\n")
    expect(JSON.parse(await probeOutput)).toEqual({ resources: bundle })
    const run = Bun.spawn(
      [
        process.execPath,
        "run",
        "./src/standalone.ts",
        "run",
        "--headless",
        "--command",
        "loginom-automation",
        "--format",
        "json",
        "Do not execute without Loginom setup",
      ],
      {
        cwd: resolve(import.meta.dir, "../.."),
        env: {
          ...process.env,
          BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
          LOGINOM_AI_AGENT_CLI_PROFILE: join(directory, "profile"),
          LOGINOM_AI_AGENT_CLI_BUNDLE: bundle,
        },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const output = new Response(run.stdout).text()
    const runErrors = new Response(run.stderr).text()
    expect(await run.exited).toBe(2)
    expect(JSON.parse(await output)).toMatchObject({ type: "error", error: { name: "LOGINOM_CONFIG_REQUIRED" } })
    expect(await runErrors).toBe("LOGINOM_CONFIG_REQUIRED\n")
    expect(await readdir(join(directory, "profile"))).not.toContain(".writer")
    expect(await readdir(join(directory, "profile", "data"))).toEqual([])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 15_000)

test.each(["setup-recovery", "permissions", "outcomes", "read-offset", "cancellation"])(
  "management commands share durable setup and recovery semantics through the real Node host: %s",
  async (phase) => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), "loginom-cli-management-")))
    try {
      const bundle = join(directory, "bundle")
      const profile = join(directory, "profile")
      await copyProductSkillsFixture(bundle)
      await writeHelp(join(bundle, "help"))
      await mkdir(join(bundle, "bin"), { recursive: true })
      await mkdir(join(bundle, "runtime/src"), { recursive: true })
      await cp(bundledNode, join(bundle, "bin/node"))
      await writeFile(join(bundle, "browser"), "controlled browser payload")
      if (process.platform === "darwin") await buildKeychain(join(bundle, "bin"))
      await cp(host, join(bundle, "host"), { recursive: true })
      await writeFile(
        join(bundle, "resource-manifest.json"),
        JSON.stringify({
          protocol: 1,
          nodeVersion: "24.19.0",
          node: "bin/node",
          browser: "browser",
          files: await resourceInventory(bundle),
        }),
      )
      await symlink(
        resolve(import.meta.dir, "../../../loginom-runtime/src/knowledge-entry.mjs"),
        join(bundle, "runtime/src/knowledge-entry.mjs"),
      )
      // Fixture only: handshake/validation succeeds without Chromium, Loginom or a provider.
      await writeFile(
        join(bundle, "runtime/src/managed-entry.mjs"),
        `
      let prepared = false;
      process.on('message', message => {
        if (message.operation === 'start' && message.input.validation &&
            message.input.connection.password === 'fixture-pending') {
          process.send({ id: message.id, error: 'LOGINOM_LOGIN_REJECTED' });
          return;
        }
        if (message.operation === 'start') process.send({ id: message.id, result: {
          protocol: 1, generation: message.input.generation, chat: message.input.chat,
          checked: true, ready: true
        }});
        if (message.operation === 'interrupt') process.send({ id: message.id, result: { interrupted: true } });
        if (message.operation === 'list') process.send({ id: message.id, result: { prepared, tools: [{ name: 'probe', description: 'Test the private host path', inputSchema: { type: 'object', properties: { fail: { type: 'boolean' }, reply: { type: 'string' }, operation_id: { type: 'string' } } } }] } });
        if (message.operation === 'call' && message.input.name === 'dock_prepare') {
          prepared = true;
          process.send({id:message.id,result:{recoveryPending:false,result:{content:[{type:'text',text:'prepared'}]}}});
          return;
        }
        if (message.operation === 'call') {
          const args = message.input.arguments;
          const receipt = { operation_id: args.operation_id, ...(args.reply === 'node'
            ? { state: args.fail ? 'failed' : 'settled', outcome: { status: args.fail ? 'FAILED' : 'SUCCEEDED' } }
            : { status: args.fail ? 'FAILED' : 'SUCCEEDED' }) };
          process.send({ id: message.id, result: { recoveryPending: false, result: args.reply
            ? { content: [{ type: 'text', text: JSON.stringify(receipt) }], ...(args.reply === 'node' ? { structuredContent: receipt } : {}) }
            : { isError: args.fail === true, content: [{ type: 'text', text: args.fail ? 'private host probe failed' : 'private host probe completed' }] } } });
        }
        if (message.operation === 'admit') process.send({ id: message.id, result: { files: [] } });
        if (message.operation === 'close') process.send({ id: message.id, result: { closed: true } }, () => process.disconnect());
      });
    `,
      )
      async function command(args: string[], input = "", extra: NodeJS.ProcessEnv = {}, format = "json") {
        const child = Bun.spawn(
          [process.execPath, "run", "./src/standalone.ts", "loginom", ...args, "--format", format],
          {
            cwd: resolve(import.meta.dir, "../.."),
            env: {
              ...process.env,
              BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
              LOGINOM_AI_AGENT_CLI_PROFILE: profile,
              LOGINOM_AI_AGENT_CLI_BUNDLE: bundle,
              ...extra,
            },
            stdin: new Blob([input]),
            stdout: "pipe",
            stderr: "pipe",
          },
        )
        const stdout = new Response(child.stdout).text()
        const stderr = new Response(child.stderr).text()
        const code = await child.exited
        const text = await stdout
        const errors = await stderr
        expect(text + errors).not.toContain("private-setup-key")
        expect(await readdir(profile)).not.toContain(".writer")
        return { code, result: format === "json" ? JSON.parse(text) : text, errors }
      }
      expect(await command(["check"])).toMatchObject({ code: 2, result: { code: "LOGINOM_CONFIG_REQUIRED" } })
      expect(await command(["setup"])).toMatchObject({ code: 2, result: { code: "CLI_STDIN_REQUIRED" } })
      expect(await command(["setup", "--stdin-json"], "private-setup-key")).toMatchObject({
        code: 2,
        result: { code: "CLI_SETUP_INVALID" },
      })
      expect(
        await command(
          ["setup", "--stdin-json"],
          // Older setup scripts still send a key; it is ignored and never stored.
          JSON.stringify({ apiKey: "legacy-setup-key", password: "initial-password" }),
        ),
      ).toMatchObject({
        code: 0,
        result: {
          state: expect.stringMatching(/^(starting|ready)$/),
          generation: 1,
          hasPassword: true,
        },
      })
      expect(await command(["setup", "--stdin-json"], JSON.stringify({ password: "" }))).toMatchObject({
        code: 0,
        result: {
          state: expect.stringMatching(/^(starting|ready)$/),
          generation: 2,
          hasPassword: false,
        },
      })
      const persisted = JSON.parse(await readFile(join(profile, "loginom/connection/connection.json"), "utf8"))
      expect(
        await cliCredentials(process.platform, { root: join(profile, "loginom"), resources: bundle }).decode(
          persisted.secrets,
        ),
      ).toEqual({ apiKey: "", password: "" })
      expect(persisted.secrets.protection).toBe(
        process.platform === "darwin" ? "keychain" : process.platform === "win32" ? "dpapi" : "plaintext",
      )
      if (process.platform !== "linux") expect(JSON.stringify(persisted)).not.toContain("private-setup-key")
      if (phase === "setup-recovery") {
        expect(await command(["setup", "--stdin-json"], '{"username":"other"}')).toMatchObject({
          code: 2,
          result: { ok: false, code: "LOGINOM_PASSWORD_REQUIRED" },
        })
        expect(await command(["check"])).toMatchObject({ code: 0, result: { code: "LOGINOM_CONNECTION_VALID" } })
        expect(await command(["cancel-pending"])).toMatchObject({
          code: 0,
          result: { state: expect.stringMatching(/^(starting|ready)$/) },
        })
        const strictRecovery = { LOGINOM_AI_AGENT_STRICT_RECOVERY: "1" }
        const journal = await recoveryStore(join(profile, "loginom/recovery"), { strict: true })
        const id = await journal.begin("a".repeat(64), 2)
        await journal.settle(id, false)
        const root = join(profile, "loginom")
        const store = connectionStore(join(root, "connection"), cliCredentials(process.platform, { root, resources: bundle }))
        await store.savePending({
          generation: 3, revision: 3, url: "https://pending.example/", username: "other",
          apiKey: "", password: "fixture-pending",
        })
        expect(await command(["check"], "", strictRecovery)).toMatchObject({
          code: 0,
          result: { code: "LOGINOM_CONNECTION_VALID", browser: { state: "verified" } },
        })
        expect((await store.read())?.generation).toBe(2)
        expect((await store.pending())?.generation).toBe(3)
        await command(["cancel-pending"], "", strictRecovery)
        expect(await store.pending()).toBeUndefined()
        expect(await command(["status"], "", strictRecovery, "default")).toMatchObject({
          code: 0,
          result: expect.stringContaining(
            "Требуется восстановление: 1 операция — проверьте сценарий в Loginom и выполните `loginom recover`.",
          ),
        })
        expect(await command(["recover"], "", strictRecovery)).toMatchObject({
          code: 4,
          result: { code: "LOGINOM_RECOVERY_CONFIRMATION_REQUIRED" },
        })
        expect(
          await command(["recover", "--acknowledge", "00000000-0000-0000-0000-000000000000"], "", strictRecovery),
        ).toMatchObject({
          code: 3,
          result: { code: "LOGINOM_RECOVERY_CONFLICT" },
        })
        expect(await command(["recover", "--acknowledge", id], "", strictRecovery)).toMatchObject({
          code: 0,
          result: { state: expect.stringMatching(/^(starting|ready)$/) },
        })
        expect((await recoveryStore(join(profile, "loginom/recovery"), { strict: true })).pending()).toEqual([])
        const next = await journal.begin("b".repeat(64), 2)
        await journal.settle(next, false)
        expect(await command(["recover", "--acknowledge"], "", strictRecovery)).toMatchObject({
          code: 0,
          result: { state: expect.stringMatching(/^(starting|ready)$/) },
        })
        expect((await recoveryStore(join(profile, "loginom/recovery"), { strict: true })).pending()).toEqual([])
        const dropped = await journal.begin("c".repeat(64), 2)
        await journal.settle(dropped, false)
        const advisory = await command(["status"])
        expect(advisory.code).toBe(0)
        expect(["configured", "ready"]).toContain(advisory.result.state)
        expect(advisory.result.recoveries).toBeUndefined()
        expect(await command(["status"], "", {}, "default")).toMatchObject({
          code: 0,
          result: expect.stringContaining("Незавершённых операций нет. Проверить соединение — `loginom check`."),
        })
        expect((await recoveryStore(join(profile, "loginom/recovery"), { strict: true })).pending()).toEqual([])
        const run = Bun.spawn(
          [
            process.execPath,
            "run",
            "./src/standalone.ts",
            "run",
            "--headless",
            "--format",
            "json",
            "--dir",
            directory,
            "--model",
            "__standalone_no_provider__/missing",
            "test",
          ],
          {
            cwd: resolve(import.meta.dir, "../.."),
            env: {
              ...process.env,
              BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
              LOGINOM_AI_AGENT_PURE: "1",
              LOGINOM_AI_AGENT_CLI_PROFILE: profile,
              LOGINOM_AI_AGENT_CLI_BUNDLE: bundle,
            },
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
          },
        )
        const output = new Response(run.stdout).text()
        const errors = new Response(run.stderr).text()
        expect(await run.exited).toBe(1)
        const text = await output
        expect(text + (await errors)).not.toContain("private-setup-key")
        expect(
          text
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line)),
        ).toContainEqual(
          expect.objectContaining({
            type: "error",
            error: expect.objectContaining({
              data: expect.objectContaining({ message: "Model not found: __standalone_no_provider__/missing." }),
            }),
          }),
        )
        expect(await readdir(profile)).not.toContain(".writer")
        return
      }
      const { ManagedRuntime } = await import("effect")
      const { TestLLMServer } = await import("../lib/llm-server")
      const { testProviderConfig } = await import("../lib/test-provider")
      const provider = ManagedRuntime.make(TestLLMServer.layer)
      try {
        const llm = await provider.runPromise(TestLLMServer)
        const prepare = () => provider.runPromise(llm.tool("loginom_dock_prepare", {}))
        await writeFile(
          join(profile, "config/loginom-ai-agent.json"),
          JSON.stringify({
            ...testProviderConfig(llm.url),
            permission: { loginom_probe: "ask", loginom_dock_prepare: "allow" },
          }),
        )
        const invoke = (auto: boolean, file?: string, extra: string[] = [], automation = true) =>
          Bun.spawn(
            [
              process.execPath,
              "run",
              "./src/standalone.ts",
              "run",
              "--headless",
              "--format",
              "json",
              "--dir",
              directory,
              "--model",
              "test/test-model",
              ...(auto ? ["--dangerously-skip-permissions"] : []),
              ...(file ? ["--file", file] : []),
              ...(automation ? ["--command", "loginom-automation"] : []),
              ...extra,
              "--",
              "say hello",
            ],
            {
              cwd: resolve(import.meta.dir, "../.."),
              env: {
                ...process.env,
                BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
                LOGINOM_AI_AGENT_PURE: "1",
                LOGINOM_AI_AGENT_CLI_PROFILE: profile,
                LOGINOM_AI_AGENT_CLI_BUNDLE: bundle,
              },
              stdin: "ignore",
              stdout: "pipe",
              stderr: "pipe",
            },
          )
        if (phase === "permissions") {
          await prepare()
          await provider.runPromise(llm.tool("loginom_probe", {}))
          await provider.runPromise(llm.text("standalone provider response"))
          const attachment = join(directory, "sales.csv")
          await writeFile(attachment, "amount\n10\n20\n25\n")
          const success = invoke(true, attachment)
          const stdout = new Response(success.stdout).text()
          const stderr = new Response(success.stderr).text()
          expect({ exit: await success.exited, errors: await stderr }).toMatchObject({ exit: 0 })
          expect(await stderr).not.toContain("private-setup-key")
          const events = (await stdout)
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
          expect(events.map((event) => event.type)).toContain("tool_use")
          expect(
            events.find((event) => event.type === "tool_use" && event.part.tool === "loginom_probe").part,
          ).toMatchObject({
            tool: "loginom_probe",
            state: { status: "completed", output: "private host probe completed" },
          })
          expect(events.find((event) => event.type === "text").part.text).toBe("standalone provider response")
          expect(await readdir(profile)).not.toContain(".writer")
          expect(await provider.runPromise(llm.calls)).toBeGreaterThan(0)
          const admissions = await readdir(join(profile, "loginom/inputs"))
          expect(admissions).toHaveLength(1)
          expect(await readFile(join(profile, "loginom/inputs", admissions[0], "0"), "utf8")).toBe(
            "amount\n10\n20\n25\n",
          )
          await prepare()
          await provider.runPromise(llm.tool("loginom_probe", {}))
          await provider.runPromise(llm.text("cannot complete without permission"))
          const denied = invoke(false)
          const deniedOutput = new Response(denied.stdout).text()
          const deniedErrors = new Response(denied.stderr).text()
          expect(await denied.exited).toBe(1)
          expect(await deniedErrors).not.toContain("private-setup-key")
          expect(
            (await deniedOutput)
              .trim()
              .split("\n")
              .map((line) => JSON.parse(line)),
          ).toContainEqual(
            expect.objectContaining({
              type: "error",
              error: { name: "CLI_PERMISSION_REJECTED", data: { message: "CLI_PERMISSION_REJECTED" } },
            }),
          )
          expect(await readdir(profile)).not.toContain(".writer")
          await writeFile(
            join(profile, "config/loginom-ai-agent.json"),
            JSON.stringify({ ...testProviderConfig(llm.url), permission: { bash: { "*": "allow", pwd: "deny" } } }),
          )
          await provider.runPromise(llm.reset)
          await provider.runPromise(llm.tool("bash", { command: "pwd", description: "Check denied command" }))
          await provider.runPromise(llm.text("policy denied the action"))
          const policyDenied = invoke(true, undefined, [], false)
          const policyDeniedOutput = new Response(policyDenied.stdout).text()
          const policyDeniedErrors = new Response(policyDenied.stderr).text()
          expect(await policyDenied.exited).toBe(1)
          const policyDeniedEvents = (await policyDeniedOutput)
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
          expect(policyDeniedEvents).toContainEqual(
            expect.objectContaining({
              type: "error",
              error: expect.objectContaining({ name: "CLI_PERMISSION_REJECTED" }),
            }),
          )
          expect(
            policyDeniedEvents.find((event) => event.type === "tool_use" && event.part.tool === "bash").part.state,
          ).toMatchObject({
            status: "error",
            metadata: { permissionDenied: true },
          })
          expect(await policyDeniedErrors).not.toContain("private-setup-key")
          expect(await readdir(profile)).not.toContain(".writer")
          const invalid = invoke(true, undefined, ["--fork"])
          const invalidOutput = new Response(invalid.stdout).text()
          const invalidErrors = new Response(invalid.stderr).text()
          expect(await invalid.exited).toBe(2)
          expect(await invalidOutput).toContain("CLI_ARGUMENT_INVALID")
          expect(await invalidErrors).toContain("CLI_ARGUMENT_INVALID")
          expect(await readdir(profile)).not.toContain(".writer")
          return
        }
        if (phase === "read-offset") {
          const filePath = join(directory, "node-settings.md")
          await writeFile(filePath, Array.from({ length: 316 }, (_, index) => `setting ${index + 1}`).join("\n"))
          await provider.runPromise(llm.tool("read", { filePath, offset: 380, limit: 180 }))
          await provider.runPromise(llm.tool("read", { filePath, offset: 220, limit: 100 }))
          await provider.runPromise(llm.text("tenure-churn-profile complete"))
          const child = invoke(true, undefined, [], false)
          const output = new Response(child.stdout).text()
          const errors = new Response(child.stderr).text()
          expect(await child.exited).toBe(0)
          const events = (await output)
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
          const reads = events.filter((event) => event.type === "tool_use" && event.part.tool === "read")
          expect(reads.map((event) => event.part.state.status)).toEqual(["error", "completed"])
          expect(reads[0].part.state.error).toBe("Offset 380 is out of range for this file (316 lines)")
          expect(
            events.some((event) => event.type === "text" && event.part.text === "tenure-churn-profile complete"),
          ).toBe(true)
          expect(events.some((event) => event.type === "error" && event.error.name === "CLI_TOOL_FAILED")).toBe(false)
          expect(await errors).not.toContain("private-setup-key")
          expect(await readdir(profile)).not.toContain(".writer")
          return
        }
        if (phase === "outcomes") {
          await provider.runPromise(llm.reset)
          await prepare()
          await provider.runPromise(llm.tool("loginom_probe", { fail: true }))
          await provider.runPromise(llm.text("tool failure was reported"))
          const toolFailure = invoke(true)
          const failureOutput = new Response(toolFailure.stdout).text()
          const failureErrors = new Response(toolFailure.stderr).text()
          expect(await toolFailure.exited).toBe(0)
          const failureEvents = (await failureOutput)
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
          expect(
            failureEvents.find((event) => event.type === "tool_use" && event.part.tool === "loginom_probe").part.state,
          ).toMatchObject({
            status: "error",
            error: "private host probe failed",
            metadata: { isError: true },
          })
          expect(failureEvents.some((event) => event.type === "error" && event.error.name === "CLI_TOOL_FAILED")).toBe(
            false,
          )
          expect(await failureErrors).not.toContain("private-setup-key")
          expect(await readdir(profile)).not.toContain(".writer")
          await provider.runPromise(llm.reset)
          await prepare()
          await provider.runPromise(llm.tool("loginom_probe", { operation_id: "corrected-probe", fail: true }))
          await provider.runPromise(llm.tool("loginom_probe", { operation_id: "corrected-probe", fail: false }))
          await provider.runPromise(llm.text("tool failure was corrected"))
          const corrected = invoke(true)
          const correctedOutput = new Response(corrected.stdout).text()
          const correctedErrors = new Response(corrected.stderr).text()
          expect(await corrected.exited).toBe(0)
          const correctedEvents = (await correctedOutput)
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
          expect(
            correctedEvents
              .filter((event) => event.type === "tool_use" && event.part.tool === "loginom_probe")
              .map((event) => event.part.state.status),
          ).toEqual(["error", "completed"])
          expect(await correctedErrors).not.toContain("private-setup-key")
          expect(await readdir(profile)).not.toContain(".writer")
          for (const reply of ["action", "node"]) {
            for (const repair of [false, true]) {
              await provider.runPromise(llm.reset)
              await prepare()
              await provider.runPromise(llm.tool("loginom_probe", { operation_id: "business", reply, fail: true }))
              if (repair)
                await provider.runPromise(llm.tool("loginom_probe", { operation_id: "business", reply, fail: false }))
              await provider.runPromise(llm.text("business outcome inspected"))
              const child = invoke(true)
              const output = new Response(child.stdout).text()
              const errors = new Response(child.stderr).text()
              expect(await child.exited).toBe(0)
              const events = (await output)
                .trim()
                .split("\n")
                .map((line) => JSON.parse(line))
              expect(
                events
                  .filter((event) => event.type === "tool_use" && event.part.tool === "loginom_probe")
                  .map((event) => event.part.state.status),
              ).toEqual(repair ? ["error", "completed"] : ["error"])
              expect(events.some((event) => event.type === "error" && event.error.name === "CLI_TOOL_FAILED")).toBe(
                false,
              )
              expect(await errors).not.toContain("private-setup-key")
              expect(await readdir(profile)).not.toContain(".writer")
            }
          }
          for (const unavailable of [false, true]) {
            await provider.runPromise(llm.reset)
            await prepare()
            if (unavailable) {
              await writeFile(
                join(profile, "config/loginom-ai-agent.json"),
                JSON.stringify({
                  ...testProviderConfig(llm.url),
                  permission: { loginom_probe: "deny", loginom_dock_prepare: "allow" },
                }),
              )
              await provider.runPromise(llm.tool("loginom_probe", {}))
            } else {
              await provider.runPromise(llm.tool("loginom_probe", { operation_id: "failed-one", fail: true }))
              await provider.runPromise(llm.tool("loginom_probe", { operation_id: "different-one", fail: false }))
            }
            await provider.runPromise(llm.text("a final answer cannot erase the failure"))
            const unresolved = invoke(true)
            const unresolvedOutput = new Response(unresolved.stdout).text()
            const unresolvedErrors = new Response(unresolved.stderr).text()
            expect(await unresolved.exited).toBe(unavailable ? 1 : 0)
            const unresolvedEvents = (await unresolvedOutput)
              .trim()
              .split("\n")
              .map((line) => JSON.parse(line))
            expect(
              unresolvedEvents.some((event) => event.type === "error" && event.error.name === "CLI_TOOL_FAILED"),
            ).toBe(unavailable)
            if (unavailable)
              expect(
                unresolvedEvents.find((event) => event.type === "tool_use" && event.part.tool === "invalid").part.tool,
              ).toBe("invalid")
            expect(await unresolvedErrors).not.toContain("private-setup-key")
            expect(await readdir(profile)).not.toContain(".writer")
          }
          return
        }
        await provider.runPromise(llm.reset)
        const calls = await provider.runPromise(llm.calls)
        await provider.runPromise(llm.hang)
        const cancelled = invoke(true)
        const cancelledOutput = new Response(cancelled.stdout).text()
        const cancelledErrors = new Response(cancelled.stderr).text()
        await provider.runPromise(llm.wait(calls + 1))
        cancelled.kill("SIGINT")
        expect(await cancelled.exited).toBe(130)
        expect(await cancelledErrors).not.toContain("private-setup-key")
        expect(await cancelledOutput).toContain('"name":"CLI_CANCELLED"')
        expect(await readdir(profile)).not.toContain(".writer")
      } finally {
        await provider.dispose()
      }
    } finally {
      if (process.platform === "darwin") {
        const root = await realpath(join(directory, "profile/loginom")).catch(() => undefined)
        if (root) {
          // Delete only this test's profile key, without changing Keychain settings.
          const cleanup = Bun.spawn(
            [
              "/usr/bin/security",
              "delete-generic-password",
              "-s",
              "com.loginom.aiagent.cli.profile-key.v1",
              "-a",
              createHash("sha256").update(root).digest("hex"),
            ],
            { stdout: "ignore", stderr: "ignore" },
          )
          expect([0, 44]).toContain(await cleanup.exited)
        }
      }
      await rm(directory, { recursive: true, force: true })
    }
  },
  90_000,
)

// Bun.build inside the test runner intermittently fails with EISDIR on bundled dependencies
// (seen with fast-check under effect), so the host is built by the script in its own process.
async function buildNodeHost(output: string) {
  const script = resolve(import.meta.dir, "../../../loginom-host/script/build-node-host.ts")
  const child = Bun.spawn([process.execPath, "run", script, output], { stdout: "inherit", stderr: "pipe" })
  const stderr = await new Response(child.stderr).text()
  if ((await child.exited) !== 0) throw new Error(`LOGINOM_HOST_BUILD_FAILED\n${stderr}`)
}
