import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { EventEmitter } from "node:events"
import { mkdir, mkdtemp, readFile, readdir, rm, symlink } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { createLoginomHost } from "../src/host"
import { loginomHostPort } from "../src/host-port"
import { transport } from "../src/transport"
import { connectionStore } from "../src/connection/connection-store"
import { credentials } from "../src/connection/credentials"
import { stageKnowledgeFixture, waitForKnowledge } from "./fixtures/knowledge"

test.each([undefined, false, true])(
  "browser recovery tools follow only the private launch capability: %p",
  async (capability) => {
    const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
    if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
    const directory = await mkdtemp(join(tmpdir(), "loginom-browser-recovery-capability-"))
    const resources = join(directory, "resources")
    await mkdir(join(resources, "runtime/src"), { recursive: true })
    await stageKnowledgeFixture(resources)
    await mkdir(join(resources, "bin"))
    await symlink(node, join(resources, "bin/node"))
    await Bun.write(join(resources, "resource-manifest.json"), JSON.stringify({ endpoint: "http://example.test" }))
    // The controlled runtime always lists recovery tools, so the host gate alone decides.
    await Bun.write(
      join(resources, "runtime/src/managed-entry.mjs"),
      `
      import { appendFileSync } from 'node:fs';
      process.on('message', m => {
        if (m.operation === 'start') {
          appendFileSync(${JSON.stringify(join(directory, "starts.jsonl"))},
            JSON.stringify({ chat: m.input.chat, browserRecovery: m.input.browserRecovery ?? null }) + '\\n');
          process.send({id:m.id,result:{protocol:1,generation:m.input.generation,chat:m.input.chat,ready:true}});
        }
        if (m.operation === 'run-released') {
          appendFileSync(${JSON.stringify(join(directory, "released"))}, 'notified\\n');
          process.send({id:m.id,result:{released:false}});
        }
        if (m.operation === 'close') process.send({id:m.id,result:{closed:true}},()=>process.disconnect());
        if (m.operation === 'list') process.send({id:m.id,result:{prepared:true,
          tools:['dock_node_wait','dock_browser_recovery','browser_click'].map(name=>({name,inputSchema:{type:'object'}}))}});
        if (m.operation === 'call') process.send({id:m.id,result:{result:{name:m.input.name},recoveryPending:false,activeWork:false}});
      });
    `,
    )
    const root = join(directory, "profile")
    const store = connectionStore(join(root, "connection"), credentials("linux"))
    await store.stage({ generation: 1, revision: 1, url: "http://example.test", username: "user", apiKey: "fixture", password: "" })
    await store.activate(1)
    const host = await createLoginomHost({
      root,
      resources,
      codec: credentials("linux"),
      environment: { LOGINOM_AI_AGENT_BROWSER_RECOVERY: "1" },
      browserRecovery: capability,
    })
    const requests = new EventEmitter()
    const replies = new EventEmitter()
    loginomHostPort(
      { postMessage: (value) => replies.emit("message", { data: value }), on: requests.on.bind(requests), start() {} },
      host,
    )
    const client = transport({
      postMessage: (value) => requests.emit("message", { data: value }),
      on: replies.on.bind(replies),
      start() {},
    })
    try {
      await waitForKnowledge(host)
      expect(await client.request("acquire", { run: "one", session: "chat" })).toEqual({ generation: 1 })
      await client.request("scope", {
        run: "one",
        mode: "bind",
        scope: { taskMessageID: "msg_original", profile: "loginom-automation" },
      })
      const beforePrepare = (await client.request("tools", { run: "one" })) as { tools: { name: string }[] }
      const dock = beforePrepare.tools.filter((tool) => tool.name.startsWith("dock_"))
      expect(Buffer.byteLength(JSON.stringify({ tools: dock }), "utf8")).toBeLessThanOrEqual(6_000)
      const bootstrapNames = beforePrepare.tools.map((tool) => tool.name)
      expect(bootstrapNames.includes("dock_browser_recovery")).toBe(capability === true)
      expect(bootstrapNames).not.toContain("browser_click")
      const earlyRecovery = client.request("call", {
        run: "one",
        name: "dock_browser_recovery",
        args: { action: "start", operation_id: "op" },
        userMessage: "msg_original",
      })
      if (capability === true)
        await expect(earlyRecovery).resolves.toMatchObject({
          structuredContent: { code: "NOT_PREPARED", next_step: "dock_prepare" },
        })
      if (capability !== true) await expect(earlyRecovery).rejects.toThrow("LOGINOM_SCOPE_DENIED")
      await client.request("call", { run: "one", name: "dock_prepare", args: {}, userMessage: "msg_original" })
      const listed = (await client.request("tools", { run: "one" })) as { tools: { name: string }[] }
      const names = listed.tools.map((tool) => tool.name)
      expect(names).toContain("dock_node_wait")
      expect(names.includes("dock_browser_recovery")).toBe(capability === true)
      expect(names.includes("browser_click")).toBe(capability === true)
      const call = client.request("call", { run: "one", name: "browser_click", args: {}, userMessage: "msg_original" })
      if (capability === true) expect(await call).toEqual({ name: "browser_click" })
      if (capability !== true) await expect(call).rejects.toThrow("LOGINOM_SCOPE_DENIED")
      await client.request("release", { run: "one" })
      expect(await Bun.file(join(directory, "released")).exists()).toBe(capability === true)
    } finally {
      await host.close()
      const starts = (await readFile(join(directory, "starts.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
      // An environment variable never enables the capability.
      expect(starts.filter((value) => value.chat !== "readiness").map((value) => value.browserRecovery)).toEqual([
        capability === true,
      ])
      await rm(directory, { recursive: true, force: true })
    }
  },
  30_000,
)

test.each([
  "normal release",
  "release before recovery dispatch",
  "release before dispatched recovery takes ownership",
  "release after a task profile change",
])("an automation release notifies the existing runtime: %s", async (ending) => {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const directory = await mkdtemp(join(tmpdir(), "loginom-browser-recovery-release-"))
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
    const note = value => appendFileSync(${JSON.stringify(join(directory, "calls.jsonl"))}, JSON.stringify(value) + '\\n');
    let active = false, delayedStart, waiting;
    const respond = m => {
      const action = m.input.arguments?.action;
      if (action) active = action === 'start';
      const phase = action === 'start' ? 'browser' : action === 'stop' ? 'stopped' : undefined;
      const result = phase ? {content:[{type:'text',text:'{}'}],structuredContent:{phase,operation_id:'op-1'}}
        : {content:[{type:'text',text:'clicked'}]};
      process.send({id:m.id,result:{result,recoveryPending:active,activeWork:active}});
    };
    process.on('message', m => {
      if (m.operation === 'start') {
        note({ operation: 'start', chat: m.input.chat, generation: m.input.generation });
        process.send({id:m.id,result:{protocol:1,generation:m.input.generation,chat:m.input.chat,ready:true}});
        return;
      }
      if (m.operation === 'run-released') {
        note({ operation: 'run-released', chat: m.input && m.input.chat, generation: m.input && m.input.generation });
        process.send({id:m.id,result:{released:active}});
        active = false;
        if (delayedStart) {
          respond(delayedStart);
          delayedStart = undefined;
        }
        return;
      }
      if (m.operation === 'wait-for-recovery-start') {
        if (delayedStart) process.send({id:m.id,result:true});
        else waiting = m.id;
        return;
      }
      if (m.operation === 'is-recovery-active') return process.send({id:m.id,result:active});
      if (m.operation === 'close') process.send({id:m.id,result:{closed:true}},()=>process.disconnect());
      if (m.operation === 'list') process.send({id:m.id,result:{prepared:true,
        tools:['dock_browser_recovery','browser_click'].map(name=>({name,inputSchema:{type:'object'}}))}});
      if (m.operation !== 'call') return;
      note({ operation: 'call', name: m.input.name, arguments: m.input.arguments });
      if (m.input.arguments?.operation_id === 'delayed-start') {
        delayedStart = m;
        if (waiting) process.send({id:waiting,result:true});
        return;
      }
      respond(m);
    });
  `,
  )
  const root = join(directory, "profile")
  const store = connectionStore(join(root, "connection"), credentials("linux"))
  await store.stage({ generation: 1, revision: 1, url: "http://example.test", username: "user", apiKey: "fixture", password: "" })
  await store.activate(1)
  const host = await createLoginomHost({
    root, resources, codec: credentials("linux"), environment: {}, browserRecovery: true,
    strictRecovery: ending === "release before recovery dispatch",
  })
  const requests = new EventEmitter()
  const replies = new EventEmitter()
  const port = loginomHostPort(
    { postMessage: (value) => replies.emit("message", { data: value }), on: requests.on.bind(requests), start() {} },
    host,
  )
  const client = transport({
    postMessage: (value) => requests.emit("message", { data: value }),
    on: replies.on.bind(replies),
    start() {},
  })
  const calls = async () =>
    (await readFile(join(directory, "calls.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
  try {
    await waitForKnowledge(host)
    if (ending !== "normal release") {
      const run = "racing"
      const scope = { taskMessageID: "msg_racing", profile: "loginom-automation" }
      await client.request("acquire", { run, session: "chat" })
      await client.request("scope", { run, mode: "bind", scope })
      await client.request("call", { run, name: "dock_prepare", args: {}, userMessage: scope.taskMessageID })
      await client.request("tools", { run })

      const runtime = await host.runtime(1, createHash("sha256").update("chat").digest("hex"))
      if (ending === "release after a task profile change") {
        await client.request("call", {
          run, name: "dock_browser_recovery", args: { action: "start", operation_id: "op-1" }, userMessage: scope.taskMessageID,
        })
        expect(await runtime.request("is-recovery-active")).toBe(true)
        await client.request("scope", { run, mode: "bind", scope: { taskMessageID: "msg_next", profile: "default" } })
        await client.request("release", { run })
        expect(await runtime.request("is-recovery-active")).toBe(false)
        return
      }
      if (ending === "release before dispatched recovery takes ownership") {
        const secondNotice = Promise.withResolvers<void>()
        const finishRelease = Promise.withResolvers<void>()
        const request = runtime.request
        let notices = 0
        runtime.request = async (operation, input, timeout) => {
          const result = await request(operation, input, timeout)
          if (operation === "run-released" && ++notices === 2) {
            secondNotice.resolve()
            await finishRelease.promise
          }
          return result
        }
        const start = client.request("call", {
          run, name: "dock_browser_recovery", args: { action: "start", operation_id: "delayed-start" }, userMessage: scope.taskMessageID,
        })
        await runtime.request("wait-for-recovery-start", undefined, 1000)
        await client.request("release", { run })
        await start
        await secondNotice.promise
        try {
          await expect(client.request("acquire", { run: "next", session: "chat" })).rejects.toThrow("LOGINOM_CALL_BUSY")
        } finally {
          finishRelease.resolve()
        }
        await port.close()
        expect(await runtime.request("is-recovery-active")).toBe(false)
        return
      }
      const admitted = Promise.withResolvers<void>()
      const proceed = Promise.withResolvers<void>()
      const begin = host.journal.begin
      host.journal.begin = async (chat, generation) => {
        const id = await begin(chat, generation)
        admitted.resolve()
        await proceed.promise
        return id
      }
      const start = client.request("call", {
        run, name: "dock_browser_recovery", args: { action: "start", operation_id: "racing" }, userMessage: scope.taskMessageID,
      })
      await admitted.promise
      try {
        await client.request("release", { run })
      } finally {
        proceed.resolve()
      }
      await expect(start).rejects.toThrow("LOGINOM_HOST_REQUEST_FAILED")
      expect((await calls()).some(item => item.name === "dock_browser_recovery")).toBe(false)
      expect(await readdir(join(root, "recovery"))).toEqual([])
      expect(await client.request("acquire", { run: "next", session: "chat" })).toEqual({ generation: 1 })
      await client.request("release", { run: "next" })
      return
    }
    for (const run of ["one", "two"]) {
      await client.request("acquire", { run, session: "chat" })
      await client.request("scope", {
        run,
        mode: "bind",
        scope: { taskMessageID: "msg_" + run, profile: "loginom-automation" },
      })
      await client.request("call", { run, name: "dock_prepare", args: {}, userMessage: "msg_" + run })
      await client.request("tools", { run })
      const start = { action: "start", operation_id: "op-1" }
      await client.request("call", { run, name: "dock_browser_recovery", args: start, userMessage: "msg_" + run })
      await client.request("call", { run, name: "browser_click", args: { target: "e1" }, userMessage: "msg_" + run })
      if (run === "two")
        await client.request("call", {
          run,
          name: "dock_browser_recovery",
          args: { action: "stop", operation_id: "op-1" },
          userMessage: "msg_" + run,
        })
      await client.request("release", { run })
    }
    const noted = await calls()
    const starts = noted.filter((item) => item.operation === "start")
    const notified = noted.filter((item) => item.operation === "run-released")
    const recovery = noted
      .filter((item) => item.operation === "call" && item.name === "dock_browser_recovery")
      .map((item) => item.arguments.action)
    expect(notified).toHaveLength(2)
    for (const item of notified)
      expect(starts.some((start) => start.chat === item.chat && start.generation === item.generation)).toBe(true)
    expect(recovery).toEqual(["start", "start", "stop"])
    expect(noted.find((item) => item.operation === "call" && item.arguments?.action === "stop")?.arguments).toEqual({
      action: "stop",
      operation_id: "op-1",
    })
    await client.request("acquire", { run: "idle", session: "idle" })
    await client.request("scope", {
      run: "idle",
      mode: "bind",
      scope: { taskMessageID: "msg_idle", profile: "loginom-automation" },
    })
    await client.request("release", { run: "idle" })
    expect(await calls()).toEqual(noted)
  } finally {
    await host.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 30_000)
