import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { pathToFileURL } from "node:url"
import { buildNodeHost } from "../script/build-node-host"
import { buildKeychain } from "../script/build-keychain"
import { launchNodeHost } from "../src/node-client"
import { connectionStore } from "../src/connection/connection-store"
import { cliCredentials } from "../src/connection/cli-credentials"
import { supervise } from "../src/supervisor"
import { createLoginomHost } from "../src/host"
import { stageKnowledgeFixture } from "./fixtures/knowledge"

const fixture = { directory: "", entry: "", supervisor: "", node: process.env.LOGINOM_AI_AGENT_TEST_NODE ?? "" }
beforeAll(async () => {
  if (!fixture.node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  fixture.directory = await mkdtemp(join(tmpdir(), "loginom-saved-package-policy-"))
  fixture.entry = await buildNodeHost(fixture.directory)
  const built = await Bun.build({ entrypoints: [join(import.meta.dir, "../src/supervisor.ts")], target: "node" })
  if (!built.success) throw new AggregateError(built.logs, "Supervisor test bundle failed")
  fixture.supervisor = join(fixture.directory, "supervisor.mjs")
  await Bun.write(fixture.supervisor, built.outputs[0])
})
afterAll(async () => {
  await rm(fixture.directory, { recursive: true, force: true })
})

async function configuredRuntime(directory: string, source: string) {
  const resources = join(directory, "resources")
  const root = join(directory, "profile")
  await mkdir(join(resources, "bin"), { recursive: true })
  await mkdir(join(resources, "runtime/src"), { recursive: true })
  await stageKnowledgeFixture(resources)
  await symlink(fixture.node, join(resources, "bin", process.platform === "win32" ? "node.exe" : "node"))
  await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({}))
  await Bun.write(join(resources, "runtime/src/managed-entry.mjs"), source)
  await mkdir(root, { recursive: true, mode: 0o700 })
  if (process.platform === "darwin") await buildKeychain(join(resources, "bin"))
  const store = connectionStore(join(root, "connection"), cliCredentials(process.platform, { root, resources }))
  await store.stage({
    generation: 1,
    revision: 1,
    url: "http://example.test/app",
    username: "user",
    password: "",
    apiKey: "fixture",
  })
  await store.activate(1)
  return { root, resources }
}

test.each([false, true])(
  "retired runtime cleanup failure survives only the new strict shutdown policy: %s",
  async (policy) => {
    const directory = await mkdtemp(join(fixture.directory, "retired-"))
    const configured = await configuredRuntime(
      directory,
      `
    import {existsSync,writeFileSync} from 'node:fs';
    let chat;
    process.on('message', m=>{
      if(m.operation==='start') {chat=m.input.chat;process.send({id:m.id,result:{protocol:1,generation:m.input.generation,chat,ready:true}});}
      if(m.operation==='close') {
        const marker=${JSON.stringify(join(directory, "retired"))};
        const failed=chat==='chat'&&!existsSync(marker);
        if(failed)writeFileSync(marker,'retired failure');
        process.send({id:m.id,result:{closed:!failed}},()=>process.disconnect());
      }
    });
  `,
    )
    const host = await createLoginomHost({
      ...configured,
      codec: cliCredentials(process.platform, configured),
      environment: {},
      closeSavedPackageOnShutdown: policy,
    })
    try {
      await host.settled()
      await host.runtime(1, "chat")
      host.markRuntimeStale("chat")
      await host.retireRuntime("chat")
      await host.runtime(1, "chat")
      if (policy) await expect(host.close()).rejects.toThrow("LOGINOM_RUNTIME_CLEANUP_FAILED")
      if (!policy) await host.close()
    } finally {
      await host.close().catch(() => undefined)
    }
  },
)

test("a runtime exit without requested closure cannot certify normal CLI shutdown", async () => {
  const directory = await mkdtemp(join(fixture.directory, "lost-"))
  const configured = await configuredRuntime(
    directory,
    `process.on('message',m=>{
    if(m.operation==='start')process.send({id:m.id,result:{protocol:1,generation:m.input.generation,chat:m.input.chat,ready:true}});
    if(m.operation==='close')process.send({id:m.id,result:{closed:true}},()=>process.disconnect());
    if(m.operation==='exit')process.send({id:m.id,result:{exit:true}},()=>process.disconnect());
  });`,
  )
  const host = await createLoginomHost({
    ...configured,
    codec: cliCredentials(process.platform, configured),
    environment: {},
    closeSavedPackageOnShutdown: true,
  })
  try {
    await host.settled()
    const runtime = await host.runtime(1, "chat")
    await runtime.request("exit")
    expect(await runtime.exited).toEqual({ code: 0, signal: null })
    await expect(host.close()).rejects.toThrow("LOGINOM_RUNTIME_CLEANUP_FAILED")
  } finally {
    await host.close().catch(() => undefined)
  }
})

test.each(["writable", "missing", "partial", "partial-first", "default", "relative"] as const)(
  "runner close ACK stays in its invocation directory (%s)", async (mode) => {
  const directory = await mkdtemp(join(fixture.directory, "runner-ack-"))
  const acknowledgements = join(directory, "ack")
  const runtimeSessionIds = ["10203d04-0506-4708-890a-0b0c0d0e0f10"]
  if (mode === "partial-first") runtimeSessionIds.push("10203d04-0506-4708-890a-0b0c0d0e0f11")
  const scoped = mode !== "default" && mode !== "relative"
  if (scoped && mode !== "missing") await mkdir(acknowledgements)
  const injected = join(directory, "enospc")
  const starts = join(directory, "starts")
  let entry = fixture.entry
  if (mode === "partial" || mode === "partial-first") {
    entry = join(directory, "fail-ack-write.mjs")
    await Bun.write(entry, `
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      import { basename, dirname } from "node:path";
      const write = fs.writeFile;
      let failed = false;
      fs.writeFile = async (path, data, options) => {
        if (failed || dirname(String(path)) !== ${JSON.stringify(acknowledgements)} ||
            !basename(String(path)).startsWith("runtime-close-")) return write(path, data, options);
        failed = true;
        const partial = Buffer.from(data).subarray(0, 8);
        await write(path, partial, options);
        await write(${JSON.stringify(injected)}, String(partial.byteLength));
        throw Object.assign(new Error("synthetic disk full"), { code: "ENOSPC" });
      };
      syncBuiltinESMExports();
      await import(${JSON.stringify(pathToFileURL(fixture.entry).href)});
    `)
  }
  const configured = await configuredRuntime(directory, `
    import { existsSync, readFileSync, writeFileSync } from 'node:fs';
    const sessions = ${JSON.stringify(runtimeSessionIds)};
    const starts = ${JSON.stringify(starts)};
    let runtimeSessionId;
    process.on('message', m => {
      if (m.operation === 'start') {
        const index = existsSync(starts) ? Number(readFileSync(starts, 'utf8')) : 0;
        runtimeSessionId = sessions[index];
        writeFileSync(starts, String(index + 1));
        process.send({ id: m.id, result: {
          protocol: 1, generation: m.input.generation, chat: m.input.chat, ready: true, runtimeSessionId,
        } });
      }
      if (m.operation === 'call') process.send({ id: m.id, result: {
        result: { runtimeSessionId }, recoveryPending: false, activeWork: false,
        readCleanupPending: sessions.length > 1 && runtimeSessionId === sessions[0],
      } });
      if (m.operation === 'interrupt') process.send({ id: m.id, result: { interrupted: true } });
      if (m.operation === 'close') process.send({ id: m.id, result: { closed: true } }, () => process.disconnect());
    });
  `)
  const host = await launchNodeHost({
    node: fixture.node, entry, ...configured, headless: true, closeSavedPackageOnShutdown: true,
    environment: {
      ...process.env,
      LOGINOM_AI_AGENT_RUN_CHECK_ACK_DIR: scoped ? acknowledgements : mode === "relative" ? "relative-ack" : undefined,
    },
  })
  try {
    await host.request("connection.ready", {})
    for (const runtimeSessionId of runtimeSessionIds) {
      await host.request("acquire", { run: runtimeSessionId, session: "chat" })
      await host.request("scope", {
        run: runtimeSessionId, mode: "bind", scope: { taskMessageID: "msg_original", profile: "loginom-automation" },
      })
      const call = host.request("call", {
        run: runtimeSessionId, userMessage: "msg_original", name: "dock_prepare", args: {},
      })
      if (mode === "missing") await expect(call).rejects.toThrow()
      else expect(await call).toEqual({ runtimeSessionId })
      await host.request("release", { run: runtimeSessionId })
    }
  } finally {
    await host.close()
  }
  expect(await host.exited).toEqual({ code: 0, signal: null })
  if (mode === "missing") {
    await expect(readFile(starts)).rejects.toMatchObject({ code: "ENOENT" })
    await expect(readdir(acknowledgements)).rejects.toMatchObject({ code: "ENOENT" })
    return
  }
  const runtimeDir = join(configured.root, "runtime")
  const ordinaryAcks = (await readdir(runtimeDir)).filter((name) => name.startsWith("runtime-close-"))
  if (!scoped) {
    expect(ordinaryAcks).toHaveLength(1)
    const ack = await Bun.file(join(runtimeDir, ordinaryAcks[0])).json()
    expect(ack).toMatchObject({ closed_ack: true, exit_code: 0 })
    expect(ack).not.toHaveProperty("session_id")
    expect(ack).not.toHaveProperty("attempt_id")
    return
  }
  expect(ordinaryAcks).toEqual([])
  const files = await readdir(acknowledgements)
  const absentFirst = mode === "partial" || mode === "partial-first"
  if (absentFirst) expect(await readFile(injected, "utf8")).toBe("8")
  const markers = files.filter((name) => name.startsWith("runtime-attempt-") && name.endsWith(".expected"))
  expect(markers).toHaveLength(runtimeSessionIds.length)
  const acks = files.filter((name) => name.startsWith("runtime-close-") && name.endsWith(".json"))
  const closedSessions = absentFirst ? runtimeSessionIds.slice(1) : runtimeSessionIds
  expect(acks).toHaveLength(closedSessions.length)
  expect(files).toHaveLength(markers.length + acks.length)
  for (const [index, path] of acks.entries()) {
    const ack = await Bun.file(join(acknowledgements, path)).json()
    expect(ack).toMatchObject({
      pid: expect.any(Number), session_id: closedSessions[index], closed_ack: true, exit_code: 0, exit_signal: null,
    })
    expect(markers).toContain(`runtime-attempt-${ack.attempt_id}.expected`)
  }
}, 10_000)

test.each([undefined, false, true].flatMap((policy) => [false, true].map((headless) => ({ policy, headless }))))(
  "private CLI policies reach task, validation and Dashboard runtimes: %j",
  async (input) => {
    const directory = await mkdtemp(join(fixture.directory, "profile-"))
    const resources = join(directory, "resources")
    const root = join(directory, "profile")
    await mkdir(join(resources, "bin"), { recursive: true })
    await mkdir(join(resources, "runtime/src"), { recursive: true })
    await stageKnowledgeFixture(resources)
    await symlink(fixture.node, join(resources, "bin", process.platform === "win32" ? "node.exe" : "node"))
    await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({}))
    // Real compiled Host and real Node IPC; the external browser runtime is a
    // controlled boundary. This proves routing, not package closure in Loginom.
    await Bun.write(
      join(resources, "runtime/src/managed-entry.mjs"),
      `
    import {appendFileSync} from 'node:fs';
    process.on('message', m => {
      if(m.operation==='start') {
        appendFileSync(${JSON.stringify(join(directory, "starts.jsonl"))}, JSON.stringify({
          validation:m.input.validation===true,chat:m.input.chat,headless:m.input.headless,
          closeSavedPackageOnShutdown:m.input.closeSavedPackageOnShutdown,
          acceptancePath:m.input.acceptanceCleanupPackage??null,
          environmentPolicy:process.env.LOGINOM_AI_AGENT_CLOSE_SAVED_PACKAGE??null
        })+'\\n');
        process.send({id:m.id,result:m.input.validation
          ?{protocol:1,generation:m.input.generation,checked:true}
          :{protocol:1,generation:m.input.generation,chat:m.input.chat,ready:true}});
      }
      if(m.operation==='dashboardRead') process.send({id:m.id,result:null});
      if(m.operation==='call') process.send({id:m.id,result:{result:{ok:true},recoveryPending:false,activeWork:false}});
      if(m.operation==='interrupt') process.send({id:m.id,result:{interrupted:true}});
      if(m.operation==='close') process.send({id:m.id,result:{closed:true}},()=>process.disconnect());
    });
  `,
    )
    await mkdir(root, { recursive: true, mode: 0o700 })
    if (process.platform === "darwin") await buildKeychain(join(resources, "bin"))
    const store = connectionStore(join(root, "connection"), cliCredentials(process.platform, { root, resources }))
    await store.stage({
      generation: 1,
      revision: 1,
      url: "http://example.test/app",
      username: "user",
      password: "",
      apiKey: "fixture",
    })
    await store.activate(1)
    const host = await launchNodeHost({
      node: fixture.node,
      entry: fixture.entry,
      root,
      resources,
      headless: input.headless,
      closeSavedPackageOnShutdown: input.policy,
      environment: { ...process.env, LOGINOM_AI_AGENT_CLOSE_SAVED_PACKAGE: "hostile-path" },
    })
    try {
      await host.request("connection.ready", {})
      expect(await host.request("dashboard.read", {
        origin: "http://example.test",
        generation: 1,
        binding: {
          packagePath: "/user/example.lgp",
          workflowGuid: "11111111-1111-4111-8111-111111111111",
          nodeGuid: "22222222-2222-4222-8222-222222222222",
        },
      })).toBeNull()
      expect(
        await host.request("connection.check", {
          revision: 1,
          networkMode: "online",
          url: "http://example.test/app",
          username: "user",
          password: { operation: "preserve" },
          apiKey: { operation: "preserve" },
        }),
      ).toMatchObject({ validationId: expect.any(String), expiresAt: expect.any(Number) })
      expect(await host.request("acquire", { run: "one", session: "chat" })).toEqual({ generation: 1 })
      await host.request("scope", {
        run: "one", mode: "bind",
        scope: { taskMessageID: "msg_original", profile: "loginom-automation" },
      })
      expect(
        await host.request("call", {
          run: "one",
          userMessage: "msg_original",
          name: "dock_prepare",
          args: { closeSavedPackageOnShutdown: !input.policy, acceptanceCleanupPackage: "/foreign/package.lgp" },
        }),
      ).toEqual({ ok: true })
      await host.request("release", { run: "one" })
    } finally {
      await host.close()
    }
    expect(await host.exited).toEqual({ code: 0, signal: null })
    const starts = (await readFile(join(directory, "starts.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
    expect(starts).toMatchObject([
      { headless: input.headless, validation: false, closeSavedPackageOnShutdown: input.policy === true },
      { headless: input.headless, validation: true, closeSavedPackageOnShutdown: false },
      { headless: input.headless, validation: false, closeSavedPackageOnShutdown: input.policy === true },
    ])
    expect(starts.filter((value) => value.chat === "readiness")).toEqual([])
    expect(starts.every((value) => value.acceptancePath === null && value.environmentPolicy === null)).toBe(true)
  },
  15_000,
)

test("direct Desktop host keeps Help readiness browser-free and validation quiet with a headed task", async () => {
  const directory = await mkdtemp(join(fixture.directory, "desktop-preflight-"))
  const configured = await configuredRuntime(
    directory,
    `
    import {appendFileSync} from 'node:fs';
    process.on('message',m=>{
      if(m.operation==='start') {
        appendFileSync(${JSON.stringify(join(directory, "starts.jsonl"))},JSON.stringify({chat:m.input.chat,headless:m.input.headless,validation:m.input.validation===true})+'\\n');
        process.send({id:m.id,result:m.input.validation
          ?{protocol:1,generation:m.input.generation,checked:true}
          :{protocol:1,generation:m.input.generation,chat:m.input.chat,ready:true}});
      }
      if(m.operation==='close')process.send({id:m.id,result:{closed:true}},()=>process.disconnect());
    });
  `,
  )
  const host = await createLoginomHost({
    ...configured,
    codec: cliCredentials(process.platform, configured),
    environment: {},
    headless: false,
  })
  try {
    await host.settled()
    await host.catalog(1)
    await expect(readFile(join(directory, "starts.jsonl"), "utf8")).rejects.toMatchObject({ code: "ENOENT" })
    expect(await host.api.check({
      revision: 1, url: "http://example.test/app", username: "user",
      password: { operation: "preserve" }, apiKey: { operation: "preserve" },
    })).toMatchObject({ validationId: expect.any(String) })
    await host.runtime(1, "chat")
  } finally {
    await host.close()
  }
  expect(
    (await readFile(join(directory, "starts.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  ).toEqual([
    { chat: expect.any(String), headless: true, validation: true },
    { chat: "chat", headless: false, validation: false },
  ])
})

test.each([
  { closeSavedPackageOnShutdown: true },
  { acceptanceCleanupPackage: "/user/acceptance.lgp" },
])("guarded cleanup can acknowledge after the old five-second resource budget: %j", async (policy) => {
  const directory = await mkdtemp(join(fixture.directory, "close-"))
  const entry = join(directory, "runtime.mjs")
  await Bun.write(
    entry,
    `process.on('message', m=>{
    if(m.operation==='start') process.send({id:m.id,result:{protocol:1,generation:m.input.generation,chat:m.input.chat,ready:true}});
    if(m.operation==='close') setTimeout(()=>process.send({id:m.id,result:{closed:true}},()=>process.disconnect()),5250);
  });`,
  )
  const runtime = await supervise({
    node: fixture.node,
    entry,
    resources: directory,
    stateDir: directory,
    generation: 1,
    chat: "chat",
    connection: { url: "http://example.test/app", username: "user", password: "", apiKey: "fixture" },
    ...policy,
  })
  const first = runtime.close()
  expect(runtime.close()).toBe(first)
  await first
  expect(await runtime.exited).toEqual({ code: 0, signal: null })
}, 10_000)

test("guarded Host observes delayed exit and accepts terminal replies through the shared close budget", async () => {
  const cases = [
    { mode: "delayed-audit", success: false, late: false, exitDelay: 1400 },
    { mode: "late-success", success: true, late: true, exitDelay: 0 },
    { mode: "late-audit", success: false, late: true, exitDelay: 0 },
  ]
  const results = await Promise.all(cases.map(async (scenario) => {
    const directory = await mkdtemp(join(fixture.directory, "guarded-close-"))
    const entry = join(directory, "runtime.mjs")
    await Bun.write(entry, `process.on('message', m => {
      if (m.operation === 'start') process.send({ id: m.id, result: {
        protocol: 1, generation: m.input.generation, chat: m.input.chat, ready: true,
      } });
      if (m.operation !== 'close') return;
      const scenario = ${JSON.stringify(scenario)};
      const reply = scenario.success ? { result: { closed: true } } : {
        error: 'LOGINOM_RUNTIME_CLEANUP_FAILED', audit_error: { code: 'CLEANUP_AUDIT_DEADLINE' },
      };
      setTimeout(() => {
        process.exitCode = scenario.success ? 0 : 1;
        process.send({ id: m.id, ...reply }, () => {
          if (scenario.exitDelay) setTimeout(() => process.disconnect(), scenario.exitDelay);
          else process.disconnect();
        });
      }, scenario.late ? 44250 : m.input.deadline - Date.now() + 100);
    });`)
    const child = Bun.spawn([fixture.node, "--input-type=module", "--eval", `
      import assert from 'node:assert/strict';
      import { supervise } from ${JSON.stringify(pathToFileURL(fixture.supervisor).href)};
      const runtime = await supervise(${JSON.stringify({
        node: fixture.node, entry, resources: directory, stateDir: directory, generation: 1, chat: "chat",
        connection: { url: "http://example.test/app", username: "user", password: "", apiKey: "fixture" },
        closeSavedPackageOnShutdown: true,
      })});
      const started = performance.now();
      const closing = runtime.close();
      assert.equal(runtime.close(), closing);
      if (${scenario.success}) await closing;
      else await assert.rejects(closing, { code: 'LOGINOM_RUNTIME_CLEANUP_FAILED', audit_error: { code: 'CLEANUP_AUDIT_DEADLINE' } });
      const elapsed = Math.round(performance.now() - started);
      assert.ok(elapsed < 45000, 'runtime close and exit took ' + elapsed + 'ms');
      assert.deepEqual(await runtime.exited, { code: ${scenario.success ? 0 : 1}, signal: null });
    `], { stdout: "pipe", stderr: "pipe" })
    const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()])
    const files = (await readdir(directory)).filter((name) => name.startsWith("runtime-close-"))
    return { scenario, code, stderr, files, evidence: files[0] && await Bun.file(join(directory, files[0])).json() }
  }))
  expect(results.map(({ scenario, code, stderr }) => ({ mode: scenario.mode, code, stderr }))).toEqual(
    cases.map(({ mode }) => ({ mode, code: 0, stderr: "" })),
  )
  for (const { scenario, files, evidence } of results) {
    expect(files).toHaveLength(1)
    expect(evidence).toMatchObject({
      request_error: scenario.success ? null : "LOGINOM_RUNTIME_CLEANUP_FAILED",
      closed_ack: scenario.success, exit_code: scenario.success ? 0 : 1, exit_signal: null,
    })
    expect(evidence.audit_error).toEqual(scenario.success ? undefined : { code: "CLEANUP_AUDIT_DEADLINE" })
  }
}, 50_000)

test.each(["success", "slow-6s", "slow-8s", "missing-ack-6s", "refused", "audit-error", "private-error", "bad-ack", "bad-exit", "timeout"])(
  "private shutdown evidence distinguishes IPC and exit without weakening cleanup: %s",
  async (mode) => {
    const directory = await mkdtemp(join(fixture.directory, "diagnostic-"))
    const entry = join(directory, "runtime.mjs")
    await Bun.write(entry, `process.on('message',m=>{
      if(m.operation==='start')process.send({id:m.id,result:{protocol:1,generation:m.input.generation,chat:m.input.chat,ready:true}});
      if(m.operation!=='close')return;
      const mode=${JSON.stringify(mode)};
      if(mode==='audit-error'&&(!Number.isSafeInteger(m.input?.deadline)||m.input.deadline<=Date.now()))process.exit(2);
      if(mode.startsWith('slow-')){setTimeout(()=>process.send({id:m.id,result:{closed:true}},()=>process.disconnect()),mode==='slow-6s'?6000:8000);return;}
      if(mode==='missing-ack-6s'){setTimeout(()=>process.disconnect(),6000);return;}
      if(mode==='timeout'){setTimeout(()=>process.disconnect(),15250);return;}
      if(mode==='bad-exit')process.exitCode=1;
      const value=mode==='refused'?{error:'LOGINOM_RUNTIME_CLEANUP_FAILED'}:
        mode==='audit-error'?{error:'LOGINOM_RUNTIME_CLEANUP_FAILED',audit_error:{code:'ARTIFACT_DELIVERY_AUDIT_WRITE_FAILED',phase:'verification_completed',message:'private-secret-must-not-escape'}}:
        mode==='private-error'?{error:'private-secret-must-not-escape'}:{result:{closed:mode!=='bad-ack',extra:'private-secret-must-not-escape'}};
      process.send({id:m.id,...value},()=>process.disconnect());
    });`)
    // The shipped Host supervises Node from Node/Electron. Bun's Windows fork
    // can deliver disconnect before the last message; exercise the real owner.
    const child = Bun.spawn([fixture.node, "--input-type=module", "--eval", `
      import assert from 'node:assert/strict';
      import { supervise } from ${JSON.stringify(pathToFileURL(fixture.supervisor).href)};
      const runtime = await supervise(${JSON.stringify({ node: fixture.node, entry, resources: directory, stateDir: directory,
        generation: 1, chat: "chat",
        connection: { url: "http://example.test/app", username: "user", password: "", apiKey: "fixture" } })});
      const closing = runtime.close();
      assert.equal(runtime.close(), closing);
      if (${JSON.stringify(["success", "slow-6s", "slow-8s"].includes(mode))}) await closing;
      else if (${JSON.stringify(mode === "audit-error")}) await assert.rejects(closing, {code:'LOGINOM_RUNTIME_CLEANUP_FAILED',audit_error:{code:'ARTIFACT_DELIVERY_AUDIT_WRITE_FAILED',phase:'verification_completed'}});
      else await assert.rejects(closing, /LOGINOM_RUNTIME_CLEANUP_FAILED/);
    `], { stdout: "pipe", stderr: "pipe" })
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    expect({ code, stdout, stderr }).toEqual({ code: 0, stdout: "", stderr: "" })
    const files = (await readdir(directory)).filter((name) => name.startsWith("runtime-close-"))
    expect(files).toHaveLength(1)
    const text = await readFile(join(directory, files[0]), "utf8")
    expect(text).not.toContain("private-secret")
    if (process.platform !== "win32") expect((await stat(join(directory, files[0]))).mode & 0o777).toBe(0o600)
    const result = JSON.parse(text)
    expect(result.request_error).toBe(mode === "timeout" ? "LOGINOM_RUNTIME_TIMEOUT"
      : mode === "missing-ack-6s" ? "LOGINOM_RUNTIME_DISCONNECTED"
      : ["refused", "audit-error"].includes(mode) ? "LOGINOM_RUNTIME_CLEANUP_FAILED" : mode === "private-error" ? "LOGINOM_RUNTIME_FAILED" : null)
    expect(result.audit_error).toEqual(mode === "audit-error" ? { code: "ARTIFACT_DELIVERY_AUDIT_WRITE_FAILED", phase: "verification_completed" } : undefined)
    expect(result.closed_ack).toBe(["success", "slow-6s", "slow-8s", "bad-exit"].includes(mode))
    expect(result.exit_code).toBe(mode === "bad-exit" ? 1 : 0)
    expect(result.exit_signal).toBeNull()
  }, 20_000,
)
