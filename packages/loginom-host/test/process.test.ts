import { expect, spyOn, test } from "bun:test"
import childProcess from "node:child_process"
import type { ChildProcess, ForkOptions } from "node:child_process"
import { EventEmitter, once } from "node:events"
import fs from "node:fs/promises"
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { supervise } from "../src/supervisor"
import { createLoginomHost } from "../src/host"
import { loginomHostPort } from "../src/host-port"
import { transport } from "../src/transport"
import { connectionStore } from "../src/connection/connection-store"
import { credentials } from "../src/connection/credentials"
import { stageKnowledgeFixture, waitForKnowledge } from "./fixtures/knowledge"

// This child exercises the actual private transport independently of network/browser fixtures.
test("private process transport preserves spaces and Unicode, rejects wrong generation and shuts down", async () => {
  const directory = await mkdtemp(join(tmpdir(), "loginom transport Проба "))
  const entry = join(directory, "private child.mjs")
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw new Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  try {
    await writeFile(
      entry,
      `
process.on('message', message => {
 if (message.operation === 'start') {
  const valid = !process.argv.join(' ').includes('private-key') && !Object.values(process.env).includes('private-key') && message.input.connection.apiKey === 'private-key' && !message.input.environment && !process.env.OPENAI_API_KEY;
  process.send({id:message.id, result:{protocol:1,generation:valid?message.input.generation:-1,chat:message.input.chat,ready:true}});
 }
 if (message.operation === 'close') { process.send({id:message.id,result:{closed:true}},()=>process.disconnect()); }
});
`,
    )
    const child = await supervise({
      node,
      entry,
      resources: directory,
      stateDir: join(directory, "данные"),
      generation: 7,
      chat: "one",
      environment: { ...process.env, OPENAI_API_KEY: "provider-secret-must-not-reach-runtime" },
      connection: { apiKey: "private-key", password: "", url: "http://example.test", username: "user" },
    })
    expect(child.ready).toMatchObject({ generation: 7, ready: true })
    await child.close()
    await expect(child.request("list")).rejects.toThrow("LOGINOM_RUNTIME_DISCONNECTED")
    await expect(
      supervise({
        node,
        entry,
        resources: directory,
        stateDir: directory,
        generation: 7,
        chat: "one",
        connection: { apiKey: "wrong", password: "", url: "http://example.test", username: "user" },
      }),
    ).rejects.toThrow("LOGINOM_HANDSHAKE_INVALID")
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("runtime cleanup requires both a close acknowledgement and a clean exit", async () => {
  const directory = await mkdtemp(join(tmpdir(), "loginom-cleanup-"))
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw new Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  try {
    for (const mode of ["missing-ack", "failed-exit", "never-exits"]) {
      const entry = join(directory, mode + ".mjs")
      await writeFile(
        entry,
        `process.on('message', m => {
        if(m.operation==='start') process.send({id:m.id,result:{protocol:1,generation:m.input.generation,chat:m.input.chat,ready:true}});
        if(m.operation==='close') {
          if(${JSON.stringify(mode)}==='missing-ack') { process.disconnect(); return; }
          process.send({id:m.id,result:{closed:true}},()=>{
            if(${JSON.stringify(mode)}==='failed-exit') { process.exitCode=1; process.disconnect(); }
          });
        }
      });`,
      )
      const child = await supervise({
        node,
        entry,
        resources: directory,
        stateDir: directory,
        generation: 1,
        chat: "cleanup",
        connection: { apiKey: "fixture", password: "", url: "https://example.test", username: "test" },
      })
      await expect(child.close()).rejects.toThrow("LOGINOM_RUNTIME_CLEANUP_FAILED")
      await expect(child.close()).rejects.toThrow("LOGINOM_RUNTIME_CLEANUP_FAILED")
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
// Missing IPC replies may consume the 15s ACK allowance plus the 5s exit grace.
}, 30000)

test("IPC disconnect rejects in-flight requests even while the runtime stays alive", async () => {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const directory = await mkdtemp(join(tmpdir(), "loginom-disconnected-live-"))
  const entry = join(directory, "runtime.mjs")
  await writeFile(
    entry,
    `
    setInterval(() => {}, 1000);
    process.on('message', m => {
      if (m.operation === 'start') process.send({id:m.id,result:{protocol:1,generation:m.input.generation,chat:m.input.chat,ready:true}});
      if (m.operation === 'disconnect') process.disconnect();
    });
  `,
  )
  const child = await supervise({
    node,
    entry,
    resources: directory,
    stateDir: directory,
    generation: 1,
    chat: "disconnect",
    connection: { apiKey: "fixture", password: "", url: "https://example.test", username: "test" },
  })
  const deadline = Promise.withResolvers<string[]>()
  const timer = setTimeout(() => deadline.resolve(["TIMEOUT"]), 2000)
  try {
    const pending = Promise.all(
      [child.request("pending"), child.request("disconnect")].map((request) =>
        request.then(
          () => "UNEXPECTED_REPLY",
          (error: Error) => error.message,
        ),
      ),
    )
    expect(await Promise.race([pending, deadline.promise])).toEqual([
      "LOGINOM_RUNTIME_DISCONNECTED",
      "LOGINOM_RUNTIME_DISCONNECTED",
    ])
    await expect(child.request("future")).rejects.toThrow("LOGINOM_RUNTIME_DISCONNECTED")
  } finally {
    clearTimeout(timer)
    await expect(child.close()).rejects.toThrow("LOGINOM_RUNTIME_CLEANUP_FAILED")
    await rm(directory, { recursive: true, force: true })
  }
}, 12000)

// Windows Runtime fixture: reports the Host-provided browser profile, writes a
// Chromium-style file there and never removes the profile itself.
async function windowsRuntime(directory: string, mode: "acknowledge" | "ignore-close" | "fail-start" | "no-start-reply") {
  const report = join(directory, "report.json")
  const go = join(directory, "go")
  const entry = join(directory, mode + ".mjs")
  await writeFile(entry, `
    import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    setInterval(() => {}, 1000);
    const mode = ${JSON.stringify(mode)};
    process.on('message', async ({ id, operation, input }) => {
      if (operation === 'start') {
        const profile = input.windowsBrowserProfile;
        const existed = typeof profile === 'string' && existsSync(profile);
        if (typeof profile === 'string') {
          mkdirSync(join(profile, 'Default'), { recursive: true });
          writeFileSync(join(profile, 'Default', 'Cookies'), 'owned');
        }
        writeFileSync(${JSON.stringify(report + ".tmp")}, JSON.stringify({ pid: process.pid, profile, existed }));
        renameSync(${JSON.stringify(report + ".tmp")}, ${JSON.stringify(report)});
        if (mode === 'no-start-reply') return;
        if (mode === 'fail-start') {
          while (!existsSync(${JSON.stringify(go)})) await new Promise((resolve) => setTimeout(resolve, 20));
          process.send({ id, error: 'LOGINOM_RUNTIME_FAILED' });
          return;
        }
        process.send({ id, result: { protocol: 1, generation: input.generation, chat: input.chat, ready: true } });
      }
      if (operation === 'close' && mode !== 'ignore-close') process.send({ id, result: { closed: true } }, () => process.exit(0));
    });
  `)
  const reported = async () => {
    const deadline = AbortSignal.timeout(10_000)
    while (!(await Bun.file(report).exists())) {
      deadline.throwIfAborted()
      await Bun.sleep(20)
    }
    return (await Bun.file(report).json()) as { pid: number; profile: string; existed: boolean }
  }
  return { entry, go, reported }
}

async function windowsFixture(run: (directory: string, node: string) => Promise<void>) {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node || !process.env.SystemRoot) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE and SystemRoot")
  // GitHub runners name TEMP with 8.3 short names; the Host reports real paths.
  const directory = await realpath(await mkdtemp(join(tmpdir(), "loginom-windows-profile-")))
  try {
    await run(directory, node)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function holdLock(file: string, directory: string) {
  const locked = join(directory, "locked")
  const release = join(directory, "release")
  const script = `
    $ErrorActionPreference = 'Stop'
    $handle = [IO.File]::Open($env:LOGINOM_TEST_LOCK_FILE, 'Open', 'ReadWrite', 'None')
    try {
      [IO.File]::WriteAllText($env:LOGINOM_TEST_LOCKED, 'held')
      $deadline = (Get-Date).AddSeconds(20)
      while (!(Test-Path -LiteralPath $env:LOGINOM_TEST_RELEASE) -and (Get-Date) -lt $deadline) {
        Start-Sleep -Milliseconds 50
      }
    } finally { $handle.Dispose() }
  `
  const holder = Bun.spawn(
    [join(process.env.SystemRoot ?? "", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    {
      env: { ...process.env, LOGINOM_TEST_LOCK_FILE: file, LOGINOM_TEST_LOCKED: locked, LOGINOM_TEST_RELEASE: release },
      stdout: "ignore", stderr: "ignore",
    },
  )
  return {
    async held() {
      const deadline = AbortSignal.timeout(10_000)
      while (!(await Bun.file(locked).exists())) {
        deadline.throwIfAborted()
        await Bun.sleep(20)
      }
    },
    async release() {
      await writeFile(release, "")
      return holder.exited
    },
  }
}

// By default TEMP is drive-relative: it would resolve against different drives in Host and Runtime.
const launch = (directory: string, node: string, entry: string, root: string, temp = root.slice(2)) => ({
  node, entry, resources: directory, stateDir: directory, generation: 1, chat: "profile",
  environment: { ...process.env, TEMP: temp, TMP: root },
  connection: { apiKey: "", password: "", url: "https://example.test", username: "test" },
})

test.skipIf(process.platform !== "win32")(
  "Host removes the Windows profile it created after a ready Runtime exits, with or without a close reply",
  () => windowsFixture(async (directory, node) => {
    const observed = []
    for (const mode of ["acknowledge", "ignore-close"] as const) {
      const root = join(directory, mode)
      await mkdir(root)
      const fixture = await windowsRuntime(root, mode)
      const child = await supervise(launch(directory, node, fixture.entry, root))
      const reported = await fixture.reported()
      // The second Runtime skips close; Host kills it during the shared cleanup budget.
      const close = await child.close().then(() => "closed", (error: Error) => error.message)
      // Resolve a drive-relative report against the Runtime's own drive, as Runtime did.
      const profile = resolve(directory, reported.profile)
      observed.push({ mode, close, existed: reported.existed, root: dirname(profile),
        qualified: /^[A-Za-z]:\\/.test(reported.profile), removed: await stat(profile).then(() => false, () => true) })
    }
    expect(observed).toEqual([
      { mode: "acknowledge", close: "closed", existed: true, root: join(directory, "acknowledge"), qualified: true, removed: true },
      { mode: "ignore-close", close: "LOGINOM_RUNTIME_CLEANUP_FAILED", existed: true, root: join(directory, "ignore-close"),
        qualified: true, removed: true },
    ])
  }),
  60_000,
)

test.skipIf(process.platform !== "win32")(
  "Windows Runtime starts with UNC TEMP and TMP or an unavailable first local root",
  () => windowsFixture(async (directory, node) => {
    const unc = String.raw`\\fixture.invalid\share\Temp`
    const localAppData = join(directory, "app")
    const temp = join(directory, "temp")
    await mkdir(localAppData)
    await mkdir(temp)
    for (const roots of [
      { TEMP: unc, TMP: unc, expected: join(localAppData, "LoginomAIAgentTemp") },
      { TEMP: join(directory, "missing"), TMP: temp, expected: temp },
    ]) {
      const fixture = await windowsRuntime(directory, "acknowledge")
      const input = launch(directory, node, fixture.entry, roots.TMP, roots.TEMP)
      const child = await supervise({ ...input, environment: { ...input.environment, LOCALAPPDATA: localAppData } })
      const reported = await fixture.reported()
      await child.close()
      expect(reported.existed).toBe(true)
      expect(dirname(reported.profile)).toBe(await realpath(roots.expected))
      await expect(stat(reported.profile)).rejects.toMatchObject({ code: "ENOENT" })
    }
  }),
  15_000,
)

test.skipIf(process.platform !== "win32")(
  "Windows Host logs the cleanup timeout and preserves the profile without exit confirmation",
  () => windowsFixture(async (directory, node) => {
    const fixture = await windowsRuntime(directory, "acknowledge")
    const processes: { fork(entry: string, args: string[], options: ForkOptions): ChildProcess } = childProcess
    const originalFork = processes.fork
    const workerExited = Promise.withResolvers<void>()
    const watch = spyOn(processes, "fork").mockImplementation((entry, args, options) => {
      const worker = originalFork(entry, args, options)
      worker.on("exit", () => workerExited.resolve())
      const originalOnce = worker.once.bind(worker)
      // Let the real worker exit but withhold exit confirmation from the supervisor.
      spyOn(worker, "once").mockImplementation((event, listener) =>
        event === "exit" ? worker : originalOnce(event, listener))
      return worker
    })
    const child = await (async () => {
      try {
        return await supervise(launch(directory, node, fixture.entry, directory))
      } finally {
        watch.mockRestore()
      }
    })()
    const { profile } = await fixture.reported()
    await expect(child.close()).rejects.toThrow("LOGINOM_RUNTIME_CLEANUP_FAILED")
    await workerExited.promise
    const deadline = AbortSignal.timeout(2_000)
    while (true) {
      deadline.throwIfAborted()
      const diagnostic = (await readdir(directory)).find((name) => /^runtime-close-.*\.json$/.test(name))
      if (diagnostic) {
        expect(await Bun.file(join(directory, diagnostic)).json()).toMatchObject({
          closed_ack: true, exit_code: null, exit_signal: null, cleanup_timeout: true,
        })
        break
      }
      await Bun.sleep(20)
    }
    expect(await readFile(join(profile, "Default", "Cookies"), "utf8")).toBe("owned")
  }),
  15_000,
)

test.skipIf(process.platform !== "win32")(
  "the real managed Runtime leaves the Host-provided Windows profile after close",
  () => windowsFixture(async (directory, node) => {
    const profile = join(directory, "owned")
    await mkdir(profile)
    const source = new URL("../../loginom-runtime/src/managed-entry.mjs", import.meta.url)
    const entry = join(directory, "managed.mjs")
    await writeFile(entry, `
      import { registerHooks } from 'node:module';
      const resources = ${JSON.stringify(new URL("resources.mjs", source).href)};
      const login = ${JSON.stringify(new URL("connection-check.mjs", source).href)};
      registerHooks({ load(url, context, next) {
        if (url === resources) return { shortCircuit: true, format: 'module',
          source: 'export async function verifyResources() { return {manifestHash:"fixture",manifest:{}} }' };
        if (url === login) return { shortCircuit: true, format: 'module', source: \`
          import { writeFile } from 'node:fs/promises';
          import { join } from 'node:path';
          export const loginomAddress = url => url;
          export const reauthenticateReloadedPage = () => {};
          export const loginBrowser = async ({ profile }) => writeFile(join(profile, "Cookies"), "owned");
        \` };
        return next(url, context);
      } });
      await import(${JSON.stringify(source.href)});
    `)
    const child = childProcess.fork(entry, [], { execPath: node, stdio: ["ignore", "ignore", "ignore", "ipc"] })
    const exited = once(child, "exit")
    try {
      const input = launch(directory, node, entry, directory)
      const started = once(child, "message", { signal: AbortSignal.timeout(5_000) })
      child.send({ operation: "start", id: "start", input: {
        ...input, protocol: 1, validation: true, windowsBrowserProfile: profile,
      } })
      expect((await started)[0]).toMatchObject({ id: "start", result: { checked: true } })
      const closed = once(child, "message", { signal: AbortSignal.timeout(5_000) })
      child.send({ operation: "close", id: "close" })
      expect((await closed)[0]).toMatchObject({ id: "close", result: { closed: true } })
      expect(await Promise.race([exited, Bun.sleep(5_000).then(() => "still running")])).toEqual([0, null])
      expect(await readFile(join(profile, "Cookies"), "utf8")).toBe("owned")
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
      await exited
    }
  }),
  20_000,
)

test.skipIf(process.platform !== "win32")(
  "the next dock_prepare starts a fresh Runtime and sweeps a locked profile after Host SIGKILL",
  () => windowsFixture(async (directory, node) => {
    const resources = join(directory, "resources")
    const root = join(directory, "host")
    const temp = join(directory, "temp")
    const unowned = join(temp, "lbOther1")
    const report = join(directory, "first.json")
    const fail = join(directory, "fail")
    await mkdir(unowned, { recursive: true })
    await writeFile(join(unowned, "sentinel"), "unowned")
    await mkdir(join(resources, "bin"), { recursive: true })
    await copyFile(node, join(resources, "bin", "node.exe"))
    await stageKnowledgeFixture(resources)
    await writeFile(join(resources, "resource-manifest.json"), "{}")
    await writeFile(join(resources, "runtime/src/managed-entry.mjs"), `
      import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      const report = ${JSON.stringify(report)};
      const fail = ${JSON.stringify(fail)};
      let profile;
      process.on('message', async ({ id, operation, input }) => {
        if (operation === 'start') {
          profile = input.windowsBrowserProfile;
          if (!existsSync(report)) {
            setInterval(() => {}, 1000);
            mkdirSync(join(profile, 'Default'));
            writeFileSync(join(profile, 'Default', 'Cookies'), 'owned');
            writeFileSync(report + '.tmp', JSON.stringify({ profile, pid: process.pid }));
            renameSync(report + '.tmp', report);
            while (!existsSync(fail)) await new Promise(resolve => setTimeout(resolve, 20));
            process.send({ id, error: 'LOGINOM_RUNTIME_FAILED' }, () => process.disconnect());
            return;
          }
          process.send({ id, result: { protocol: 1, generation: input.generation, chat: input.chat, ready: true } });
        }
        if (operation === 'call' && input.name === 'dock_prepare')
          process.send({ id, result: { result: { prepared: true, profile }, recoveryPending: false } });
        if (operation === 'close') {
          process.send({ id, result: { closed: true } }, () => setTimeout(() => process.disconnect(), 100));
        }
      });
    `)
    const codec = credentials("linux")
    const store = connectionStore(join(root, "connection"), codec)
    await store.stage({ generation: 1, revision: 1, url: "http://example.test", username: "test", password: "", apiKey: "" })
    await store.activate(1)
    const host = await createLoginomHost({ root, resources, codec, strictRecovery: true, headless: true,
      environment: { ...process.env, TEMP: temp, TMP: temp } })
    const requests = new EventEmitter()
    const replies = new EventEmitter()
    const port = loginomHostPort(
      { postMessage: (value) => replies.emit("message", { data: value }), on: requests.on.bind(requests), start() {} },
      host,
    )
    const client = transport({
      postMessage: (value) => requests.emit("message", { data: value }), on: replies.on.bind(replies), start() {},
    })
    let first: Promise<unknown> | undefined
    try {
      await waitForKnowledge(host)
      await client.request("acquire", { run: "one", session: "chat" })
      await client.request("scope", {
        run: "one", mode: "bind", scope: { taskMessageID: "msg_original", profile: "loginom-automation" },
      })
      const prepare = () => client.request("call", {
        run: "one", name: "dock_prepare", args: { intent: "new_draft", timeout_ms: 20_000 }, userMessage: "msg_original",
      })
      const attempted = prepare()
      first = attempted.catch(() => undefined)
      const reported = AbortSignal.timeout(10_000)
      while (!(await Bun.file(report).exists())) {
        reported.throwIfAborted()
        await Bun.sleep(20)
      }
      const { pid, profile } = await Bun.file(report).json()
      const lock = holdLock(join(profile, "Default", "Cookies"), directory)
      try {
        await lock.held()
        await writeFile(fail, "")
        await expect(attempted).rejects.toThrow("LOGINOM_RUNTIME_CLEANUP_FAILED")
      } finally {
        await lock.release()
      }
      expect(await readFile(join(profile, "Default", "Cookies"), "utf8")).toBe("owned")
      const replacement = await prepare()
      await expect(stat(profile)).rejects.toMatchObject({ code: "ENOENT" })
      const liveProfiles = (await readdir(temp)).filter((name) => name !== basename(unowned))
      expect(liveProfiles).toHaveLength(1)
      const live = join(temp, liveProfiles[0])
      expect(live).not.toBe(profile)
      expect(replacement).toEqual({ prepared: true, profile: live })
      expect(await readFile(join(unowned, "sentinel"), "utf8")).toBe("unowned")

      const runtime = join(root, "runtime")
      const evidence = AbortSignal.timeout(5_000)
      let diagnostic: string | undefined
      while (!diagnostic) {
        evidence.throwIfAborted()
        diagnostic = (await readdir(runtime)).find((name) => name.startsWith(`runtime-close-${pid}-`) && name.endsWith(".json"))
        if (!diagnostic) await Bun.sleep(20)
      }
      expect(await Bun.file(join(runtime, diagnostic)).json()).toMatchObject({ closed_ack: false, exit_signal: "SIGKILL" })
      await expect(host.close()).rejects.toThrow("LOGINOM_RUNTIME_CLEANUP_FAILED")
      const healthyClose = (await readdir(runtime)).find((name) =>
        name.startsWith("runtime-close-") && name.endsWith(".json") && name !== diagnostic)
      expect(await Bun.file(join(runtime, healthyClose ?? "")).json()).toMatchObject({ closed_ack: true, exit_code: 0 })
    } finally {
      await writeFile(fail, "")
      await first
      client.close()
      await port.close().catch(() => undefined)
      await host.close().catch(() => undefined)
    }
  }),
  40_000,
)

test.skipIf(process.platform !== "win32").each(["deadline", "abort"] as const)(
  "Windows profile allocation leaves no worker or profile after startup %s",
  (mode) => windowsFixture(async (directory, node) => {
    const temp = join(directory, "temp")
    await mkdir(temp)
    const fixture = await windowsRuntime(directory, "acknowledge")
    const mutations: { mkdtemp(path: string): Promise<string> } = fs
    const original = mutations.mkdtemp
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const finished = Promise.withResolvers<string>()
    const stalled = spyOn(mutations, "mkdtemp").mockImplementation(async (path) => {
      entered.resolve()
      await release.promise
      const created = await original(path)
      finished.resolve(created)
      return created
    })
    const controller = new AbortController()
    const startup = supervise({ ...launch(directory, node, fixture.entry, temp, temp),
      startupDeadline: Date.now() + (mode === "deadline" ? 1_000 : 10_000) }, controller.signal)
    const refused = startup.catch((error: unknown) => error)
    try {
      await entered.promise
      if (mode === "abort") controller.abort(new Error("fixture abort"))
      expect(await refused).toMatchObject(mode === "abort"
        ? { message: "fixture abort", cancelled: true, cleanupConfirmed: true }
        : { message: "LOGINOM_RUNTIME_TIMEOUT", cleanupConfirmed: true })
      expect(await readdir(temp)).toEqual([])
    } finally {
      stalled.mockRestore()
      release.resolve()
    }
    const created = await finished.promise
    const deadline = AbortSignal.timeout(5_000)
    while (await stat(created).then(() => true, () => false)) {
      deadline.throwIfAborted()
      await Bun.sleep(20)
    }
    expect(await Bun.file(join(directory, "report.json")).exists()).toBe(false)
  }),
  15_000,
)

test.skipIf(process.platform !== "win32")(
  "failed startup keeps a Windows profile whose TEMP parent became a junction",
  () => windowsFixture(async (directory, node) => {
    const root = join(directory, "temp")
    const victim = join(directory, "victim")
    await mkdir(root)
    const fixture = await windowsRuntime(directory, "fail-start")
    const startup = supervise(launch(directory, node, fixture.entry, root, root)).then(() => null, (error: unknown) => error)
    try {
      const name = basename((await fixture.reported()).profile)
      await mkdir(join(victim, name), { recursive: true })
      await writeFile(join(victim, name, "sentinel"), "user data")
      await rename(root, root + "-moved")
      await symlink(victim, root, "junction")
      await writeFile(fixture.go, "")
      const error = await startup
      expect({
        cleanupConfirmed: error instanceof Error && "cleanupConfirmed" in error ? error.cleanupConfirmed : error,
        sentinel: await readFile(join(victim, name, "sentinel"), "utf8").catch(() => "removed through the junction"),
        profile: await readFile(join(root + "-moved", name, "Default", "Cookies"), "utf8").catch(() => "missing"),
      }).toEqual({ cleanupConfirmed: false, sentinel: "user data", profile: "owned" })
    } finally {
      await writeFile(fixture.go, "")
      await startup
    }
  }),
  30_000,
)

test.skipIf(process.platform !== "win32")(
  "failed startup removes the Windows profile after worker exit and a delayed lock release",
  () => windowsFixture(async (directory, node) => {
    const root = join(directory, "temp")
    await mkdir(root)
    const fixture = await windowsRuntime(directory, "no-start-reply")
    const startup = supervise(launch(directory, node, fixture.entry, root)).then(() => null, (error: unknown) => error)
    const reported = await fixture.reported()
    const lock = holdLock(join(reported.profile, "Default", "Cookies"), directory)
    try {
      await lock.held()
      process.kill(reported.pid, "SIGKILL")
      await Bun.sleep(650)
      expect(await lock.release()).toBe(0)
      expect(await startup).toMatchObject({ cleanupConfirmed: false })
      await expect(stat(reported.profile)).rejects.toMatchObject({ code: "ENOENT" })
    } finally {
      await lock.release()
      await startup
    }
  }),
  35_000,
)

test.skipIf(process.platform !== "win32")(
  "a Windows profile lock that outlasts the removal budget fails cleanup on time",
  () => windowsFixture(async (directory, node) => {
    const root = join(directory, "temp")
    await mkdir(root)
    const fixture = await windowsRuntime(directory, "acknowledge")
    const child = await supervise(launch(directory, node, fixture.entry, root))
    const reported = await fixture.reported()
    const lock = holdLock(join(reported.profile, "Default", "Cookies"), directory)
    try {
      await lock.held()
      const started = performance.now()
      await expect(child.close()).rejects.toThrow("LOGINOM_RUNTIME_CLEANUP_FAILED")
      const elapsed = performance.now() - started
      expect(elapsed).toBeGreaterThan(3_000)
      expect(elapsed).toBeLessThan(9_000)
    } finally {
      expect(await lock.release()).toBe(0)
    }
    // Read only after release: the holder opened the file with no sharing.
    expect(await readFile(join(reported.profile, "Default", "Cookies"), "utf8")).toBe("owned")
  }),
  35_000,
)
