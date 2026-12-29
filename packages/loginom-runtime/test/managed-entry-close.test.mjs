import test from "node:test"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { fileURLToPath, pathToFileURL } from "node:url"
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"

for (const scenario of ["foreign-socket", "natural-exit", "browser-log", "reply-log", "terminal-log", "resource-fifo-audit-error", "resource-fifo-success", "save-without-stream-size"]) test(`checked managed close: ${scenario}`, {
  skip: (scenario === "terminal-log" || scenario.startsWith("resource-fifo")) && process.platform !== "linux" && "Linux FIFO fixture",
}, async (t) => {
  const heldSocket = scenario === "foreign-socket"
  const stalledStage = scenario === "browser-log" ? "browser" : scenario === "reply-log" ? "bridge" : null
  const terminalLog = scenario === "terminal-log"
  const resourceFifo = scenario.startsWith("resource-fifo")
  const auditError = Boolean(stalledStage) || terminalLog || scenario === "resource-fifo-audit-error"
  const save = scenario === "save-without-stream-size"
  const directory = await mkdtemp(join(tmpdir(), "managed-exit-fallback-"))
  // Entry, input validation and resource closure remain byte-identical. Only
  // external browser/MCP boundaries are fixtures, as in managed-work-entry.
  for (const name of ["managed-entry", "managed-resources-close", "start-input", "call-timeout", "short-login-timeouts", "validation-phases", "dashboard-storage", "browser-window", "protected-operation", "window-guard", "window-panel", "package-copy-storage", "package-copy-source"]) {
    await mkdir(join(directory, "src"), { recursive: true })
    await copyFile(new URL(`../src/${name}.mjs`, import.meta.url), join(directory, "src", `${name}.mjs`))
  }
  await copyFile(new URL("../src/window-observer.mjs", import.meta.url), join(directory, "src/window-observer.mjs"))
  await mkdir(join(directory, "client/lib"), { recursive: true })
  for (const name of ["artifact-delivery-timeout", "browser-downloads", "step-progress", "package-copy", "loginom-feed-metadata"])
    await copyFile(new URL(`../client/lib/${name}.mjs`, import.meta.url), join(directory, "client/lib", `${name}.mjs`))
  await writeFile(join(directory, "client/lib/saved-package-reader.mjs"),
    `export * from ${JSON.stringify(new URL("../client/lib/saved-package-reader.mjs", import.meta.url).href)};`)
  const files = {
    "src/resources.mjs": "export async function verifyResources() { return {manifestHash:'fixture',manifest:{}} }",
    "src/connection-check.mjs": `import { writeFile } from 'node:fs/promises';
      export const loginomAddress=value=>value;
      export async function loginBrowser(){return {context:{close:async()=>writeFile(${JSON.stringify(join(directory,"window-closed"))},'closed')}}}
      export async function reauthenticateReloadedPage(){throw Error('close fixture does not log in again')}`,
    "client/package.json": '{"type":"module"}',
    "client/lib/session.mjs": `export async function createSession(config,{managed}) { return {
      directory:managed.directory,browserConfig:${JSON.stringify(join(directory, "browser.json"))},
      metadata:{client:'fixture',clientRevision:'fixture',workspaceReady:false}} }`,
    "client/lib/execution-journal.mjs": "export const createExecutionJournal=()=>async()=>{}",
    "client/lib/catalog.mjs": "export const startupDiagnostic=()=>undefined",
    "client/lib/artifacts.mjs": "export const admitStartupArtifacts=async()=>[]; export const artifactFailure=()=>undefined",
    "client/lib/bridge.mjs": `export async function createBridge(){return {
      server:{connect:async()=>{}},close:async({closeOuterBrowser})=>{
        if (${auditError}) await closeOuterBrowser();
        return {browser_transport_closed:true,browser_process_terminated:true,clipboard_leases_retained:0,
          ...(${auditError}?{package_cleanup:{policy:'last_confirmed_own_save',status:'BLOCKED',
            audit_error:{code:'CLEANUP_AUDIT_DEADLINE'}}}:{})};
      }}}`,
    "client/node_modules/@modelcontextprotocol/sdk/package.json": '{"type":"commonjs"}',
    "client/node_modules/@modelcontextprotocol/sdk/client/index.js": "exports.Client=class {async connect(){} async close(){}}",
    "client/node_modules/@modelcontextprotocol/sdk/inMemory.js": "exports.InMemoryTransport={createLinkedPair:()=>[{},{}]}",
    "client/node_modules/@playwright/mcp/package.json": '{"type":"commonjs","main":"index.js"}',
    "client/node_modules/@playwright/mcp/index.js": "exports.createConnection=async()=>({connect:async()=>{},close:async()=>{}})",
    "browser.json": "{}",
  }
  for (const [name, contents] of Object.entries(files)) {
    await mkdir(dirname(join(directory, name)), { recursive: true })
    await writeFile(join(directory, name), contents)
  }
  if (save) {
    for (const name of ["src/saved-copy-readback", "client/lib/write-outcome"])
      await writeFile(join(directory, name + ".mjs"), `export * from ${JSON.stringify(new URL(`../${name}.mjs`, import.meta.url).href)};`)
    await writeFile(join(directory, "src/connection-check.mjs"), `
      import { runInNewContext } from 'node:vm';
      export const loginomAddress = value => value;
      export async function loginBrowser() {
        const storage = {
          GetFileInfo: async () => ({ Size: 10 * 1024 * 1024, Time: new Date(1000) }),
          OpenFile: async () => ({ ReadBuffer: () => new Promise(() => {}) }),
        };
        const FServerConnection = { Connected: true, UserName: 'fixture', Session: { get_FileStorage: () => storage } };
        const page = { evaluate: (fn, input) => runInNewContext('(' + fn + ')(input)', {
          input, btoa, ReleaseObject: async () => {}, location: new URL('http://example.test'),
          bg: { TBGFileOpenMode: { fomRead: 0 }, TBGShareFileMode: { sfmShareDenyWrite: 2 },
            app: { Application: { FInstance: { FMainForm: { FMapTree: { FServerConnection } } } } } },
        }), on() {} };
        return { context: { pages: () => [page], on() {}, close: async () => {} }, page };
      }
      export const reauthenticateReloadedPage = () => {};
    `)
    await writeFile(join(directory, "client/lib/bridge.mjs"), `export async function createBridge() { return {
      server: { connect: async () => {} }, close: async () => ({
        browser_transport_closed: true, browser_process_terminated: true, clipboard_leases_retained: 0,
      }), knowsWriteOperation: () => false, hasUnconfirmedNodeOutputCleanup: () => false,
      trackedStep: (_name, _args, dispatch) => dispatch(), graphSnapshot: async () => null,
      hasUnsettledWork: () => false, hasReadCleanupPending: () => false, hasActiveWork: () => false,
    }; }`)
    await writeFile(join(directory, "client/lib/session.mjs"), `export async function createSession(_config, {managed}) { return {
      directory: managed.directory, browserConfig: ${JSON.stringify(join(directory, "browser.json"))},
      artifactStore: { outputFiles: async () => [] }, metadata: { workspaceReady: true },
    }; }`)
    await writeFile(join(directory, "client/node_modules/@modelcontextprotocol/sdk/client/index.js"), `
      exports.Client = class { async connect() {} async close() {} async callTool() { return { structuredContent: { saved: true } }; } };
    `)
  }
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { createServer } from 'node:net';
    import { syncBuiltinESMExports } from 'node:module';
    import fs from 'node:fs';
    import processes from 'node:child_process';
    const stalledStage = ${JSON.stringify(stalledStage)};
    if (stalledStage) {
      const spawn=processes.spawn;
      processes.spawn=(executable,args,options)=>{
        const path=args.findIndex(argument=>argument.endsWith('resource-close.jsonl'));
        if (path!==-1 && args[path+1].trim().split('\\n').map(JSON.parse).some(row=>row.stage===stalledStage
            && row.status===(stalledStage==='browser'?'started':'fulfilled'))) {
          fs.writeFileSync(${JSON.stringify(join(directory,"journal-stalled"))},'stalled');
          return spawn(executable,['-e','setInterval(()=>{},1000)'],options);
        }
        return spawn(executable,args,options);
      };
      syncBuiltinESMExports();
    }
    ${heldSocket ? "const socket=createServer(); await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));" : ""}
    await import(${JSON.stringify(pathToFileURL(join(directory, "src/managed-entry.mjs")).href)});
  `], { stdio: ["ignore", "ignore", "ignore", "ipc"] })
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit")
      child.kill("SIGKILL")
      await exited
    }
    await rm(directory, { recursive: true, force: true })
  })
  const ready = once(child, "message", { signal: AbortSignal.timeout(5000) })
  child.send({ id: "start", operation: "start", input: { protocol: 1, generation: 1, chat: "fixture",
    stateDir: join(directory, "state"), resources: directory, endpoint: "http://example.test",
    connection: { url: "http://example.test", username: "fixture", password: "", apiKey: "fixture" } } })
  assert.equal((await ready)[0].result?.ready, true)
  if (save) {
    const input = { name: "dock_action_run", arguments: { action_key: "package.save_as", operation_id: "save",
      parameters: { path: "/fixture/packages/target.lgp" } } }
    const request = async (operation) => {
      const pending = once(child, "message", { signal: AbortSignal.timeout(5000) })
      child.send({ id: operation, operation, input })
      const [reply] = await pending
      return reply.result
    }
    const intent = await request("write-outcome.prepare")
    assert.equal(intent?.effect, "save")
    assert.equal(intent.baseline.savedDigest, null)
    assert.deepEqual((await request("call"))?.result.structuredContent, { saved: true })
  }
  const attempts = join(directory, "state/generations/1/chats/fixture/attempts")
  const [attempt] = await readdir(attempts)
  const trace = join(attempts, attempt, "terminal-close.jsonl")
  // The Windows profile lives in the system's temporary directory, so the owner records where.
  const owner = JSON.parse(await readFile(join(attempts, attempt, "owner.json"), "utf8"))
  assert.equal(owner.pid, child.pid)
  if (process.platform === "win32") assert.match(owner.profile, /[\\/]lb[A-Za-z0-9]{6}$/)
  else assert.deepEqual(Object.keys(owner), ["version", "pid"])
  const profile = process.platform !== "win32" && join(attempts, attempt, "browser-profile")
  if (profile) {
    await mkdir(join(profile, "Default"), { recursive: true })
    await writeFile(join(profile, "Default/Cookies"), "fixture")
  }
  if (terminalLog || resourceFifo) {
    // The writer cannot open this FIFO until a reader connects. This holds
    // synchronous and asynchronous writes without racing two real timers.
    const fifoPath = resourceFifo ? join(attempts, attempt, "resource-close.jsonl") : trace
    const fifo = spawnSync("mkfifo", [fifoPath], { encoding: "utf8" })
    assert.equal(fifo.status, 0, fifo.stderr)
  }
  const reply = once(child, "message", { signal: AbortSignal.timeout(terminalLog ? 1000 : stalledStage ? 2500 : 5000) })
  const exited = once(child, "exit", { signal: AbortSignal.timeout(terminalLog ? 2500 : 4500) })
  void exited.catch(() => undefined)
  const started = performance.now()
  child.send({ id: "close", operation: "close", ...(auditError || resourceFifo ? { input: { deadline: Date.now() + (terminalLog || resourceFifo ? 1000 : 2000) } } : {}) })
  if (auditError) {
    assert.deepEqual((await reply)[0], { id: "close", error: "LOGINOM_RUNTIME_CLEANUP_FAILED", audit_error: { code: "CLEANUP_AUDIT_DEADLINE" } })
    assert.deepEqual(await exited, [1, null])
    if (stalledStage) assert.equal(await readFile(join(directory,"journal-stalled"),"utf8"), "stalled")
    assert.equal(await readFile(join(directory,"window-closed"),"utf8"), "closed")
    if (profile) assert.equal(await readFile(join(profile, "Default/Cookies"), "utf8"), "fixture", "an unconfirmed package cleanup keeps the profile")
    t.diagnostic(`Close error and exit observed after ${Math.round(performance.now()-started)} ms with ${stalledStage ?? (resourceFifo ? "resource" : "terminal")} diagnostics stalled`)
    return
  }
  assert.deepEqual((await reply)[0], { id: "close", result: { closed: true } })
  if (resourceFifo) {
    assert.equal(await readFile(join(directory,"window-closed"),"utf8"), "closed")
  } else t.diagnostic(`Close ACK received; foreign TCP listener=${heldSocket}`)
  assert.deepEqual(await exited, [0, null])
  if (profile) assert.ok(!(await readdir(join(attempts, attempt))).includes("browser-profile"), "a closed attempt leaves its browser profile")
  if (resourceFifo) {
    t.diagnostic(`Close ACK, closed window and exit observed after ${Math.round(performance.now()-started)} ms`)
    return
  }
  assert.ok(performance.now() - started < 5000)
  const stages = (await readFile(trace, "utf8"))
    .trim().split("\n").map(line => JSON.parse(line).stage)
  assert.equal(stages.includes("exit_fallback"), heldSocket)
  assert.equal(stages.at(-1), "exit_event")
  t.diagnostic(`terminal-close stages: ${stages.join(", ")}`)
})

test("checked managed close does not wait for a completed operation's race timeout", async (t) => {
  // Pinned Playwright waitForCompletion races completed requests against a
  // referenced 5s timeout without cancelling the losing timer.
  const entry = new URL("../src/managed-entry.mjs", import.meta.url).href
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    await import(${JSON.stringify(entry)});
    await Promise.race([Promise.resolve(), new Promise(resolve => setTimeout(resolve, 5000))]);
    process.send({ ready: true });
  `], { stdio: ["ignore", "ignore", "ignore", "ipc"] })
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, "exit")
    child.kill("SIGKILL")
    await exited
  })
  assert.deepEqual((await once(child, "message", { signal: AbortSignal.timeout(5000) }))[0], { ready: true })
  const reply = once(child, "message", { signal: AbortSignal.timeout(5000) })
  const exited = once(child, "exit", { signal: AbortSignal.timeout(1500) })
  child.send({ id: "close", operation: "close" })
  assert.deepEqual((await reply)[0], { id: "close", result: { closed: true } })
  t.diagnostic("Resource close ACK received with a completed operation's timeout still pending")
  assert.deepEqual(await exited, [0, null])
})

test("managed entry closes while a background V8 allocation waits for foreground GC", async (t) => {
  // Exercise the real entrypoint with Node's reproducer for nodejs/node#66171:
  // process.exit() joins platform workers before disposing their isolate.
  const entry = new URL("../src/managed-entry.mjs", import.meta.url).href
  const child = spawn(process.execPath, ["--stress-concurrent-allocation", "--input-type=module", "-e", `
    import { pbkdf2, pbkdf2Sync } from 'node:crypto';
    await import(${JSON.stringify(entry)});
    const keep = [];
    for (let i = 0; i < 1e5; i++) keep.push({ i });
    const started = process.hrtime.bigint();
    pbkdf2Sync('a', 'b', 2e5, 64, 'sha512');
    const iterations = Math.ceil(1e9 / (Number(process.hrtime.bigint() - started) / 2e5));
    setTimeout(() => {
      pbkdf2('a', 'b', iterations, 64, 'sha512', () => {});
      for (let i = 0; i < 40; i++) new Array(1e5).fill(i);
      process.send({ ready: true });
    }, 300);
  `], { stdio: ["ignore", "ignore", "ignore", "ipc"] })
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, "exit")
    child.kill("SIGKILL")
    await exited
  })
  assert.deepEqual((await once(child, "message", { signal: AbortSignal.timeout(15000) }))[0], { ready: true })
  const reply = once(child, "message", { signal: AbortSignal.timeout(5000) })
  const exited = once(child, "exit", { signal: AbortSignal.timeout(5000) })
  child.send({ id: "close", operation: "close" })
  assert.deepEqual((await reply)[0], { id: "close", result: { closed: true } })
  t.diagnostic("Resource close ACK received; waiting for actual exit without a signal")
  assert.deepEqual(await exited, [0, null])
})

for (const entry of ["managed-entry", "knowledge-entry"]) test(`${entry}: flushed close ACK exits even when a later IPC frame is incomplete`, async (t) => {
  // Use the native IPC pipe so libuv adds Windows IPC framing. An ordinary
  // stdio pipe carries raw bytes only on POSIX. Keep the trailing partial JSON
  // frame in the real Node decoder; it is not an admitted runtime request.
  const child = spawn(process.execPath, [fileURLToPath(new URL(`../src/${entry}.mjs`, import.meta.url))], {
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  })
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, "exit")
    child.kill("SIGKILL")
    await exited
  })
  const reply = once(child, "message", { signal: AbortSignal.timeout(5000) })
  const exited = once(child, "exit", { signal: AbortSignal.timeout(1500) })
  // Pinned Node's private handle is necessary to send an incomplete frame;
  // child.send() always appends a complete JSON message and newline.
  const channel = child[Object.getOwnPropertySymbols(child).find(key => key.description === "kChannelHandle")]
  const { WriteWrap } = process.binding("stream_wrap")
  const write = new WriteWrap()
  write.oncomplete = () => {}
  assert.equal(channel.writeUtf8String(write, JSON.stringify({ id: "close", operation: "close" }) + '\n{"id":'), 0)
  assert.deepEqual((await reply)[0], { id: "close", result: { closed: true } })
  assert.deepEqual(await exited, [0, null])
})

for (const scenario of ["unstarted", "invalid-start", "signal"]) {
  test(`actual managed entry acknowledges confirmed resource close after ${scenario}`, async (t) => {
    const entry = new URL("../src/managed-entry.mjs", import.meta.url)
    const args = process.platform === "win32" && scenario === "signal"
      ? ["--input-type=module", "-e", `process.on('message', m => { if (m?.fixture_signal === 'SIGTERM') process.emit('SIGTERM'); }); await import(${JSON.stringify(entry.href)});`]
      : [fileURLToPath(entry)]
    const child = spawn(process.execPath, args,
      { stdio: ["ignore", "pipe", "pipe", "ipc"] })
    t.after(async () => {
      if (child.exitCode !== null || child.signalCode !== null) return
      const exited = once(child, "exit")
      child.kill("SIGKILL")
      await exited
    })
    const message = () => once(child, "message", { signal: AbortSignal.timeout(5000) }).then(([value]) => value)
    if (scenario === "invalid-start") {
      const failed = message()
      child.send({ id: "start", operation: "start", input: { acceptanceCleanupPackage: "private-invalid-secret" } })
      const response = await failed
      assert.equal(response.id, "start")
      assert.equal(response.error, "LOGINOM_START_INVALID")
      assert.equal(JSON.stringify(response).includes("private-invalid-secret"), false)
    }
    if (scenario === "unstarted") {
      for (const operation of ["dashboardRead", "dashboardPublish"]) {
        const refused = message()
        child.send({ id: operation, operation, input: { binding: "private-sentinel" } })
        assert.deepEqual(await refused, { id: operation, error: "LOGINOM_NOT_READY" })
      }
    }
    if (scenario === "signal") {
      const ready = message()
      child.send({ id: "probe", operation: "list" })
      assert.deepEqual(await ready, { id: "probe", error: "LOGINOM_NOT_READY" })
      const exited = once(child, "exit", { signal: AbortSignal.timeout(5000) })
      if (process.platform === "win32") child.send({ fixture_signal: "SIGTERM" })
      else child.kill("SIGTERM")
      assert.deepEqual(await exited, [0, null])
      return
    }
    const reply = message()
    const exited = once(child, "exit", { signal: AbortSignal.timeout(5000) })
    child.send({ id: "close", operation: "close" })
    assert.deepEqual(await reply, { id: "close", result: { closed: true } })
    assert.deepEqual(await exited, [0, null])
  })
}
