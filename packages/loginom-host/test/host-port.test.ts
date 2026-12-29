import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { EventEmitter } from "node:events"
import { mkdir, mkdtemp, readFile, readdir, rm, symlink } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { createLoginomHost } from "../src/host"
import { loginomHostPort } from "../src/host-port"
import { transport } from "../src/transport"
import { LoginomHost } from "../src/adapter"
import { connectionStore } from "../src/connection/connection-store"
import { credentials } from "../src/connection/credentials"
import { recoveryStore } from "../src/connection/recovery-store"
import { writeOutcomes } from "../src/connection/write-outcomes"
import { stageKnowledgeFixture, waitForKnowledge } from "./fixtures/knowledge"

async function prepareRun(client: ReturnType<typeof transport>, run: string) {
  await client.request("scope", {
    run,
    mode: "bind",
    scope: { taskMessageID: "msg_original", profile: "loginom-automation" },
  })
  await client.request("call", { run, name: "dock_prepare", args: {}, userMessage: "msg_original" })
  await client.request("tools", { run })
}

test.each(["finish", "reject", "release", "close", "uncertain", "disconnect", "kill", "lost-save", "lost-node"])(
  "async operation journal retains ownership through waits: %s",
  async (ending) => {
    const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
    if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
    const directory = await mkdtemp(join(tmpdir(), "loginom-async-journal-"))
    const resources = join(directory, "resources")
    await mkdir(join(resources, "runtime/src"), { recursive: true })
    await stageKnowledgeFixture(resources)
    await mkdir(join(resources, "bin"))
    await symlink(node, join(resources, "bin/node"))
    await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
    // A real supervised IPC process supplies controlled runtime states. No browser or business operation is run.
    await Bun.write(
      join(resources, "runtime/src/managed-entry.mjs"),
      `
      import { appendFileSync, writeFileSync } from 'node:fs';
      import { MessageChannel } from 'node:worker_threads';
      const owner = new MessageChannel();
      process.on('message', m => {
        if (m.operation === 'start') process.send({id:m.id,result:{protocol:1,generation:m.input.generation,chat:m.input.chat,ready:true}});
        if (m.operation === 'close') { owner.port1.close(); owner.port2.close(); process.send({id:m.id,result:{closed:true}},()=>process.disconnect()); }
        if (m.operation === 'list') process.send({id:m.id,result:{prepared:true,tools:['dock_node_wait','dock_action_describe','dock_action_run','dock_node_apply'].map(name=>({name,inputSchema:{type:'object'}}))}});
        if (m.operation === 'checkStepState' && ['lost-save','lost-node'].includes(m.input.operationId)) {
          process.send({id:m.id,result:{state:'observed',retryAvailable:false,
            window:{path:null,modified:true,nodeCount:1,linkCount:0},lastConfirmedStep:null,graphSinceLastConfirmedStep:'unknown',
            step:{outcome:'released',retryAvailable:false,reason:'partial_effect',persistence:'unknown',save:null}}});
          return;
        }
        if (m.operation === 'nodeOutput') process.send({id:m.id,result:{
          sample:m.input.operationId==='confirmed'&&m.input.executionId==='execution'&&m.input.portGuid==='port'
            ?{rows:[[{value:'live sample'}]]}:null}});
        if (m.operation === 'call' && m.input.name === 'dock_prepare') { process.send({id:m.id,result:{result:{},recoveryPending:false,activeWork:false}}); return; }
        if (m.operation === 'call' && ['dock_action_run','dock_node_apply'].includes(m.input.name)) {
          process.send({id:m.id,error:'LOGINOM_RUNTIME_FAILED'}); return;
        }
        if (m.operation !== 'call') return;
        const action = m.input.arguments.action;
        appendFileSync(${JSON.stringify(join(directory, "calls.jsonl"))}, JSON.stringify({ action }) + '\\n');
        if (action === 'disconnect') {
          owner.port1.on('message', () => {});
          writeFileSync(${JSON.stringify(join(directory, "disconnected.pid"))}, String(process.pid));
          process.disconnect(); return;
        }
        if (action === 'kill') { process.kill(process.pid, 'SIGKILL'); return; }
        if (action === 'reject') {
          const result = {structuredContent:{request_rejected:true,error:{code:'REQUEST_REJECTED'},
            next_step:{tool:'dock_node_wait',arguments:{operation_id:'original'}}},content:[]};
          process.send({id:m.id,result:{result,recoveryPending:true,activeWork:true}}); return;
        }
        if (action === 'terminal-error') {
          const result = {structuredContent:{operation_id:'original',state:'settled',status:'FAILED'},content:[],
            _meta:{loginom:{kind:'post_launch_message',message:'Сообщение Loginom'}}};
          process.send({id:m.id,result:{result,recoveryPending:true,activeWork:true}}); return;
        }
        process.send({id:m.id,result:{result:{action},recoveryPending:action!=='finish',activeWork:action!=='uncertain'&&action!=='finish'}});
      });
    `,
    )
    const root = join(directory, "profile")
    const store = connectionStore(join(root, "connection"), credentials("linux"))
    await store.stage({
      generation: 1,
      revision: 1,
      url: "http://example.test",
      username: "user",
      apiKey: "fixture",
      password: "",
    })
    await store.activate(1)
    const host = await createLoginomHost({
      root,
      resources,
      codec: credentials("linux"),
      environment: {},
      strictRecovery: true,
    })
    const requests = new EventEmitter()
    const replies = new EventEmitter()
    const port = loginomHostPort(
      {
        postMessage: (value) => replies.emit("message", { data: value }),
        on: requests.on.bind(requests),
        start() {},
      },
      host,
    )
    const client = transport({
      postMessage: (value) => requests.emit("message", { data: value }),
      on: replies.on.bind(replies),
      start() {},
    })
    const call = (action: string) =>
      client.request("call", { run: "one", name: "dock_node_wait", args: { action }, userMessage: "original" })
    try {
      await waitForKnowledge(host)
      expect(await client.request("acquire", { run: "one", session: "chat" })).toEqual({ generation: 1 })
      await prepareRun(client, "one")
      if (ending === "lost-save" || ending === "lost-node") {
        const save = ending === "lost-save"
        await expect(client.request("call", {
          run: "one",
          name: save ? "dock_action_run" : "dock_node_apply",
          userMessage: "original",
          args: { operation_id: ending, ...(save ? { action_key: "package.save_checkpoint" } : {}) },
        })).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
        const pending = host.journal.pending()
        expect(pending).toHaveLength(1)
        const checked = await client.request("checkStepState", { sessionID: "chat", operationId: ending })
        expect(checked).toMatchObject(save
          ? { state: "unavailable", retryAvailable: false }
          : { state: "observed", retryAvailable: false, step: { outcome: "released", reason: "partial_effect" } })
        expect(host.journal.pending()).toEqual(save ? pending : [])
        expect(await readdir(join(root, "recovery"))).toEqual(save ? pending.map((id) => id + ".json") : [])
        await client.request("release", { run: "one" })
        const next = client.request("acquire", { run: "next", session: "chat" })
        if (save) await expect(next).rejects.toThrow("LOGINOM_RECOVERY_REQUIRED")
        else await expect(next).resolves.toEqual({ generation: 1 })
        return
      }
      const exited =
        ending === "kill"
          ? (await host.runtime(1, createHash("sha256").update("chat").digest("hex"))).exited
          : undefined
      expect(await call("start")).toEqual({ action: "start" })
      expect(host.journal.pending()).toEqual([])
      expect((await readdir(join(root, "recovery"))).filter((name) => name.endsWith(".json"))).toHaveLength(1)
      await expect(client.request("acquire", { run: "duplicate", session: "chat" })).rejects.toThrow(
        "LOGINOM_CALL_BUSY",
      )
      expect(await call("wait")).toEqual({ action: "wait" })
      expect(host.journal.pending()).toEqual([])
      expect((await recoveryStore(join(root, "recovery"), { strict: true })).pending()).toHaveLength(2)
      if (ending === "reject") {
        const runtime = await host.runtime(1, createHash("sha256").update("chat").digest("hex"))
        expect(await call("reject")).toMatchObject({
          structuredContent: { request_rejected: true, error: { code: "REQUEST_REJECTED" } },
        })
        expect(await call("terminal-error")).toEqual({
          structuredContent: { operation_id: "original", state: "settled", status: "FAILED" },
          content: [],
          _meta: { loginom: { kind: "post_launch_message", message: "Сообщение Loginom" } },
        })
        expect(host.journal.pending()).toEqual([])
        expect(await call("wait")).toEqual({ action: "wait" })
        expect(await host.runtime(1, createHash("sha256").update("chat").digest("hex"))).toBe(runtime)
      }
      if (ending === "finish" || ending === "reject") {
        expect(await call("finish")).toEqual({ action: "finish" })
        expect(await readdir(join(root, "recovery"))).toEqual([])
        await client.request("release", { run: "one" })
        if (ending === "finish") {
          const receipt = { generation: 1, operationId: "confirmed", executionId: "execution", portGuid: "port" }
          const sample = (session: string, generation: number) => client.request("nodeOutput", {
            run: "ui-read", session, receipt: { ...receipt, generation },
          })
          expect(await sample("chat", 1)).toEqual({ rows: [[{ value: "live sample" }]] })
          expect(await sample("another-chat", 1)).toBeNull()
          expect(await sample("chat", 2)).toBeNull()
        }
        expect(await client.request("acquire", { run: "next", session: "chat" })).toEqual({ generation: 1 })
        if (ending === "reject") {
          await client.request("scope", {
            run: "next",
            mode: "bind",
            scope: { taskMessageID: "msg_original", profile: "loginom-automation" },
          })
          await client.request("tools", { run: "next" })
          expect(
            await client.request("call", {
              run: "next",
              name: "dock_node_wait",
              args: { action: "finish" },
              userMessage: "original",
            }),
          ).toEqual({ action: "finish" })
        }
        await client.request("release", { run: "next" })
        return
      }
      if (ending === "release") await client.request("release", { run: "one" })
      if (ending === "close") await port.close()
      if (ending === "uncertain") {
        expect(await call("uncertain")).toEqual({ action: "uncertain" })
        await expect(call("finish")).rejects.toThrow("LOGINOM_RECOVERY_REQUIRED")
      }
      if (ending === "disconnect" || ending === "kill")
        await expect(call(ending)).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
      // IPC disconnect can precede exit; wait for the killed runtime to retire before teardown.
      await exited
      expect(host.journal.pending().length).toBeGreaterThanOrEqual(2)
      expect((await recoveryStore(join(root, "recovery"), { strict: true })).pending().sort()).toEqual(
        host.journal.pending().sort(),
      )
      if (ending !== "close")
        await expect(client.request("acquire", { run: "next", session: "chat" })).rejects.toThrow(
          "LOGINOM_RECOVERY_REQUIRED",
        )
    } finally {
      client.close()
      await port.close()
      // The fixture's referenced MessagePort keeps the disconnected owner alive.
      // Exit drops it, so shutdown only has to close runtimes that are still alive.
      if (ending === "disconnect") {
        const pid = Number(await readFile(join(directory, "disconnected.pid"), "utf8"))
        expect(() => process.kill(pid, 0)).not.toThrow()
        await expect(host.close()).rejects.toThrow("LOGINOM_RUNTIME_CLEANUP_FAILED")
        expect(() => process.kill(pid, 0)).toThrow()
      }
      if (ending !== "disconnect") await host.close()
      if (!["finish", "reject", "lost-save", "lost-node"].includes(ending)) {
        const calls = await readFile(join(directory, "calls.jsonl"), "utf8")
        expect(
          calls
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line).action),
        ).toEqual(ending === "release" || ending === "close" ? ["start", "wait"] : ["start", "wait", ending])
        const pending = (await recoveryStore(join(root, "recovery"), { strict: true })).pending().sort()
        const reopened = await createLoginomHost({
          root,
          resources,
          codec: credentials("linux"),
          environment: {},
          strictRecovery: true,
        })
        try {
          await waitForKnowledge(reopened)
          const status = await reopened.api.status()
          expect(status.state).toBe("recoverable-error")
          expect(status.recoveries?.slice().sort()).toEqual(pending)
          expect(reopened.acquire("after-restart")).toBeUndefined()
          expect(await readFile(join(directory, "calls.jsonl"), "utf8")).toBe(calls)
          await expect(
            reopened.api.acknowledgeRecovery({ revision: status.revision, ids: pending.slice(1) }),
          ).rejects.toThrow("LOGINOM_RECOVERY_CONFLICT")
          expect(reopened.journal.pending().sort()).toEqual(pending)
          await reopened.api.acknowledgeRecovery({ revision: status.revision, ids: pending })
          expect(reopened.journal.pending()).toEqual([])
          const lease = reopened.acquire("after-acknowledgement")
          expect(lease).toBeDefined()
          lease?.release()
          // Neither restoring nor acknowledging uncertainty may dispatch the old calls.
          expect(await readFile(join(directory, "calls.jsonl"), "utf8")).toBe(calls)
        } finally {
          await reopened.close()
        }
      }
      await rm(directory, { recursive: true, force: true })
    }
  },
  15000,
)

test("an uncertain call leaves the same run free to continue", async () => {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const directory = await mkdtemp(join(tmpdir(), "loginom-advisory-call-"))
  const resources = join(directory, "resources")
  await mkdir(join(resources, "runtime/src"), { recursive: true })
  await stageKnowledgeFixture(resources)
  await mkdir(join(resources, "bin"))
  await symlink(node, join(resources, "bin/node"))
  await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
  await Bun.write(
    join(resources, "runtime/src/managed-entry.mjs"),
    `
    import { appendFileSync } from 'node:fs';
    process.on('message', m => {
      if (m.operation === 'start') process.send({id:m.id,result:{protocol:1,generation:m.input.generation,chat:m.input.chat,ready:true}});
      if (m.operation === 'close') process.send({id:m.id,result:{closed:true}},()=>process.disconnect());
      if (m.operation === 'list') process.send({id:m.id,result:{prepared:true,tools:['dock_node_wait','dock_action_describe'].map(name=>({name,inputSchema:{type:'object'}}))}});
      if (m.operation === 'call' && m.input.name === 'dock_prepare') { process.send({id:m.id,result:{result:{},recoveryPending:false,activeWork:false}}); return; }
      if (m.operation !== 'call') return;
      const action = m.input.arguments.action;
      appendFileSync(${JSON.stringify(join(directory, "calls.jsonl"))}, JSON.stringify({ action }) + '\\n');
      process.send({id:m.id,result:{result:{action},recoveryPending:action!=='finish',activeWork:false}});
    });
  `,
  )
  const root = join(directory, "profile")
  const store = connectionStore(join(root, "connection"), credentials("linux"))
  await store.stage({
    generation: 1,
    revision: 1,
    url: "http://example.test",
    username: "user",
    apiKey: "fixture",
    password: "",
  })
  await store.activate(1)
  const host = await createLoginomHost({ root, resources, codec: credentials("linux"), environment: {} })
  const requests = new EventEmitter()
  const replies = new EventEmitter()
  const port = loginomHostPort(
    {
      postMessage: (value) => replies.emit("message", { data: value }),
      on: requests.on.bind(requests),
      start() {},
    },
    host,
  )
  const client = transport({
    postMessage: (value) => requests.emit("message", { data: value }),
    on: replies.on.bind(replies),
    start() {},
  })
  const call = (action: string) =>
    client.request("call", { run: "one", name: "dock_node_wait", args: { action }, userMessage: "original" })
  try {
    await waitForKnowledge(host)
    expect(await client.request("acquire", { run: "one", session: "chat" })).toEqual({ generation: 1 })
    await prepareRun(client, "one")
    expect(await call("uncertain")).toEqual({ action: "uncertain" })
    expect(await call("finish")).toEqual({ action: "finish" })
    expect(
      (await readFile(join(directory, "calls.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).action),
    ).toEqual(["uncertain", "finish"])
  } finally {
    client.close()
    await port.close()
    await host.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 15000)

test.each(["local", "leased"])(
  "connection changes wait for an external lease rather than a local run: %s",
  async (mode) => {
    const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
    if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
    const directory = await mkdtemp(join(tmpdir(), "loginom-advisory-release-"))
    const resources = join(directory, "resources")
    await mkdir(join(resources, "runtime/src"), { recursive: true })
    await stageKnowledgeFixture(resources)
    await mkdir(join(resources, "bin"))
    await symlink(node, join(resources, "bin/node"))
    await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
    await Bun.write(
      join(resources, "runtime/src/managed-entry.mjs"),
      `
    let unsettledWork = false;
    process.on('message', m => {
      if (m.operation === "work") process.send({id:m.id,result:{activeWork:false,unsettledWork,dispatching:false}});
      if (m.operation === 'start') process.send({id:m.id,result:{protocol:1,generation:m.input.generation,chat:m.input.chat,ready:true,checked:true}});
      if (m.operation === 'close') process.send({id:m.id,result:{closed:true}},()=>process.disconnect());
      if (m.operation === 'list') process.send({id:m.id,result:{prepared:true,tools:['dock_node_wait','dock_action_describe'].map(name=>({name,inputSchema:{type:'object'}}))}});
      if (m.operation === 'call' && m.input.name === 'dock_prepare') { process.send({id:m.id,result:{result:{},recoveryPending:false,activeWork:false}}); return; }
      if (m.operation !== 'call') return;
      const action = m.input.arguments.action;
      unsettledWork = action!=="finish";
      process.send({id:m.id,result:{result:{action},recoveryPending:unsettledWork,activeWork:false}});
    });
  `,
    )
    const root = join(directory, "profile")
    const store = connectionStore(join(root, "connection"), credentials("linux"))
    await store.stage({
      generation: 1,
      revision: 1,
      url: "http://example.test",
      username: "user",
      apiKey: "fixture",
      password: "",
    })
    await store.activate(1)
    const host = await createLoginomHost({ root, resources, codec: credentials("linux"), environment: {} })
    const requests = new EventEmitter()
    const replies = new EventEmitter()
    const port = loginomHostPort(
      {
        postMessage: (value) => replies.emit("message", { data: value }),
        on: requests.on.bind(requests),
        start() {},
      },
      host,
    )
    const client = transport({
      postMessage: (value) => requests.emit("message", { data: value }),
      on: replies.on.bind(replies),
      start() {},
    })
    LoginomHost.connect({
      postMessage: (value) => requests.emit("message", { data: value }),
      on: replies.on.bind(replies),
      start() {},
    })
    try {
      await waitForKnowledge(host)
      const local = mode === "local" ? await LoginomHost.acquire("chat") : undefined
      if (mode === "local") expect(local?.generation).toBe(1)
      if (mode === "leased") {
        expect(await client.request("acquire", { run: "one", session: "chat" })).toEqual({ generation: 1 })
        await prepareRun(client, "one")
      }
      if (mode === "leased") {
        expect(
          await client.request("call", {
            run: "one",
            name: "read",
            args: { uri: "Help/node.md" },
            userMessage: "original",
          }),
        ).toEqual({ name: "read" })
      }
      if (mode === "leased") {
        const nodeWait = (action: string) => client.request("call", { run: "one", name: "dock_node_wait", args: { action }, userMessage: "original" })
        expect(await host.runRecovery("chat")).toBe(false)
        await nodeWait("uncertain")
        expect(await host.runRecovery("chat")).toBe(true)
        expect(await host.runRecovery("another-chat")).toBe(false)
        await nodeWait("finish")
        expect(await host.runRecovery("chat")).toBe(false)
      }
      const validation = await host.api.check({
        revision: 1,
        url: "http://example.test",
        username: "other",
        apiKey: { operation: "preserve" },
        password: { operation: "preserve" },
      })
      expect(await host.api.save({ revision: 1, validationId: validation.validationId })).toMatchObject({
        state: mode === "leased" ? "pending" : "starting",
        generation: 1,
        username: "user",
      })
      if (mode === "local") {
        if (!local) throw Error("Missing local run")
        await waitForKnowledge(host)
        expect(await local.call("dock_diagnostics", {}, "original")).toMatchObject({
          structuredContent: { state: "ready", generation: 2, username: "other" },
        })
        expect(await local.call("read", { uri: "Help/node.md" }, "original")).toEqual({ name: "read" })
        expect(local.generation).toBe(2)
        expect(await readdir(join(root, "recovery"))).toEqual([])
        await local.release()
        return
      }
      expect(
        await client.request("call", {
          run: "one",
          name: "dock_node_wait",
          args: { action: "uncertain" },
          userMessage: "original",
        }),
      ).toEqual({ action: "uncertain" })
      await client.request("release", { run: "one" })
      await waitForKnowledge(host)
      const status = await host.api.status()
      expect(status.recoveries).toBeUndefined()
      expect(status).toMatchObject({ state: "ready", generation: 2, username: "other" })
      expect(await client.request("acquire", { run: "next", session: "chat" })).toEqual({ generation: 2 })
    } finally {
      LoginomHost.disconnect()
      client.close()
      await port.close()
      await host.close()
      await rm(directory, { recursive: true, force: true })
    }
  },
  15000,
)

test("restarting the host drops an uncertain record without replaying it", async () => {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const directory = await mkdtemp(join(tmpdir(), "loginom-advisory-restart-"))
  const resources = join(directory, "resources")
  await mkdir(join(resources, "runtime/src"), { recursive: true })
  await stageKnowledgeFixture(resources)
  await mkdir(join(resources, "bin"))
  await symlink(node, join(resources, "bin/node"))
  await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
  await Bun.write(
    join(resources, "runtime/src/managed-entry.mjs"),
    `
    import { appendFileSync } from 'node:fs';
    process.on('message', m => {
      if (m.operation === 'start') process.send({id:m.id,result:{protocol:1,generation:m.input.generation,chat:m.input.chat,ready:true}});
      if (m.operation === 'close') process.send({id:m.id,result:{closed:true}},()=>process.disconnect());
      if (m.operation === 'list') process.send({id:m.id,result:{prepared:true,tools:['dock_node_wait','dock_action_describe'].map(name=>({name,inputSchema:{type:'object'}}))}});
      if (m.operation === 'call' && m.input.name === 'dock_prepare') { process.send({id:m.id,result:{result:{},recoveryPending:false,activeWork:false}}); return; }
      if (m.operation !== 'call') return;
      appendFileSync(${JSON.stringify(join(directory, "calls.jsonl"))}, JSON.stringify({ action: m.input.arguments.action }) + '\\n');
      process.send({id:m.id,result:{result:{action:m.input.arguments.action},recoveryPending:false,activeWork:false}});
    });
  `,
  )
  const root = join(directory, "profile")
  const calls = join(directory, "calls.jsonl")
  await Bun.write(calls, "")
  const store = connectionStore(join(root, "connection"), credentials("linux"))
  await store.stage({
    generation: 1,
    revision: 1,
    url: "http://example.test",
    username: "user",
    apiKey: "fixture",
    password: "",
  })
  await store.activate(1)
  const planted = await recoveryStore(join(root, "recovery"), { strict: true })
  const id = await planted.begin("a".repeat(64), 1)
  await planted.settle(id, false)
  const host = await createLoginomHost({ root, resources, codec: credentials("linux"), environment: {} })
  const requests = new EventEmitter()
  const replies = new EventEmitter()
  const port = loginomHostPort(
    {
      postMessage: (value) => replies.emit("message", { data: value }),
      on: requests.on.bind(requests),
      start() {},
    },
    host,
  )
  const client = transport({
    postMessage: (value) => requests.emit("message", { data: value }),
    on: replies.on.bind(replies),
    start() {},
  })
  try {
    await waitForKnowledge(host)
    const status = await host.api.status()
    expect(status.recoveries).toBeUndefined()
    expect(status.state).toBe("ready")
    expect(await client.request("acquire", { run: "next", session: "chat" })).toEqual({ generation: 1 })
    expect(await readFile(calls, "utf8")).toBe("")
    expect((await readdir(join(root, "recovery"))).filter((name) => name.endsWith(".json"))).toEqual([])
  } finally {
    client.close()
    await port.close()
    await host.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 15000)

test("a killed runtime requires an explicit prepare before the next scenario call", async () => {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const directory = await mkdtemp(join(tmpdir(), "loginom-advisory-restart-runtime-"))
  const resources = join(directory, "resources")
  const launches = join(directory, "launches.jsonl")
  const calls = join(directory, "calls.jsonl")
  await mkdir(join(resources, "runtime/src"), { recursive: true })
  await stageKnowledgeFixture(resources)
  await mkdir(join(resources, "bin"))
  await symlink(node, join(resources, "bin/node"))
  await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
  await Bun.write(
    join(resources, "runtime/src/managed-entry.mjs"),
    `
    import { appendFileSync } from 'node:fs';
    process.on('message', m => {
      if (m.operation === 'start') {
        appendFileSync(${JSON.stringify(launches)}, JSON.stringify({ pid: process.pid, chat: m.input.chat }) + '\\n');
        process.send({id:m.id,result:{protocol:1,generation:m.input.generation,chat:m.input.chat,ready:true}});
        return;
      }
      if (m.operation === 'close') process.send({id:m.id,result:{closed:true}},()=>process.disconnect());
      if (m.operation === 'list') process.send({id:m.id,result:{prepared:true,tools:['dock_node_wait','dock_action_describe'].map(name=>({name,inputSchema:{type:'object'}}))}});
      if (m.operation === 'call' && m.input.name === 'dock_prepare') { process.send({id:m.id,result:{result:{},recoveryPending:false,activeWork:false}}); return; }
      if (m.operation !== 'call') return;
      const action = m.input.arguments.action;
      appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ action }) + '\\n');
      if (action === 'kill') { process.kill(process.pid, 'SIGKILL'); return; }
      process.send({id:m.id,result:{result:{action},recoveryPending:false,activeWork:false}});
    });
  `,
  )
  const root = join(directory, "profile")
  const store = connectionStore(join(root, "connection"), credentials("linux"))
  await store.stage({
    generation: 1,
    revision: 1,
    url: "http://example.test",
    username: "user",
    apiKey: "fixture",
    password: "",
  })
  await store.activate(1)
  const host = await createLoginomHost({ root, resources, codec: credentials("linux"), environment: {} })
  const requests = new EventEmitter()
  const replies = new EventEmitter()
  const port = loginomHostPort(
    {
      postMessage: (value) => replies.emit("message", { data: value }),
      on: requests.on.bind(requests),
      start() {},
    },
    host,
  )
  const client = transport({
    postMessage: (value) => requests.emit("message", { data: value }),
    on: replies.on.bind(replies),
    start() {},
  })
  const call = (action: string) =>
    client.request("call", { run: "one", name: "dock_node_wait", args: { action }, userMessage: "original" })
  try {
    await waitForKnowledge(host)
    expect(await client.request("acquire", { run: "one", session: "chat" })).toEqual({ generation: 1 })
    await prepareRun(client, "one")
    await expect(call("kill")).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
    await expect(call("finish")).rejects.toThrow("LOGINOM_SCOPE_DENIED")
    await prepareRun(client, "one")
    expect(await call("finish")).toEqual({ action: "finish" })
    const started = (await readFile(launches, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { pid: number; chat: string })
    const chat = createHash("sha256").update("chat").digest("hex")
    const session = started.filter((item) => item.chat === chat)
    expect(session).toHaveLength(2)
    expect(session[0]?.pid).not.toBe(session[1]?.pid)
    expect(
      (await readFile(calls, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).action),
    ).toEqual(["kill", "finish"])
  } finally {
    client.close()
    await port.close()
    await host.close().catch((error: Error) => {
      if (error.message !== "LOGINOM_RUNTIME_CLEANUP_FAILED") throw error
    })
    await rm(directory, { recursive: true, force: true })
  }
}, 15000)

test("a verified continuation settles the original desktop write record", async () => {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const directory = await mkdtemp(join(tmpdir(), "loginom-desktop-resume-"))
  const resources = join(directory, "resources")
  await mkdir(join(resources, "runtime/src"), { recursive: true })
  await stageKnowledgeFixture(resources)
  await mkdir(join(resources, "bin"))
  await symlink(node, join(resources, "bin/node"))
  await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
  await Bun.write(join(resources, "runtime/src/managed-entry.mjs"), `
    const owner = '10000000-0000-4000-8000-000000000000';
    const path = '/user/package.lgp';
    const original = 'original';
    const pending = {outcome:'check_required',retryAvailable:false,persistence:'unknown',save:null};
    const complete = {...pending,outcome:'completed'};
    let checked = false;
    process.on('message', ({id,operation,input}) => {
      const send = result => process.send({id,result});
      if (operation === 'start') return send({protocol:1,generation:input.generation,chat:input.chat,ready:true});
      if (operation === 'close') return process.send({id,result:{closed:true}}, () => process.disconnect());
      if (operation === 'list') return send({prepared:true,tools:['dock_node_apply','dock_node_resume']
        .map(name=>({name,inputSchema:{type:'object'}}))});
      if (operation === 'write-outcome.prepare') return send(input.name === 'dock_prepare' ? {effect:'read'} : {
        effect:'node', operation:input.name, paths:[path],
        receipt:{owner,operationID:input.arguments.operation_id,fresh:input.name==='dock_node_apply'},
        baseline:{document:'doc',workflow:'wf',packagePath:path,savedDigest:null,draft:false},
      });
      if (operation === 'checkStepState' && input.operationId === original && input.owner === owner) {
        checked = true;
        return send({state:'observed',retryAvailable:false,resumeAvailable:true,
          window:{path,modified:true,nodeCount:null,linkCount:null},lastConfirmedStep:null,graphSinceLastConfirmedStep:'unknown',step:pending});
      }
      if (operation !== 'call') return;
      if (input.name === 'dock_prepare') return send({result:{},recoveryPending:false,activeWork:false});
      const operationId = input.arguments.operation_id;
      const completed = input.name === 'dock_node_resume' && checked && input.writeReceipt?.operationID === original;
      checked = false;
      const step = completed ? complete : pending;
      return send({result:{_meta:{loginomFields:{operationId,state:'settled',step}}},
        recoveryPending:!completed,activeWork:!completed});
    });
  `)
  const root = join(directory, "profile")
  const codec = credentials("linux")
  const store = connectionStore(join(root, "connection"), codec)
  await store.stage({ generation: 1, revision: 1, url: "http://example.test", username: "user", apiKey: "fixture", password: "" })
  await store.activate(1)
  const host = await createLoginomHost({ root, resources, codec, environment: {}, desktopWriteOutcomes: true })
  const requests = new EventEmitter()
  const replies = new EventEmitter()
  const port = loginomHostPort({
    postMessage: (value) => replies.emit("message", { data: value }),
    on: requests.on.bind(requests),
    start() {},
  }, host)
  const client = transport({
    postMessage: (value) => requests.emit("message", { data: value }),
    on: replies.on.bind(replies),
    start() {},
  })
  const chat = createHash("sha256").update("chat").digest("hex")
  const call = (name: string, operation_id: string) =>
    client.request("call", { run: "one", name, args: { operation_id }, userMessage: "original" })
  try {
    await waitForKnowledge(host)
    await client.request("acquire", { run: "one", session: "chat" })
    await prepareRun(client, "one")
    await expect(call("dock_node_apply", "original")).resolves.toMatchObject({
      _meta: { loginomFields: { operationId: "original", step: { outcome: "check_required" } } },
    })
    const original = host.writes!.pending(chat)[0]
    expect(original?.receipt.operationID).toBe("original")
    // Another step reaches the runtime, which alone knows whether its window is free, and leaves this record alone.
    await call("dock_node_apply", "replacement")
    const [, replacement] = host.writes!.pending(chat)
    expect(replacement.receipt.operationID).toBe("replacement")
    await expect(call("dock_node_resume", "original")).resolves.toMatchObject({
      _meta: { loginomFields: { step: { outcome: "check_required" } } },
    })
    expect(host.writes!.pending(chat).map((entry) => entry.id)).toEqual([original.id, replacement.id])
    await expect(client.request("checkStepState", { sessionID: "chat", operationId: "original" }))
      .resolves.toMatchObject({ resumeAvailable: true, retryAvailable: false, window: { nodeCount: null, linkCount: null } })
    await expect(call("dock_node_resume", "original")).resolves.toMatchObject({
      _meta: { loginomFields: { operationId: "original", step: { outcome: "completed" } } },
    })
    expect(host.writes!.pending(chat).map((entry) => entry.id)).toEqual([replacement.id])
    expect(host.writes!.find(chat, original.id)?.status).toBe("applied")
  } finally {
    client.close()
    await port.close()
    await host.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 15000)

// cr1: an AMBIGUOUS delivery names dock_artifact_delivery_resume with its original operation_id.
test.each(["verified", "refused", "ambiguous", "cleanup-unconfirmed", "repeat-deliver", "other-operation", "other-owner"])(
  "a delivery resume settles only its own unknown delivery write: %s",
  async (scenario) => {
    const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
    if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
    const directory = await mkdtemp(join(tmpdir(), "loginom-delivery-resume-"))
    const resources = join(directory, "resources")
    const calls = join(directory, "calls.txt")
    await mkdir(join(resources, "runtime/src"), { recursive: true })
    await stageKnowledgeFixture(resources)
    await mkdir(join(resources, "bin"))
    await symlink(node, join(resources, "bin/node"))
    await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
    await Bun.write(join(resources, "runtime/src/managed-entry.mjs"), `
      import { appendFileSync } from 'node:fs';
      import { writeIntent, writeReplyVerdict } from ${JSON.stringify(new URL("../../loginom-runtime/client/lib/write-outcome.mjs", import.meta.url).href)};
      const owner = '10000000-0000-4000-8000-000000000000';
      // A replacement runtime reports its own owner.
      const foreign = '20000000-0000-4000-8000-000000000000';
      const workspace = {document_id:'doc',workflow_ref:{workflow_id:'wf'},package_ref:{path:null,persisted:false}};
      process.on('message', ({id,operation,input}) => {
        const send = result => process.send({id,result});
        if (operation === 'start') return send({protocol:1,generation:input.generation,chat:input.chat,ready:true});
        if (operation === 'close') return process.send({id,result:{closed:true}}, () => process.disconnect());
        if (operation === 'list') return send({prepared:true,tools:['dock_artifact_deliver','dock_artifact_delivery_resume']
          .map(name=>({name,inputSchema:{type:'object'}}))});
        if (operation === 'write-outcome.prepare') return send(input.name === 'dock_prepare' ? {effect:'read'} :
          writeIntent(input, workspace, {owner:input.arguments.resume_id === 'foreign' ? foreign : owner,
            knownOperation:()=>input.name === 'dock_artifact_delivery_resume'}));
        if (operation !== 'call') return;
        if (input.name === 'dock_prepare') return send({result:{},recoveryPending:false,activeWork:false});
        const {operation_id, resume_id} = input.arguments;
        appendFileSync(${JSON.stringify(calls)}, [input.name, operation_id, resume_id].filter(Boolean).join(' ') + '\\n');
        if (resume_id === 'cleanup') return process.send({id,error:'LOGINOM_NODE_OUTPUT_CLEANUP_UNCONFIRMED'});
        // Only the original upload receipt of this runtime can verify the delivered bytes.
        const original = input.writeReceipt?.operationID === 'delivery' && input.writeReceipt.owner === owner;
        const outcome = resume_id === 'refused'
          ? {status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,error:{code:'REQUEST_REJECTED'}}
          : operation_id === 'delivery' && !(resume_id === 'verified' && original)
            ? {status:'AMBIGUOUS',effect_possible:true,error:{code:'ARTIFACT_DELIVERY_INCOMPLETE'},
                next_step:{tool:'dock_artifact_delivery_resume',original_operation_id:operation_id}}
            : {status:'SUCCEEDED',output:{status:'SUCCEEDED',upload_completion_verified:true,cleanup_complete:true}};
        const result = {content:[{type:'text',text:JSON.stringify({result_version:'user-v1',operation_id,state:'settled',...outcome})}],
          ...(outcome.status === 'SUCCEEDED' ? {} : {isError:true})};
        send({result,recoveryPending:outcome.effect_possible === true,activeWork:false,
          ...(input.writeReceipt ? {writeVerdict:writeReplyVerdict(result,input.name,input.arguments)} : {})});
      });
    `)
    const root = join(directory, "profile")
    const codec = credentials("linux")
    const store = connectionStore(join(root, "connection"), codec)
    await store.stage({ generation: 1, revision: 1, url: "http://example.test", username: "user", apiKey: "fixture", password: "" })
    await store.activate(1)
    const host = await createLoginomHost({ root, resources, codec, environment: {}, desktopWriteOutcomes: true })
    const requests = new EventEmitter()
    const replies = new EventEmitter()
    const port = loginomHostPort({
      postMessage: (value) => replies.emit("message", { data: value }),
      on: requests.on.bind(requests),
      start() {},
    }, host)
    const client = transport({
      postMessage: (value) => requests.emit("message", { data: value }),
      on: replies.on.bind(replies),
      start() {},
    })
    const chat = createHash("sha256").update("chat").digest("hex")
    const call = (name: string, args: object) =>
      client.request("call", { run: "one", name, args, userMessage: "msg_original" })
    const deliver = (operation_id: string) =>
      call("dock_artifact_deliver", { operation_id, artifact_id: "artifact", upload_grant_id: "grant", budget_ms: 120000 })
    const resume = (operation_id: string, resume_id: string) =>
      call("dock_artifact_delivery_resume", { operation_id, resume_id, budget_ms: 120000 })
    try {
      await waitForKnowledge(host)
      await client.request("acquire", { run: "one", session: "chat" })
      await prepareRun(client, "one")
      await expect(deliver("delivery")).resolves.toMatchObject({ isError: true })
      const original = host.writes!.pending(chat)[0]
      expect(original).toMatchObject({ operation: "dock_artifact_deliver", status: "unknown", receipt: { operationID: "delivery" } })
      // A refused or still uncertain resume proves nothing about the original upload.
      const attempts: Record<string, string> = { refused: "refused", ambiguous: "pending", "cleanup-unconfirmed": "cleanup" }
      const attempt = attempts[scenario]
      if (attempt === "cleanup") await expect(resume("delivery", attempt)).rejects.toThrow("LOGINOM_NODE_OUTPUT_CLEANUP_UNCONFIRMED")
      else if (attempt) await expect(resume("delivery", attempt)).resolves.toMatchObject({ isError: true })
      // A new upload, another job or another runtime goes on and proves nothing about this record.
      if (scenario === "repeat-deliver") await deliver("replacement")
      if (scenario === "other-operation") await resume("other", "other")
      if (scenario === "other-owner") await resume("delivery", "foreign")
      expect(host.writes!.find(chat, original.id)?.status).toBe("unknown")
      // Verified bytes of the same job close the original write and free the chat.
      await expect(resume("delivery", "verified")).resolves.not.toHaveProperty("isError")
      expect(host.writes!.find(chat, original.id)?.status).toBe("applied")
      await expect(deliver("next")).resolves.not.toHaveProperty("isError")
      expect((await readFile(calls, "utf8")).trim().split("\n")).toEqual([
        "dock_artifact_deliver delivery",
        ...(attempt ? [`dock_artifact_delivery_resume delivery ${attempt}`] : []),
        ...({ "repeat-deliver": ["dock_artifact_deliver replacement"], "other-operation": ["dock_artifact_delivery_resume other other"],
          "other-owner": ["dock_artifact_delivery_resume delivery foreign"] } as Record<string, string[]>)[scenario] ?? [],
        "dock_artifact_delivery_resume delivery verified",
        "dock_artifact_deliver next",
      ])
    } finally {
      client.close()
      await port.close()
      await host.close()
      await rm(directory, { recursive: true, force: true })
    }
  },
  15000,
)

// D66: a file over 16 MiB starts asynchronously, so its delivery write settles from the retained status of the same job.
test.each(["ready", "failed", "cancelled", "uncertain", "other-operation", "other-owner"])(
  "an asynchronous delivery settles its own write from the delivery status: %s",
  async (scenario) => {
    const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
    if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
    const directory = await mkdtemp(join(tmpdir(), "loginom-delivery-status-"))
    const resources = join(directory, "resources")
    const calls = join(directory, "calls.txt")
    await mkdir(join(resources, "runtime/src"), { recursive: true })
    await stageKnowledgeFixture(resources)
    await mkdir(join(resources, "bin"))
    await symlink(node, join(resources, "bin/node"))
    await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
    await Bun.write(join(resources, "runtime/src/managed-entry.mjs"), `
      import { appendFileSync } from 'node:fs';
      import { writeIntent, writeReplyVerdict } from ${JSON.stringify(new URL("../../loginom-runtime/client/lib/write-outcome.mjs", import.meta.url).href)};
      import { compactNodeResult } from ${JSON.stringify(new URL("../../loginom-runtime/client/lib/user-results.mjs", import.meta.url).href)};
      const scenario = ${JSON.stringify(scenario)};
      const owner = '10000000-0000-4000-8000-000000000000';
      const foreign = '20000000-0000-4000-8000-000000000000';
      const workspace = {document_id:'doc',workflow_ref:{workflow_id:'wf'},package_ref:{path:'/user/report.lgp',persisted:true}};
      const total = 17 * 1024 * 1024;
      const error = {failed:'LOGINOM_UPLOAD_FAILED',cancelled:'LOGINOM_UPLOAD_CANCELLED',uncertain:'LOGINOM_UPLOAD_UNCERTAIN'}[scenario];
      let polls = 0;
      // The job snapshot of createArtifactDelivery for a large upload.
      const job = (id, settled) => ({operation_id:id,state:settled ? 'settled' : 'running',phase:'upload',upload_operation_id:id+':upload',
        status:!settled ? 'authorizing' : error ? scenario : 'ready',bytes:settled && !error ? total : 0,total_bytes:total,percent:0,
        elapsed_ms:0,deadline_at:1,poll_after_ms:5000,error:settled && error ? {code:error,message:error} : null,
        outcome:!settled ? null : error
          ? {status:scenario === 'uncertain' ? 'AMBIGUOUS' : 'FAILED',code:error,cleanup_complete:scenario !== 'uncertain',
              effect_possible:scenario === 'uncertain',upload_completion_verified:false}
          : {status:'SUCCEEDED',upload_operation_id:id+':upload',destination:'/user/sales.xlsx',bytes:total,
              upload_completion_verified:true,cleanup_complete:true}});
      process.on('message', ({id,operation,input}) => {
        const send = result => process.send({id,result});
        if (operation === 'start') return send({protocol:1,generation:input.generation,chat:input.chat,ready:true});
        if (operation === 'close') return process.send({id,result:{closed:true}}, () => process.disconnect());
        if (operation === 'list') return send({prepared:true,tools:['dock_artifact_deliver','dock_artifact_delivery_status',
          'dock_artifact_delivery_cancel','dock_node_apply'].map(name=>({name,inputSchema:{type:'object'}}))});
        if (operation === 'write-outcome.prepare') return send(input.name === 'dock_prepare' && !input.arguments.copy_for_edit ? {effect:'read'} :
          writeIntent(input, workspace, {owner,knownOperation:()=>false}));
        if (operation !== 'call') return;
        if (input.name === 'dock_prepare') return send({result:{},recoveryPending:false,activeWork:false,
          ...(input.writeReceipt ? {writeVerdict:'applied'} : {})});
        const {operation_id} = input.arguments;
        appendFileSync(${JSON.stringify(calls)}, input.name + ' ' + operation_id + '\\n');
        const settled = input.name === 'dock_artifact_delivery_status' && ++polls > 1;
        const reply = input.name === 'dock_artifact_deliver' && operation_id === 'next'
          ? {operation_id,state:'settled',outcome:{status:'SUCCEEDED',cleanup_complete:true}} : job(operation_id, settled);
        const result = {content:[{type:'text',text:JSON.stringify(compactNodeResult(reply))}]};
        send({result,recoveryPending:settled ? scenario === 'uncertain' : reply.state === 'running',activeWork:!settled,
          ...(input.reportOwner ? {writeOwner:scenario === 'other-owner' ? foreign : owner} : {}),
          ...(input.writeReceipt ? {writeVerdict:writeReplyVerdict(result,input.name,input.arguments)} : {})});
      });
    `)
    const root = join(directory, "profile")
    const codec = credentials("linux")
    const store = connectionStore(join(root, "connection"), codec)
    await store.stage({ generation: 1, revision: 1, url: "http://example.test", username: "user", apiKey: "fixture", password: "" })
    await store.activate(1)
    const host = await createLoginomHost({ root, resources, codec, environment: {}, desktopWriteOutcomes: true })
    const requests = new EventEmitter()
    const replies = new EventEmitter()
    const port = loginomHostPort({
      postMessage: (value) => replies.emit("message", { data: value }),
      on: requests.on.bind(requests),
      start() {},
    }, host)
    const client = transport({
      postMessage: (value) => requests.emit("message", { data: value }),
      on: replies.on.bind(replies),
      start() {},
    })
    const chat = createHash("sha256").update("chat").digest("hex")
    const call = (name: string, args: object) =>
      client.request("call", { run: "one", name, args, userMessage: "msg_original" })
    const deliver = (operation_id: string) =>
      call("dock_artifact_deliver", { operation_id, artifact_id: "artifact", upload_grant_id: "grant", budget_ms: 180000 })
    const status = (operation_id: string) => call("dock_artifact_delivery_status", { operation_id })
    try {
      await waitForKnowledge(host)
      await client.request("acquire", { run: "one", session: "chat" })
      await prepareRun(client, "one")
      await deliver("delivery")
      const original = host.writes!.pending(chat)[0]
      expect(original).toMatchObject({ operation: "dock_artifact_deliver", status: "unknown", receipt: { operationID: "delivery" } })
      // A running transfer keeps its write; the runtime decides whether the next one can start.
      await status("delivery")
      await expect(deliver("next")).resolves.not.toHaveProperty("isError")
      expect(host.writes!.pending(chat).map((entry) => entry.id)).toEqual([original.id])
      if (scenario === "cancelled") {
        await call("dock_artifact_delivery_cancel", { operation_id: "delivery" })
        expect(host.writes!.pending(chat)).toHaveLength(1)
      }
      await status(scenario === "other-operation" ? "other" : "delivery")
      const verdict = ({ ready: "applied", failed: "not_applied", cancelled: "not_applied" } as Record<string, string>)[scenario]
      expect(host.writes!.find(chat, original.id)?.status).toBe((verdict ?? "unknown") as typeof original.status)
      // Whatever became of the upload, another conversation copies and edits the package that was open.
      await client.request("acquire", { run: "two", session: "another-chat" })
      await prepareRun(client, "two")
      const another = (name: string, args: object) =>
        client.request("call", { run: "two", name, args, userMessage: "msg_original" })
      await expect(another("dock_prepare", { intent: "open_package", package_path: "/user/report.lgp", copy_for_edit: true,
        operation_id: "copy" })).resolves.toEqual({})
      await expect(another("dock_node_apply", { operation_id: "edit" })).resolves.not.toHaveProperty("isError")
      expect(host.writes!.find(chat, original.id)?.status).toBe((verdict ?? "unknown") as typeof original.status)
    } finally {
      client.close()
      await port.close()
      await host.close()
      await rm(directory, { recursive: true, force: true })
    }
  },
  15000,
)

test.each(["verified", "missing-proof", "wrong-operation", "lost-reply", "still-active"])("Desktop browser recovery retains one write until verified: %s", async (ending) => {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const directory = await mkdtemp(join(tmpdir(), "loginom-desktop-browser-"))
  const resources = join(directory, "resources")
  await mkdir(join(resources, "runtime/src"), { recursive: true })
  await stageKnowledgeFixture(resources)
  await mkdir(join(resources, "bin"))
  await symlink(node, join(resources, "bin/node"))
  await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
  await Bun.write(join(resources, "runtime/src/managed-entry.mjs"), `
    const owner = '10000000-0000-4000-8000-000000000000';
    import { writeIntent, writeReplyVerdict } from ${JSON.stringify(new URL("../../loginom-runtime/client/lib/write-outcome.mjs", import.meta.url).href)};
    const ending = ${JSON.stringify(ending)};
    import { writeFileSync } from 'node:fs';
    process.on('message', ({id,operation,input}) => {
      const send = result => process.send({id,result});
      if (operation === 'start') return send({protocol:1,generation:input.generation,chat:input.chat,ready:true});
      if (operation === 'close') return process.send({id,result:{closed:true}}, () => process.disconnect());
      if (operation === 'list') return send({prepared:true,tools:['dock_browser_recovery','browser_click','dock_node_apply']
        .map(name=>({name,inputSchema:{type:'object'}}))});
      if (operation === 'write-outcome.prepare') return send(input.name === 'dock_prepare' ? {effect:'read'} :
        writeIntent(input,{document_id:'doc',workflow_ref:{workflow_id:'wf'},package_ref:{persisted:false}},
          {owner,knownOperation:()=>true}));
      if (operation !== 'call') return;
      if (input.name === 'dock_prepare') return send({result:{},recoveryPending:false,activeWork:false});
      if (input.name === 'browser_click' && ending === 'lost-reply') {
        writeFileSync(${JSON.stringify(join(directory, "clicked"))}, 'dispatched');
        return process.send({id,error:'LOGINOM_RUNTIME_UNAVAILABLE'});
      }
      const finish = input.arguments.action === 'finish';
      const result = input.name === 'browser_click' ? {content:[{type:'text',text:'clicked'}]} : {
        structuredContent:{operation_id:finish && ending==='wrong-operation'?'other':'read-1',phase:finish?'dock':'browser',
          ...(finish && ending!=='missing-proof' ? {verification:{status:'continuable',receipt_id:'read-1:br1'}} : {})}
      };
      send({result,recoveryPending:!finish,activeWork:!finish || ending==='still-active',writeVerdict:writeReplyVerdict(result,input.name,input.arguments)});
    });
  `)
  const root = join(directory, "profile")
  const codec = credentials("linux")
  const store = connectionStore(join(root, "connection"), codec)
  await store.stage({ generation: 1, revision: 1, url: "http://example.test", username: "user", apiKey: "fixture", password: "" })
  await store.activate(1)
  const host = await createLoginomHost({ root, resources, codec, environment: {}, desktopWriteOutcomes: true, browserRecovery: true })
  const requests = new EventEmitter()
  const replies = new EventEmitter()
  const port = loginomHostPort({
    postMessage: (value) => replies.emit("message", { data: value }),
    on: requests.on.bind(requests),
    start() {},
  }, host)
  const client = transport({
    postMessage: (value) => requests.emit("message", { data: value }),
    on: replies.on.bind(replies),
    start() {},
  })
  const chat = createHash("sha256").update("chat").digest("hex")
  const call = (name: string, args: object) =>
    client.request("call", { run: "one", name, args, userMessage: "msg_original" })
  try {
    await waitForKnowledge(host)
    await client.request("acquire", { run: "one", session: "chat" })
    await prepareRun(client, "one")
    await call("dock_browser_recovery", { action: "start", operation_id: "read-1" })
    const original = host.writes!.pending(chat)[0]
    expect(original?.operation).toBe("dock_browser_recovery")
    const click = call("browser_click", { target: "e1" })
    if (ending === "lost-reply") {
      await expect(click).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
      expect(await Bun.file(join(directory, "clicked")).text()).toBe("dispatched")
      expect(host.writes!.pending(chat)).toEqual([original])
      return
    }
    expect(await click).toMatchObject({ content: [{ type: "text", text: "clicked" }] })
    expect(host.writes!.pending(chat)).toEqual([original])
    await call("dock_browser_recovery", { action: "finish", operation_id: "read-1" })
    expect(host.writes!.pending(chat)).toEqual(ending === "verified" ? [] : [original])
    expect(host.writes!.find(chat, original.id)?.status).toBe(ending === "verified" ? "applied" : "unknown")
  } finally {
    client.close()
    await port.close()
    await host.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 15000)

// An executed node read is a write without step facts; its own settled receipt must release the chat for the next write.
test.each(["wait-succeeded", "wait-failed", "inspect"])("a settled executed node read settles its own write: %s", async (scenario) => {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const directory = await mkdtemp(join(tmpdir(), "loginom-executed-read-"))
  const resources = join(directory, "resources")
  await mkdir(join(resources, "runtime/src"), { recursive: true })
  await stageKnowledgeFixture(resources)
  await mkdir(join(resources, "bin"))
  await symlink(node, join(resources, "bin/node"))
  await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
  await Bun.write(join(resources, "runtime/src/managed-entry.mjs"), `
    const owner = '10000000-0000-4000-8000-000000000000';
    const path = '/user/package.lgp';
    const scenario = ${JSON.stringify(scenario)};
    const text = value => ({content:[{type:'text',text:JSON.stringify(value)}]});
    const settled = status => ({operation_id:'verify',state:'settled',status,action_key:'node.apply',
      effect_possible:true,cleanup_complete:true});
    process.on('message', ({id,operation,input}) => {
      const send = result => process.send({id,result});
      if (operation === 'start') return send({protocol:1,generation:input.generation,chat:input.chat,ready:true});
      if (operation === 'close') return process.send({id,result:{closed:true}}, () => process.disconnect());
      if (operation === 'list') return send({prepared:true,tools:['dock_node_read','dock_node_wait','dock_operation_inspect','dock_node_apply']
        .map(name=>({name,inputSchema:{type:'object'}}))});
      if (operation === 'write-outcome.prepare') return send(['dock_node_read','dock_node_apply'].includes(input.name) ? {
        effect:'node', operation:input.name, paths:[path],
        receipt:{owner,operationID:input.arguments.operation_id,fresh:true},
        baseline:{document:'doc',workflow:'wf',packagePath:path,savedDigest:null,draft:false},
      } : {effect:'read'});
      if (operation !== 'call') return;
      const observed = input.reportOwner ? {writeOwner:owner} : {};
      if (input.name === 'dock_prepare') return send({result:{},recoveryPending:false,activeWork:false});
      if (input.name === 'dock_node_read')
        return send({result:text({operation_id:'verify',state:'running'}),recoveryPending:false,activeWork:false});
      if (input.name === 'dock_node_wait') return send({result:{
        ...text(scenario === 'inspect' ? {operation_id:'verify',state:'running'} : settled(scenario === 'wait-failed' ? 'FAILED' : 'SUCCEEDED')),
        ...(scenario === 'wait-failed' && {isError:true}),
        _meta:{loginomFields:{stepNode:{document_id:'doc',workflow_id:'wf',node_id:'node'}}}},
        recoveryPending:false,activeWork:false,...observed});
      if (input.name === 'dock_operation_inspect') return send({result:text({status:'SUCCEEDED',action_key:'operation.inspect',
        operation_id:'verify',output:input.arguments.unresolved
          ? {operation_id:'verify',state:'unresolved'}
          : {operation_id:'verify',state:'resolved',outcome:settled('SUCCEEDED')}}),
        recoveryPending:false,activeWork:false,...observed});
      const operationId = input.arguments.operation_id;
      return send({result:{_meta:{loginomFields:{operationId,state:'settled',
        step:{outcome:'completed',retryAvailable:false,persistence:'unknown',save:null}}}},
        recoveryPending:false,activeWork:false});
    });
  `)
  const root = join(directory, "profile")
  const codec = credentials("linux")
  const store = connectionStore(join(root, "connection"), codec)
  await store.stage({ generation: 1, revision: 1, url: "http://example.test", username: "user", apiKey: "fixture", password: "" })
  await store.activate(1)
  const host = await createLoginomHost({ root, resources, codec, environment: {}, desktopWriteOutcomes: true })
  const requests = new EventEmitter()
  const replies = new EventEmitter()
  const port = loginomHostPort({
    postMessage: (value) => replies.emit("message", { data: value }),
    on: requests.on.bind(requests),
    start() {},
  }, host)
  const client = transport({
    postMessage: (value) => requests.emit("message", { data: value }),
    on: replies.on.bind(replies),
    start() {},
  })
  const chat = createHash("sha256").update("chat").digest("hex")
  const call = (name: string, args: Record<string, unknown>) =>
    client.request("call", { run: "one", name, args, userMessage: "original" })
  try {
    await waitForKnowledge(host)
    await client.request("acquire", { run: "one", session: "chat" })
    await prepareRun(client, "one")
    await call("dock_node_read", { operation_id: "verify", execution: "execute" })
    const read = host.writes!.pending(chat)[0]
    // The running read holds no other step of the chat.
    await call("dock_node_apply", { operation_id: "meanwhile" })
    expect(host.writes!.pending(chat)).toEqual([read])
    await call("dock_node_wait", { operation_id: "verify" })
    if (scenario === "inspect") {
      await call("dock_operation_inspect", { operation_id: "verify", unresolved: true })
      expect(host.writes!.pending(chat)).toEqual([read])
      await call("dock_operation_inspect", { operation_id: "verify" })
    }
    expect(host.writes!.pending(chat)).toEqual([])
    await expect(call("dock_node_apply", { operation_id: "next" })).resolves.toMatchObject({
      _meta: { loginomFields: { operationId: "next", step: { outcome: "completed" } } },
    })
  } finally {
    client.close()
    await port.close()
    await host.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 15000)

// Owner decision look-and-continue (2026-12-23): real write intents, a runtime that loses replies on demand.
async function lostReplies(run: (input: {
  host: Awaited<ReturnType<typeof createLoginomHost>>
  chat: string
  call: (name: string, args: object, extra?: object) => Promise<unknown>
  prepare: () => Promise<void>
  calls: () => Promise<string[]>
}) => Promise<void>) {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const directory = await mkdtemp(join(tmpdir(), "loginom-lost-replies-"))
  const resources = join(directory, "resources")
  const log = join(directory, "calls.txt")
  await mkdir(join(resources, "runtime/src"), { recursive: true })
  await stageKnowledgeFixture(resources)
  await mkdir(join(resources, "bin"))
  await symlink(node, join(resources, "bin/node"))
  await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
  await Bun.write(log, "")
  await Bun.write(join(resources, "runtime/src/managed-entry.mjs"), `
    import { appendFileSync } from 'node:fs';
    import { writeIntent } from ${JSON.stringify(new URL("../../loginom-runtime/client/lib/write-outcome.mjs", import.meta.url).href)};
    const owner = crypto.randomUUID();
    const workspace = {document_id:'doc',workflow_ref:{workflow_id:'wf'},package_ref:{path:'/user/report.lgp',persisted:true}};
    process.on('message', ({id,operation,input}) => {
      const send = result => process.send({id,result});
      if (operation === 'start') return send({protocol:1,generation:input.generation,chat:input.chat,ready:true});
      if (operation === 'close') return process.send({id,result:{closed:true}}, () => process.disconnect());
      if (operation === 'list') return send({prepared:true,tools:['dock_node_apply','dock_action_run','dock_operation_inspect','dock_operation_recover']
        .map(name=>({name,inputSchema:{type:'object'}}))});
      if (operation === 'write-outcome.prepare') return send(input.name === 'dock_prepare' ? {effect:'read'} :
        writeIntent(input, workspace, {owner,knownOperation:()=>false}));
      if (operation !== 'call') return;
      if (input.name === 'dock_prepare') return send({result:{},recoveryPending:false,activeWork:false});
      const operationId = input.arguments.operation_id;
      appendFileSync(${JSON.stringify(log)}, operationId + (input.keptResults ? ' keeps ' + input.keptResults : '') + '\\n');
      if (operationId === 'runs') { send({result:{operation_id:operationId,state:'running'},recoveryPending:false,activeWork:true}); return process.disconnect(); }
      if (operationId.startsWith('lost')) return process.exit(1);
      const stuck = operationId.startsWith('stuck') && !input.name.startsWith('dock_operation_');
      const step = {outcome:stuck ? 'check_required' : 'completed',retryAvailable:false,persistence:'unknown',save:null};
      send({result:{_meta:{loginomFields:{operationId,state:'settled',step}}},recoveryPending:stuck,activeWork:false,
        ...(input.name === 'dock_operation_recover' ? {workspaceLost:operationId.endsWith('gone')} : {}),
        ...(input.reportOwner ? {writeOwner:owner} : {})});
    });
  `)
  const root = join(directory, "profile")
  const codec = credentials("linux")
  const store = connectionStore(join(root, "connection"), codec)
  await store.stage({ generation: 1, revision: 1, url: "http://example.test", username: "user", apiKey: "fixture", password: "" })
  await store.activate(1)
  const host = await createLoginomHost({ root, resources, codec, environment: {}, desktopWriteOutcomes: true })
  const requests = new EventEmitter()
  const replies = new EventEmitter()
  const port = loginomHostPort({
    postMessage: (value) => replies.emit("message", { data: value }), on: requests.on.bind(requests), start() {},
  }, host)
  const client = transport({
    postMessage: (value) => requests.emit("message", { data: value }), on: replies.on.bind(replies), start() {},
  })
  try {
    await waitForKnowledge(host)
    await client.request("acquire", { run: "one", session: "chat" })
    await prepareRun(client, "one")
    await run({
      host,
      chat: createHash("sha256").update("chat").digest("hex"),
      call: (name, args, extra) => client.request("call", { run: "one", name, args, userMessage: "msg_original", ...extra }),
      async prepare() {
        // The reply is lost before the Host sees the runtime exit.
        const deadline = AbortSignal.timeout(5_000)
        while (host.hasRuntime(1, createHash("sha256").update("chat").digest("hex"))) {
          deadline.throwIfAborted()
          await Bun.sleep(10)
        }
        await prepareRun(client, "one")
      },
      calls: async () => (await readFile(log, "utf8")).trim().split("\n"),
    })
  } finally {
    client.close()
    await port.close()
    // A killed runtime cannot confirm its cleanup.
    await host.close().catch((error: Error) => {
      if (error.message !== "LOGINOM_RUNTIME_CLEANUP_FAILED") throw error
    })
    await rm(directory, { recursive: true, force: true })
  }
}

test("after a lost reply the model is told to look, and its next step in the same package runs", () =>
  lostReplies(async ({ host, chat, call, prepare, calls }) => {
    await expect(call("dock_node_apply", { operation_id: "lost-node" })).rejects.toMatchObject({
      message: "LOGINOM_CALL_UNCERTAIN",
      details: { lookAgain: true, operationId: "lost-node", reason: expect.stringMatching(/dock_prepare.*чего в ней не хватает/) },
    })
    expect(host.writes!.pending(chat)).toHaveLength(1)
    await prepare()
    await expect(call("dock_node_apply", { operation_id: "next-node" })).resolves.toMatchObject({
      _meta: { loginomFields: { operationId: "next-node", step: { outcome: "completed" } } },
    })
    await expect(call("dock_action_run", { operation_id: "save", action_key: "package.save_checkpoint",
      parameters: { path: "/user/report.lgp" } }, { keptResults: ["/user/report.lgp"] })).resolves.toHaveProperty("_meta")
    // The runtime learns from the save itself that the file holds a result of an earlier turn.
    expect(await calls()).toEqual(["lost-node", "next-node", "save keeps /user/report.lgp"])
  }), 15000)

test("a window that died while a step ran sends the model to look, not to an empty error", () =>
  lostReplies(async ({ call }) => {
    await call("dock_node_apply", { operation_id: "runs" })
    await expect(call("dock_operation_inspect", { operation_id: "runs" })).rejects.toMatchObject({
      message: "LOGINOM_CALL_UNCERTAIN", details: { lookAgain: true, operationId: "runs" },
    })
  }), 15000)

test("an inspection settles the record of its step and keeps the window for the next message", () =>
  lostReplies(async ({ host, chat, call }) => {
    await call("dock_action_run", { operation_id: "stuck-save", action_key: "package.save_checkpoint", parameters: { path: "/user/report.lgp" } })
    expect(host.writes!.pending(chat)).toHaveLength(1)
    await call("dock_operation_inspect", { operation_id: "stuck-save" })
    expect(host.writes!.pending(chat)).toEqual([])
    const [generation, before] = [1, await host.runtime(1, chat)]
    await host.retireRuntime(chat)
    expect(host.hasRuntime(generation, chat)).toBe(true)
    expect(await host.runtime(1, chat)).toBe(before)
  }), 15000)

test.each(["gone", "kept"])("a window whose session is over is replaced within the turn, any other release keeps it: %s", (end) =>
  lostReplies(async ({ host, chat, call, prepare, calls }) => {
    const before = await host.runtime(1, chat)
    await call("dock_node_apply", { operation_id: "stuck-" + end })
    await expect(call("dock_operation_recover", { operation_id: "stuck-" + end, recovery_operation_id: "release", strategy: "abandon_operation" }))
      .resolves.toHaveProperty("_meta")
    expect(host.hasRuntime(1, chat)).toBe(end === "kept")
    if (end === "gone") await prepare()
    await call("dock_node_apply", { operation_id: "next-node" })
    expect(await host.runtime(1, chat) === before).toBe(end === "kept")
    expect(host.writes!.pending(chat)).toEqual([])
    expect(await calls()).toEqual(["stuck-" + end, "stuck-" + end, "next-node"])
  }), 15000)

test("only the user's answer sends data outside again after a lost reply", () =>
  lostReplies(async ({ host, chat, call, prepare, calls }) => {
    const rest = (operation_id: string, method?: string, extra?: object) => call("dock_node_apply", { operation_id, finish: "execute",
      target: { kind: "new", type: "integration.rest_request" }, parameters: { connection: method ? { method } : {} } }, extra)
    await expect(rest("lost-post", "POST")).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
    const [sent] = host.writes!.pending(chat)
    await prepare()
    await expect(rest("again", "POST")).rejects.toThrow("LOGINOM_REPEAT_OUTSIDE")
    // A read and a step inside Loginom need no answer.
    await rest("read", "GET")
    await rest("read-by-default")
    await call("dock_node_apply", { operation_id: "calculator", finish: "execute", target: { kind: "new", type: "transform.calculator" } })
    await rest("agreed", "POST", { repeatOutside: true })
    expect(host.writes!.find(chat, sent.id)).toMatchObject({ status: "resolved_by_user" })
    await rest("later", "POST")
    expect(await calls()).toEqual(["lost-post", "read", "read-by-default", "calculator", "agreed", "later"])
  }), 15000)

test.each(["after-call", "during-admission", "disconnect-before-exit", "strict-before-dispatch", "desktop-before-dispatch",
  "strict-sample-cleanup", "desktop-sample-cleanup", "desktop-sample-drain"])(
  "a chat runtime restarts at most twice in one turn: %s",
  async (exitAt) => {
    const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
    if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
    const directory = await mkdtemp(join(tmpdir(), "loginom-advisory-relaunch-limit-"))
    const resources = join(directory, "resources")
    const calls = join(directory, "calls.jsonl")
    await mkdir(join(resources, "runtime/src"), { recursive: true })
    await stageKnowledgeFixture(resources)
    await mkdir(join(resources, "bin"))
    await symlink(node, join(resources, "bin/node"))
    await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
    await Bun.write(
      join(resources, "runtime/src/managed-entry.mjs"),
      `
    import { appendFileSync } from 'node:fs';
    let sampleCleanupPending=false;
    process.on('message', m => {
      if (m.operation === 'start') {
        process.send({id:m.id,result:{protocol:1,generation:m.input.generation,chat:m.input.chat,ready:true}});
        return;
      }
      if (m.operation === 'close') process.send({id:m.id,result:{closed:true}},()=>process.disconnect());
      if (m.operation === 'list') process.send({id:m.id,result:{prepared:true,tools:['dock_node_wait','dock_action_describe'].map(name=>({name,inputSchema:{type:'object'}}))}});
      if (m.operation === 'fixture-exit') process.exit(1);
      if (m.operation === 'fixture-arm-sample') {
        sampleCleanupPending=true;
        process.send({id:m.id,result:true});
        return;
      }
      if (m.operation === 'prepareSampleRetirement') {
        process.send({id:m.id,result:sampleCleanupPending?'ready':'released'});
        return;
      }
      if (m.operation === 'write-outcome.prepare') {
        const path='/user/package.lgp';
        const reply=()=>process.send({id:m.id,result:m.input.name==='dock_prepare'?{effect:'read'}:{effect:'node',operation:'node.add',paths:[path],
          receipt:{owner:'10000000-0000-4000-8000-000000000000',operationID:'node',fresh:true},
          baseline:{document:'doc',workflow:'wf',packagePath:path,savedDigest:null,draft:false}}});
        if(m.input.arguments?.action==='slow-sample-drain')setTimeout(reply,8500);else reply();
        return;
      }
      if (m.operation === 'call' && m.input.name === 'dock_prepare') { process.send({id:m.id,result:{result:{},recoveryPending:false,activeWork:false}}); return; }
      if (m.operation !== 'call') return;
      const action = m.input.arguments.action;
      if (action === 'sample-cleanup'&&sampleCleanupPending) {
        process.send({id:m.id,error:'LOGINOM_NODE_OUTPUT_CLEANUP_UNCONFIRMED'}); return;
      }
      appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ action }) + '\\n');
      if (action === 'kill') {
        if (${JSON.stringify(exitAt)} === 'disconnect-before-exit') {
          process.disconnect();
          setTimeout(() => process.kill(process.pid, 'SIGKILL'), 50);
          return;
        }
        process.kill(process.pid, 'SIGKILL'); return;
      }
      process.send({id:m.id,result:{result:{action},recoveryPending:false,activeWork:false,writeSettled:true,
        ...(['slow-sample-drain','sample-cleanup'].includes(action)&&{writeVerdict:'applied'})}});
    });
  `,
    )
    const root = join(directory, "profile")
    const store = connectionStore(join(root, "connection"), credentials("linux"))
    await store.stage({
      generation: 1,
      revision: 1,
      url: "http://example.test",
      username: "user",
      apiKey: "fixture",
      password: "",
    })
    await store.activate(1)
    const host = await createLoginomHost({
      root,
      resources,
      codec: credentials("linux"),
      environment: {},
      strictRecovery: exitAt.startsWith("strict-"),
      desktopWriteOutcomes: exitAt.startsWith("desktop-"),
    })
    const requests = new EventEmitter()
    const replies = new EventEmitter()
    const admission = { exit: false }
    const port = loginomHostPort(
      {
        postMessage: (value) => replies.emit("message", { data: value }),
        on: requests.on.bind(requests),
        start() {},
      },
      {
        ...host,
        writes: host.writes && {
          ...host.writes,
          async dispatch(entry) {
            await host.writes?.dispatch(entry)
            if (admission.exit) {
              admission.exit = false
              const runtime = await host.runtime(entry.generation, entry.chat)
              await runtime.request("fixture-exit").catch(() => undefined)
              await runtime.exited
            }
          },
        },
        journal: {
          ...host.journal,
          async begin(chat, generation) {
            const id = await host.journal.begin(chat, generation)
            if (admission.exit) {
              // Force a real child exit after durable admission, before the port's
              // dispatch. No synthetic runtime refusal is supplied.
              admission.exit = false
              const runtime = await host.runtime(generation, chat)
              await runtime.request("call", { arguments: { action: "kill" } }).catch(() => undefined)
              await runtime.exited
            }
            return id
          },
        },
      },
    )
    const client = transport({
      postMessage: (value) => requests.emit("message", { data: value }),
      on: replies.on.bind(replies),
      start() {},
    })
    const call = (run: string, action: string) =>
      client.request("call", { run, name: "dock_node_wait", args: { action }, userMessage: "original" })
    const killRuntime = async () => {
      const runtime = await host.runtime(1, createHash("sha256").update("chat").digest("hex"))
      await expect(call("one", "kill")).rejects.toThrow("LOGINOM_CALL_UNCERTAIN")
      // IPC disconnect can reject the call before the process actually exits.
      // Replacement preparation requires the Host to observe that exit first.
      await runtime.exited
    }
    try {
      await waitForKnowledge(host)
      expect(await client.request("acquire", { run: "one", session: "chat" })).toEqual({ generation: 1 })
      await prepareRun(client, "one")
      if (exitAt === "desktop-sample-drain") {
        expect(await call("one", "slow-sample-drain")).toEqual({ action: "slow-sample-drain" })
        expect(await readFile(calls, "utf8")).toBe('{"action":"slow-sample-drain"}\n')
        return
      }
      if (exitAt.endsWith("sample-cleanup")) {
        const chat = createHash("sha256").update("chat").digest("hex")
        const runtime = await host.runtime(1, chat)
        await runtime.request("fixture-arm-sample")
        await expect(call("one", "sample-cleanup")).rejects.toThrow("LOGINOM_NODE_OUTPUT_CLEANUP_UNCONFIRMED")
        expect(await Bun.file(calls).exists()).toBe(false)
        expect(host.journal.pending()).toEqual([])
        if (host.writes) expect(host.writes.find(chat)).toMatchObject({ status: "not_applied" })
        await client.request("release", { run: "one" })
        expect(await client.request("acquire", { run: "next", session: "chat" })).toEqual({ generation: 1 })
        await prepareRun(client, "next")
        expect(await host.runtime(1, chat)).not.toBe(runtime)
        expect(await call("next", "sample-cleanup")).toEqual({ action: "sample-cleanup" })
        expect(await readFile(calls, "utf8")).toBe('{"action":"sample-cleanup"}\n')
        return
      }
      if (exitAt === "desktop-before-dispatch") {
        admission.exit = true
        await expect(call("one", "finish")).rejects.toThrow("LOGINOM_WRITE_NOT_DISPATCHED")
        expect(await Bun.file(calls).exists()).toBe(false)
        const restarted = await writeOutcomes(join(root, "write-outcomes"))
        expect(restarted.find(createHash("sha256").update("chat").digest("hex"))).toMatchObject({ status: "not_applied" })
        await prepareRun(client, "one")
        expect(await call("one", "finish")).toEqual({ action: "finish" })
        return
      }
      if (exitAt === "strict-before-dispatch") {
        admission.exit = true
        await expect(call("one", "finish")).rejects.toThrow("LOGINOM_SCOPE_DENIED")
        expect(host.journal.pending()).toEqual([])
        expect((await readdir(join(root, "recovery"))).filter((name) => name.endsWith(".json"))).toEqual([])
        await prepareRun(client, "one")
        expect(await call("one", "finish")).toEqual({ action: "finish" })
        return
      }
      await killRuntime()
      await prepareRun(client, "one")
      await killRuntime()
      await prepareRun(client, "one")
      if (exitAt === "during-admission") {
        admission.exit = true
        await expect(call("one", "finish")).rejects.toThrow("LOGINOM_SCOPE_DENIED")
      }
      if (exitAt === "after-call" || exitAt === "disconnect-before-exit") await killRuntime()
      await expect(call("one", "finish")).rejects.toThrow("LOGINOM_SCOPE_DENIED")
      await expect(prepareRun(client, "one")).rejects.toThrow("LOGINOM_RUNTIME_UNAVAILABLE")
      expect(
        (await readFile(calls, "utf8"))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line).action),
      ).toEqual(["kill", "kill", "kill"])
      expect((await readdir(join(root, "recovery"))).filter((name) => name.endsWith(".json"))).toEqual([])
      await client.request("release", { run: "one" })
      expect(await client.request("acquire", { run: "two", session: "chat" })).toEqual({ generation: 1 })
      await prepareRun(client, "two")
      expect(await call("two", "finish")).toEqual({ action: "finish" })
    } finally {
      client.close()
      await port.close()
      await host.close().catch((error: Error) => {
        if (error.message !== "LOGINOM_RUNTIME_CLEANUP_FAILED") throw error
      })
      await rm(directory, { recursive: true, force: true })
    }
  },
  15000,
)

test("the next turn replaces a runtime that cannot continue", async () => {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const directory = await mkdtemp(join(tmpdir(), "loginom-advisory-stale-runtime-"))
  const resources = join(directory, "resources")
  const launches = join(directory, "launches.jsonl")
  await mkdir(join(resources, "runtime/src"), { recursive: true })
  await stageKnowledgeFixture(resources)
  await mkdir(join(resources, "bin"))
  await symlink(node, join(resources, "bin/node"))
  await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
  await Bun.write(
    join(resources, "runtime/src/managed-entry.mjs"),
    `
    import { appendFileSync } from 'node:fs';
    process.on('message', m => {
      if (m.operation === 'start') {
        appendFileSync(${JSON.stringify(launches)}, JSON.stringify({ pid: process.pid, chat: m.input.chat }) + '\\n');
        process.send({id:m.id,result:{protocol:1,generation:m.input.generation,chat:m.input.chat,ready:true}});
        return;
      }
      if (m.operation === 'close') process.send({id:m.id,result:{closed:true}},()=>process.disconnect());
      if (m.operation === 'list') process.send({id:m.id,result:{prepared:true,tools:['dock_node_wait','dock_action_describe'].map(name=>({name,inputSchema:{type:'object'}}))}});
      if (m.operation === 'call' && m.input.name === 'dock_prepare') { process.send({id:m.id,result:{result:{},recoveryPending:false,activeWork:false}}); return; }
      if (m.operation !== 'call') return;
      const action = m.input.arguments.action;
      process.send({id:m.id,result:{result:{action},recoveryPending:action!=='finish',activeWork:false}});
    });
  `,
  )
  const root = join(directory, "profile")
  const store = connectionStore(join(root, "connection"), credentials("linux"))
  await store.stage({
    generation: 1,
    revision: 1,
    url: "http://example.test",
    username: "user",
    apiKey: "fixture",
    password: "",
  })
  await store.activate(1)
  const host = await createLoginomHost({ root, resources, codec: credentials("linux"), environment: {} })
  const requests = new EventEmitter()
  const replies = new EventEmitter()
  const port = loginomHostPort(
    {
      postMessage: (value) => replies.emit("message", { data: value }),
      on: requests.on.bind(requests),
      start() {},
    },
    host,
  )
  const client = transport({
    postMessage: (value) => requests.emit("message", { data: value }),
    on: replies.on.bind(replies),
    start() {},
  })
  const call = (run: string, action: string) =>
    client.request("call", { run, name: "dock_node_wait", args: { action }, userMessage: "original" })
  try {
    await waitForKnowledge(host)
    expect(await client.request("acquire", { run: "one", session: "chat" })).toEqual({ generation: 1 })
    await prepareRun(client, "one")
    expect(await call("one", "uncertain")).toEqual({ action: "uncertain" })
    await client.request("release", { run: "one" })
    expect(await client.request("acquire", { run: "two", session: "chat" })).toEqual({ generation: 1 })
    await prepareRun(client, "two")
    expect(await call("two", "finish")).toEqual({ action: "finish" })
    const chat = createHash("sha256").update("chat").digest("hex")
    const session = (await readFile(launches, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { pid: number; chat: string })
      .filter((item) => item.chat === chat)
    expect(session).toHaveLength(2)
    expect(session[0]?.pid).not.toBe(session[1]?.pid)
  } finally {
    client.close()
    await port.close()
    await host.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 15000)

test("the next turn keeps a runtime that still has active work", async () => {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const directory = await mkdtemp(join(tmpdir(), "loginom-advisory-active-runtime-"))
  const resources = join(directory, "resources")
  const launches = join(directory, "launches.jsonl")
  await mkdir(join(resources, "runtime/src"), { recursive: true })
  await stageKnowledgeFixture(resources)
  await mkdir(join(resources, "bin"))
  await symlink(node, join(resources, "bin/node"))
  await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
  await Bun.write(
    join(resources, "runtime/src/managed-entry.mjs"),
    `
    import { appendFileSync } from 'node:fs';
    process.on('message', m => {
      if (m.operation === 'start') {
        appendFileSync(${JSON.stringify(launches)}, JSON.stringify({ pid: process.pid, chat: m.input.chat }) + '\\n');
        process.send({id:m.id,result:{protocol:1,generation:m.input.generation,chat:m.input.chat,ready:true}});
        return;
      }
      if (m.operation === 'close') process.send({id:m.id,result:{closed:true}},()=>process.disconnect());
      if (m.operation === 'list') process.send({id:m.id,result:{prepared:true,tools:['dock_node_wait','dock_action_describe'].map(name=>({name,inputSchema:{type:'object'}}))}});
      if (m.operation === 'call' && m.input.name === 'dock_prepare') { process.send({id:m.id,result:{result:{},recoveryPending:false,activeWork:false}}); return; }
      if (m.operation !== 'call') return;
      const action = m.input.arguments.action;
      const active = action === 'pending';
      process.send({id:m.id,result:{result:{action},recoveryPending:active,activeWork:active}});
    });
  `,
  )
  const root = join(directory, "profile")
  const store = connectionStore(join(root, "connection"), credentials("linux"))
  await store.stage({
    generation: 1,
    revision: 1,
    url: "http://example.test",
    username: "user",
    apiKey: "fixture",
    password: "",
  })
  await store.activate(1)
  const host = await createLoginomHost({ root, resources, codec: credentials("linux"), environment: {} })
  const requests = new EventEmitter()
  const replies = new EventEmitter()
  const port = loginomHostPort(
    {
      postMessage: (value) => replies.emit("message", { data: value }),
      on: requests.on.bind(requests),
      start() {},
    },
    host,
  )
  const client = transport({
    postMessage: (value) => requests.emit("message", { data: value }),
    on: replies.on.bind(replies),
    start() {},
  })
  const call = (run: string, action: string) =>
    client.request("call", { run, name: "dock_node_wait", args: { action }, userMessage: "original" })
  try {
    await waitForKnowledge(host)
    expect(await client.request("acquire", { run: "one", session: "chat" })).toEqual({ generation: 1 })
    await prepareRun(client, "one")
    expect(await call("one", "pending")).toEqual({ action: "pending" })
    await client.request("release", { run: "one" })
    expect(await client.request("acquire", { run: "two", session: "chat" })).toEqual({ generation: 1 })
    await prepareRun(client, "two")
    expect(await call("two", "finish")).toEqual({ action: "finish" })
    const chat = createHash("sha256").update("chat").digest("hex")
    const session = (await readFile(launches, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { pid: number; chat: string })
      .filter((item) => item.chat === chat)
    expect(session).toHaveLength(1)
  } finally {
    client.close()
    await port.close()
    await host.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 15000)

test("Help and diagnostics never use a browser runtime, including after chat preparation", async () => {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const directory = await mkdtemp(join(tmpdir(), "loginom-readiness-tools-"))
  const resources = join(directory, "resources")
  const launches = join(directory, "launches.jsonl")
  const calls = join(directory, "calls.jsonl")
  await mkdir(join(resources, "runtime/src"), { recursive: true })
  await stageKnowledgeFixture(resources)
  await mkdir(join(resources, "bin"))
  await symlink(node, join(resources, "bin/node"))
  await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
  await Bun.write(
    join(resources, "runtime/src/managed-entry.mjs"),
    `
    import { appendFileSync } from 'node:fs';
    let chat;
    process.on('message', m => {
      if (m.operation === 'start') {
        chat = m.input.chat;
        appendFileSync(${JSON.stringify(launches)}, JSON.stringify({ pid: process.pid, chat }) + '\\n');
        process.send({id:m.id,result:{protocol:1,generation:m.input.generation,chat,ready:true}});
        return;
      }
      if (m.operation === 'close') process.send({id:m.id,result:{closed:true}},()=>process.disconnect());
      if (m.operation === 'interrupt') {
        appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ chat, name: 'interrupt' }) + '\\n');
        process.send({id:m.id,result:true});
        return;
      }
      if (m.operation === 'list') process.send({id:m.id,result:{prepared:true,tools:['dock_node_wait','dock_action_describe'].map(name=>({name,inputSchema:{type:'object'}}))}});
      if (m.operation !== 'call') return;
      appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ chat, name: m.input.name }) + '\\n');
      process.send({id:m.id,result:{result:{name:m.input.name},recoveryPending:false,activeWork:false}});
    });
  `,
  )
  const root = join(directory, "profile")
  const store = connectionStore(join(root, "connection"), credentials("linux"))
  await store.stage({
    generation: 1,
    revision: 1,
    url: "http://example.test",
    username: "user",
    apiKey: "fixture",
    password: "",
  })
  await store.activate(1)
  const host = await createLoginomHost({ root, resources, codec: credentials("linux"), environment: {} })
  const requests = new EventEmitter()
  const replies = new EventEmitter()
  const port = loginomHostPort(
    {
      postMessage: (value) => replies.emit("message", { data: value }),
      on: requests.on.bind(requests),
      start() {},
    },
    host,
  )
  const client = transport({
    postMessage: (value) => requests.emit("message", { data: value }),
    on: replies.on.bind(replies),
    start() {},
  })
  const call = (name: string) => client.request("call", { run: "one", name, args: {}, userMessage: "original" })
  const chatStarts = async () => {
    const chat = createHash("sha256").update("chat").digest("hex")
    return (
      await readFile(launches, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return ""
        throw error
      })
    )
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { pid: number; chat: string })
      .filter((item) => item.chat === chat)
  }
  try {
    await waitForKnowledge(host)
    expect(await client.request("acquire", { run: "one", session: "chat" })).toEqual({ generation: 1 })
    expect(await call("find")).toEqual({ name: "find" })
    expect(await call("dock_diagnostics")).toMatchObject({ structuredContent: { generation: 1, state: "ready" } })
    expect(await client.request("interrupt", { run: "one" })).toBe(true)
    expect(await chatStarts()).toEqual([])
    for (const method of ["dashboardRead", "dashboardPublish"])
      await expect(client.request(method, { run: "one" })).rejects.toThrow("LOGINOM_SCOPE_DENIED")
    expect(await chatStarts()).toEqual([])
    await client.request("scope", {
      run: "one",
      mode: "bind",
      scope: { taskMessageID: "msg_original", profile: "loginom-automation" },
    })
    expect(await call("dock_prepare")).toEqual({ name: "dock_prepare" })
    const opened = await chatStarts()
    expect(opened).toHaveLength(1)
    await client.request("tools", { run: "one" })
    expect(await call("dock_action_describe")).toEqual({ name: "dock_action_describe" })
    expect(await call("find")).toEqual({ name: "find" })
    expect(await call("dock_diagnostics")).toMatchObject({ structuredContent: { generation: 1, state: "ready" } })
    expect(await chatStarts()).toEqual(opened)
    const chat = createHash("sha256").update("chat").digest("hex")
    expect(
      (await readFile(calls, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { chat: string; name: string }),
    ).toEqual([
      { chat, name: "dock_prepare" },
      { chat, name: "dock_action_describe" },
    ])
  } finally {
    client.close()
    await port.close()
    await host.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 15000)

test.each([
  ["publish", "disconnect", "DASHBOARD_WRITE_UNKNOWN"],
  ["publish", "malformed", "DASHBOARD_WRITE_UNKNOWN"],
  ["publish", "DASHBOARD_ACCESS_DENIED", "DASHBOARD_ACCESS_DENIED"],
  ["publish", "DASHBOARD_VERSION_EXISTS", "DASHBOARD_VERSION_EXISTS"],
  ["publish", "LOGINOM_RUNTIME_CLEANUP_FAILED", "LOGINOM_RUNTIME_CLEANUP_FAILED"],
  ["publish", "LOGINOM_HOST_CLEANUP_FAILED", "LOGINOM_HOST_CLEANUP_FAILED"],
  ["delete", "disconnect", "DASHBOARD_DELETE_UNKNOWN"],
  ["delete", "malformed", "DASHBOARD_DELETE_UNKNOWN"],
  ["delete", "DASHBOARD_ACCESS_DENIED", "DASHBOARD_ACCESS_DENIED"],
])("acquired dashboard %s classifies %s without replay", async (operation, outcome, expected) => {
  const replies = new EventEmitter()
  const calls: string[] = []
  const method = operation === "delete" ? "dashboardDelete" : "dashboardPublish"
  const malformed = operation === "delete" ? { status: "empty", confirmedRemoved: 1 } : { status: "written" }
  LoginomHost.connect({
    postMessage(value) {
      const message = value as { id: string; method: string }
      calls.push(message.method)
      if (message.method === method && outcome === "disconnect") {
        replies.emit("close")
        return
      }
      replies.emit("message", { data: {
        id: message.id,
        ...(message.method === "acquire" ? { result: { generation: 1 } } : outcome === "malformed" ? { result: malformed } : { error: outcome }),
      } })
    },
    on: replies.on.bind(replies),
    onClose: listener => { replies.on("close", listener) },
    start() {},
  })
  try {
    const run = await LoginomHost.acquire("dashboard-uncertain")
    if (!run) throw Error("No run")
    const input = { origin: "http://example.test", binding: { packagePath: "/user/example.lgp", workflowGuid: "11111111-1111-4111-8111-111111111111", nodeGuid: "22222222-2222-4222-8222-222222222222" } }
    const request = (signal?: AbortSignal) => operation === "delete"
      ? run.dashboardDelete({ ...input, generation: 1, expected: [] }, signal)
      : run.dashboardPublish({ ...input, content: "{}", expected: null }, signal)
    await expect(request(AbortSignal.abort())).rejects.toThrow("DASHBOARD_CANCELLED")
    expect(calls).toEqual(["acquire"])
    await expect(request()).rejects.toThrow(expected)
    expect(calls).toEqual(["acquire", method])
  } finally { LoginomHost.disconnect() }
})
