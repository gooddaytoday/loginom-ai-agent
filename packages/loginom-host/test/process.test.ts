import { expect, test } from "bun:test"
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { dirname, join, relative } from "node:path"
import { tmpdir } from "node:os"
import { supervise } from "../src/supervisor"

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


test.skipIf(process.platform !== "win32")(
  "failed startup removes only the owned browser profile after worker exit and a delayed lock release",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "loginom-startup-profile-"))
    const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
    const windows = process.env.SystemRoot
    if (!node || !windows) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE and SystemRoot")
    const entry = join(directory, "child.mjs")
    const started = join(directory, "started")
    const locked = join(directory, "locked")
    const release = join(directory, "release")
    const abort = new AbortController()
    await writeFile(entry, `
      import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      process.on('message', ({ operation, input }) => {
        if (operation !== 'start') return;
        const profile = input.windowsBrowserProfile;
        if (!profile) process.exit(2);
        mkdirSync(profile);
        writeFileSync(join(profile, 'lock'), 'owned');
        writeFileSync(${JSON.stringify(started + '.tmp')}, process.pid + '\\n' + profile);
        renameSync(${JSON.stringify(started + '.tmp')}, ${JSON.stringify(started)});
      });
    `)
    const startup = supervise({
      node, entry, resources: directory, stateDir: directory, generation: 1, chat: "profile",
      environment: { ...process.env, TEMP: directory },
      connection: { apiKey: "", password: "", url: "https://example.test", username: "test" },
    }, abort.signal).then(() => null, (error: unknown) => error)
    const waitFor = async (path: string) => {
      const deadline = AbortSignal.timeout(8_000)
      while (!(await Bun.file(path).exists())) {
        deadline.throwIfAborted()
        await Bun.sleep(20)
      }
    }
    try {
      await waitFor(started)
      const [pid, profile] = (await readFile(started, "utf8")).split("\n")
      expect(profile).toBeDefined()
      if (!profile) throw Error("Runtime did not report its test profile")
      expect(relative(directory, dirname(profile))).toBe("")
      const lockScript = `
        $ErrorActionPreference = 'Stop'
        $handle = [IO.File]::Open($env:LOGINOM_TEST_LOCK_FILE, 'Open', 'ReadWrite', 'None')
        try {
          [IO.File]::WriteAllText($env:LOGINOM_TEST_LOCKED, 'held')
          $deadline = (Get-Date).AddSeconds(10)
          while (!(Test-Path -LiteralPath $env:LOGINOM_TEST_RELEASE) -and (Get-Date) -lt $deadline) {
            Start-Sleep -Milliseconds 50
          }
        } finally { $handle.Dispose() }
      `
      const holder = Bun.spawn(
        [join(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
          "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(lockScript, "utf16le").toString("base64")],
        {
          env: { ...process.env, LOGINOM_TEST_LOCK_FILE: join(profile, "lock"), LOGINOM_TEST_LOCKED: locked, LOGINOM_TEST_RELEASE: release },
          stdout: "ignore", stderr: "ignore",
        },
      )
      try {
        await waitFor(locked)
        const worker = Number(pid)
        expect(Number.isSafeInteger(worker) && worker > 0).toBe(true)
        process.kill(worker, "SIGKILL")
        await Bun.sleep(650)
        await writeFile(release, "")
        expect(await holder.exited).toBe(0)
        expect(await startup).toMatchObject({ cleanupConfirmed: false })
        await expect(stat(profile)).rejects.toMatchObject({ code: "ENOENT" })
        expect(await Bun.file(started).exists()).toBe(true)
      } finally {
        await writeFile(release, "")
        await holder.exited
      }
    } finally {
      abort.abort()
      await startup
      await rm(directory, { recursive: true, force: true })
    }
  },
  35_000,
)
