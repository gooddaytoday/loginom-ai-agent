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

test.each(["success", "slow-6s", "slow-8s", "missing-ack-6s", "refused", "private-error", "bad-ack", "bad-exit", "timeout"])(
  "private shutdown evidence distinguishes IPC and exit without weakening cleanup: %s",
  async (mode) => {
    const directory = await mkdtemp(join(fixture.directory, "diagnostic-"))
    const entry = join(directory, "runtime.mjs")
    await Bun.write(entry, `process.on('message',m=>{
      if(m.operation==='start')process.send({id:m.id,result:{protocol:1,generation:m.input.generation,chat:m.input.chat,ready:true}});
      if(m.operation!=='close')return;
      const mode=${JSON.stringify(mode)};
      if(mode.startsWith('slow-')){setTimeout(()=>process.send({id:m.id,result:{closed:true}},()=>process.disconnect()),mode==='slow-6s'?6000:8000);return;}
      if(mode==='missing-ack-6s'){setTimeout(()=>process.disconnect(),6000);return;}
      if(mode==='timeout'){setTimeout(()=>process.disconnect(),15250);return;}
      if(mode==='bad-exit')process.exitCode=1;
      const value=mode==='refused'?{error:'LOGINOM_RUNTIME_CLEANUP_FAILED'}:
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
      : mode === "refused" ? "LOGINOM_RUNTIME_CLEANUP_FAILED" : mode === "private-error" ? "LOGINOM_RUNTIME_FAILED" : null)
    expect(result.closed_ack).toBe(["success", "slow-6s", "slow-8s", "bad-exit"].includes(mode))
    expect(result.exit_code).toBe(mode === "bad-exit" ? 1 : 0)
    expect(result.exit_signal).toBeNull()
  }, 20_000,
)

test("multi-chat prepareExit checks every chat before closing any sibling chat", async () => {
  const directory = await mkdtemp(join(fixture.directory, "multi-chat-exit-"))
  const savedMarker = join(directory, "saved-b")
  const logFile = join(directory, "events.log")
  const configured = await configuredRuntime(
    directory,
    `
    import { appendFileSync, existsSync } from 'node:fs';
    let chat, closing = false;
    process.on('message', m => {
      if (m.operation === 'start') {
        chat = m.input.chat;
        process.send({ id: m.id, result: { protocol: 1, generation: m.input.generation, chat, ready: true } });
        return;
      }
      if (m.operation === 'close') {
        appendFileSync(${JSON.stringify(logFile)}, chat + ':close\\n');
        process.send({ id: m.id, result: { closed: true } }, () => process.disconnect());
        return;
      }
      appendFileSync(${JSON.stringify(logFile)}, chat + ':' + m.operation + '\\n');
      if (m.operation === 'work') {
        process.send({ id: m.id, result: { activeWork: false, unsettledWork: false } });
        return;
      }
      if (m.operation === 'checkExit') {
        const dirty = chat === 'chat-b' && !existsSync(${JSON.stringify(savedMarker)});
        process.send({ id: m.id, result: dirty ? { ready: false, reason: 'UNSAVED_CHANGES' } : { ready: true } });
        return;
      }
      if (m.operation === 'prepareExit') {
        const dirty = chat === 'chat-b' && !existsSync(${JSON.stringify(savedMarker)});
        if (dirty) {
          process.send({ id: m.id, result: { ready: false, reason: 'UNSAVED_CHANGES' } });
          return;
        }
        closing = true;
        process.send({ id: m.id, result: { ready: true } });
        return;
      }
      if (closing) {
        process.send({ id: m.id, error: 'LOGINOM_RUNTIME_CLOSING' });
        return;
      }
      if (m.operation === 'list') {
        process.send({ id: m.id, result: { tools: [chat] } });
      }
    });
  `,
  )
  const host = await createLoginomHost({
    ...configured,
    codec: cliCredentials(process.platform, configured),
    environment: {},
  })
  try {
    await host.settled()
    const a = await host.runtime(1, "chat-a")
    await host.runtime(1, "chat-b")
    expect(await host.prepareExit()).toEqual({ ready: false, reason: "UNSAVED_CHANGES" })
    const beforeSave = (await readFile(logFile, "utf8")).trim().split("\n")
    expect(beforeSave).toContain("chat-a:checkExit")
    expect(beforeSave).toContain("chat-b:checkExit")
    expect(beforeSave).not.toContain("chat-a:prepareExit")
    expect(beforeSave).not.toContain("chat-b:prepareExit")
    expect(await a.request("list")).toEqual({ tools: ["chat-a"] })
    await Bun.write(savedMarker, "saved")
    expect(await host.prepareExit()).toEqual({ ready: true })
    const afterSave = (await readFile(logFile, "utf8")).trim().split("\n")
    expect(afterSave).toContain("chat-a:prepareExit")
    expect(afterSave).toContain("chat-b:prepareExit")
  } finally {
    await host.close().catch(() => undefined)
  }
}, 20_000)

test("multi-chat prepareExit retires an already-closed sibling if another chat fails in phase 2", async () => {
  const directory = await mkdtemp(join(fixture.directory, "multi-chat-phase2-"))
  const failMarker = join(directory, "fail-b-once")
  await Bun.write(failMarker, "1")
  const configured = await configuredRuntime(
    directory,
    `
    import { existsSync, unlinkSync } from 'node:fs';
    let chat, closing = false;
    process.on('message', m => {
      if (m.operation === 'start') {
        chat = m.input.chat;
        process.send({ id: m.id, result: { protocol: 1, generation: m.input.generation, chat, ready: true } });
        return;
      }
      if (m.operation === 'close') {
        process.send({ id: m.id, result: { closed: true } }, () => process.disconnect());
        return;
      }
      if (m.operation === 'work') {
        process.send({ id: m.id, result: { activeWork: false, unsettledWork: false } });
        return;
      }
      if (m.operation === 'checkExit') {
        process.send({ id: m.id, result: { ready: true } });
        return;
      }
      if (m.operation === 'prepareExit') {
        if (chat === 'chat-b' && existsSync(${JSON.stringify(failMarker)})) {
          unlinkSync(${JSON.stringify(failMarker)});
          process.send({ id: m.id, result: { ready: false, reason: 'CLEANUP_UNCONFIRMED' } });
          return;
        }
        closing = true;
        process.send({ id: m.id, result: { ready: true } });
        return;
      }
      if (closing) {
        process.send({ id: m.id, error: 'LOGINOM_RUNTIME_CLOSING' });
        return;
      }
      if (m.operation === 'list') {
        process.send({ id: m.id, result: { pid: process.pid, chat } });
      }
    });
  `,
  )
  const host = await createLoginomHost({
    ...configured,
    codec: cliCredentials(process.platform, configured),
    environment: {},
  })
  try {
    await host.settled()
    const firstA = await host.runtime(1, "chat-a")
    const beforeA = await firstA.request("list") as { pid: number }
    const firstB = await host.runtime(1, "chat-b")
    const beforeB = await firstB.request("list") as { pid: number }
    expect(await host.prepareExit()).toEqual({ ready: false, reason: "CLEANUP_UNCONFIRMED" })
    const nextA = await host.runtime(1, "chat-a")
    const afterA = await nextA.request("list") as { pid: number }
    expect(afterA.pid).not.toBe(beforeA.pid)
    const sameB = await host.runtime(1, "chat-b")
    const afterB = await sameB.request("list") as { pid: number }
    expect(afterB.pid).toBe(beforeB.pid)
    expect(await host.prepareExit()).toEqual({ ready: true })
  } finally {
    await host.close().catch(() => undefined)
  }
}, 20_000)

test("multi-chat prepareExit keeps an unprepared sibling alive without closing when another chat fails phase 2", async () => {
  const directory = await mkdtemp(join(fixture.directory, "multi-chat-unprepared-"))
  const failMarker = join(directory, "fail-phase-2")
  await Bun.write(failMarker, "1")
  const configured = await configuredRuntime(
    directory,
    `
    import { existsSync, unlinkSync } from 'node:fs';
    let chat, closeCalls = 0;
    process.on('message', m => {
      if (m.operation === 'start') {
        chat = m.input.chat;
        process.send({ id: m.id, result: { protocol: 1, generation: m.input.generation, chat, ready: true } });
        return;
      }
      if (m.operation === 'close') {
        closeCalls++;
        process.send({ id: m.id, result: { closed: true } }, () => process.disconnect());
        return;
      }
      if (m.operation === 'work') {
        process.send({ id: m.id, result: { activeWork: false, unsettledWork: false } });
        return;
      }
      if (m.operation === 'checkExit') {
        process.send({ id: m.id, result: { ready: true, ...(chat === 'chat-unprepared' ? { closed: false } : {}) } });
        return;
      }
      if (m.operation === 'prepareExit') {
        if (chat === 'chat-unprepared') {
          process.send({ id: m.id, result: { ready: true, closed: false } });
          return;
        }
        if (existsSync(${JSON.stringify(failMarker)})) {
          unlinkSync(${JSON.stringify(failMarker)});
          process.send({ id: m.id, result: { ready: false, reason: 'CLEANUP_UNCONFIRMED' } });
          return;
        }
        process.send({ id: m.id, result: { ready: true } });
        return;
      }
      if (m.operation === 'list') {
        process.send({ id: m.id, result: { pid: process.pid, chat, closeCalls } });
      }
    });
  `,
  )
  const host = await createLoginomHost({
    ...configured,
    codec: cliCredentials(process.platform, configured),
    environment: {},
  })
  try {
    await host.settled()
    const unpreparedA = await host.runtime(1, "chat-unprepared")
    const beforeA = await unpreparedA.request("list") as { pid: number; closeCalls: number }
    const preparedB = await host.runtime(1, "chat-prepared")
    const beforeB = await preparedB.request("list") as { pid: number }
    expect(await host.prepareExit()).toEqual({ ready: false, reason: "CLEANUP_UNCONFIRMED" })
    // Unprepared sibling must remain the exact same live process and never have close() called.
    const sameA = await host.runtime(1, "chat-unprepared")
    const afterA = await sameA.request("list") as { pid: number; closeCalls: number }
    expect(afterA.pid).toBe(beforeA.pid)
    expect(afterA.closeCalls).toBe(0)
    const sameB = await host.runtime(1, "chat-prepared")
    const afterB = await sameB.request("list") as { pid: number }
    expect(afterB.pid).toBe(beforeB.pid)
    expect(await host.prepareExit()).toEqual({ ready: true })
  } finally {
    await host.close().catch(() => undefined)
  }
}, 20_000)
