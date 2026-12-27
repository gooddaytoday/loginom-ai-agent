import test from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { runtimeCallTimeout } from "../src/call-timeout.mjs"
import { STUDIO_OPS } from "../client/lib/studio-ops/registry.mjs"

const require = createRequire(new URL("../client/package.json", import.meta.url))
const { Client } = require("@modelcontextprotocol/sdk/client/index.js")
const { Server } = require("@modelcontextprotocol/sdk/server/index.js")
const { InMemoryTransport } = require("@modelcontextprotocol/sdk/inMemory.js")
const { CallToolRequestSchema } = require("@modelcontextprotocol/sdk/types.js")

test("synchronous source/context transport covers owned default reads and cleanup", () => {
  assert.equal(runtimeCallTimeout("dock_node_read", { kind: "source" }), 315_000)
  assert.equal(runtimeCallTimeout("dock_node_read", { kind: "context" }), 615_000)
  for (const budget_ms of [1, 110_000, 600_000, 1_800_000]) {
    assert.equal(runtimeCallTimeout("dock_node_read", { kind: "source", budget_ms }), budget_ms + 15_000)
  }
})

test("cursor continuations have a finite allowance while the reader owns the original deadline", () => {
  for (const kind of ["source", "context"]) {
    assert.equal(runtimeCallTimeout("dock_node_read", { kind, cursor: "owned-cursor" }), 1_815_000)
  }
})

test("invalid budgets cannot turn private timeouts into an unbounded wait", () => {
  for (const budget_ms of [0, -1, 1_800_001, 1.5, Infinity, NaN, "1800000", null]) {
    assert.equal(runtimeCallTimeout("dock_node_read", { kind: "source", budget_ms }), 315_000)
  }
  for (const args of [undefined, null, {}, { kind: "outputs" }, { kind: "status", budget_ms: 1_800_000 }]) {
    assert.equal(runtimeCallTimeout("dock_node_read", args), 105_000)
  }
  assert.equal(runtimeCallTimeout("dock_node_wait", { kind: "source", budget_ms: 1_800_000 }), 105_000)
})

test("browser recovery control covers handoff and composed verification; its browser actions keep the default", () => {
  assert.equal(runtimeCallTimeout("dock_browser_recovery", { action: "finish" }), 300_000)
  assert.equal(runtimeCallTimeout("browser_click", { target: "e1" }), 105_000)
})

for (const [elapsed, workspace] of [
  [115_000, { status: "READY", created_draft: true }],
  [120_000, { status: "NOT_READY", reason: "DEADLINE", verification_required: true }],
  [139_000, { status: "READY", created_draft: true, browser_geometry: { verified: true } }],
  [115_000, { status: "NOT_READY", reason: "PREPARATION_INTERRUPTED", effect_possible: true,
    verification_required: true }],
]) {
  test(`prepare transport delivers its bounded workspace/geometry reply at ${elapsed} ms without replay`, async (t) => {
    const client = new Client({ name: "prepare-owner", version: "1" })
    const server = new Server({ name: "prepare-runtime", version: "1" }, { capabilities: { tools: {} } })
    const pending = Promise.withResolvers()
    let calls = 0
    server.setRequestHandler(CallToolRequestSchema, async () => {
      calls++
      return pending.promise
    })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    t.after(async () => { await client.close(); await server.close() })
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] })
    const response = client.callTool({ name: "dock_prepare", arguments: { intent: "new_draft" } }, undefined,
      { timeout: runtimeCallTimeout("dock_prepare", { intent: "new_draft" }) })
      .then(value => ({ value }), error => ({ error: error.message }))
    // Drain in-memory admission before advancing only this test's transport clock.
    for (let n = 0; n < 10; n++) await Promise.resolve()
    assert.equal(calls, 1)
    t.mock.timers.tick(elapsed)
    pending.resolve({ content: [{ type: "text", text: JSON.stringify(workspace) }] })
    const outcome = await response
    assert.equal(outcome.error, undefined, "the transport must not preempt the original bounded prepare")
    assert.deepEqual(JSON.parse(outcome.value.content[0].text), workspace)
    assert.equal(calls, 1, "an expired/unknown request must never be retried")
  })
}

test("prepare IPC expiry remains uncertain and never repeats the call", async (t) => {
  const client = new Client({ name: "prepare-owner", version: "1" })
  const server = new Server({ name: "prepare-runtime", version: "1" }, { capabilities: { tools: {} } })
  const pending = Promise.withResolvers()
  let calls = 0
  server.setRequestHandler(CallToolRequestSchema, () => { calls++; return pending.promise })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  t.after(async () => { pending.resolve({ content: [] }); await client.close(); await server.close() })
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] })
  const response = client.callTool({ name: "dock_prepare", arguments: { intent: "new_draft" } }, undefined,
    { timeout: runtimeCallTimeout("dock_prepare", {}) }).then(value => ({ value }), error => ({ error: error.message }))
  for (let n = 0; n < 10; n++) await Promise.resolve()
  t.mock.timers.tick(155_000)
  assert.match((await response).error, /Request timed out/)
  assert.equal(calls, 1)
})

test("Studio operations above 90 s get operation timeout plus reply margin while short ops stay at 105 s", () => {
  const longOps = STUDIO_OPS.filter(op => op.action.timeout_ms > 90_000)
  assert.ok(longOps.length >= 11, `expected at least 11 long Studio ops, got ${longOps.length}`)
  for (const op of STUDIO_OPS) {
    const expected = op.action.timeout_ms > 90_000 ? op.action.timeout_ms + 15_000 : 105_000
    assert.equal(runtimeCallTimeout(op.tool.name, {}), expected, op.tool.name)
  }
})

test("explicit operation timeout extends outer limit only for valid bounded durations", () => {
  assert.equal(runtimeCallTimeout("dock_custom_op", {}, 120_000), 135_000)
  assert.equal(runtimeCallTimeout("dock_custom_op", {}, 100_000), 115_000)
  assert.equal(runtimeCallTimeout("dock_custom_op", {}, 30_000), 105_000)
  for (const operationTimeoutMs of [0, -1, 300_001, 1.5, Infinity, NaN, "120000", null]) {
    assert.equal(runtimeCallTimeout("dock_custom_op", {}, operationTimeoutMs), 105_000, String(operationTimeoutMs))
  }
  assert.equal(runtimeCallTimeout("dock_visualizer_table", {}, "120000"), 135_000)
})

for (const elapsed of [104_000, 110_000, 126_000]) {
  test(`dock_visualizer_table delivers its bounded reply at ${elapsed} ms without replay`, async (t) => {
    const client = new Client({ name: "table-owner", version: "1" })
    const server = new Server({ name: "table-runtime", version: "1" }, { capabilities: { tools: {} } })
    const pending = Promise.withResolvers()
    let calls = 0
    server.setRequestHandler(CallToolRequestSchema, async () => {
      calls++
      return pending.promise
    })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    t.after(async () => { await client.close(); await server.close() })
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] })
    const response = client.callTool({ name: "dock_visualizer_table", arguments: {} }, undefined,
      { timeout: runtimeCallTimeout("dock_visualizer_table", {}) })
      .then(value => ({ value }), error => ({ error: error.message }))
    for (let n = 0; n < 10; n++) await Promise.resolve()
    assert.equal(calls, 1)
    t.mock.timers.tick(elapsed)
    pending.resolve({ content: [{ type: "text", text: JSON.stringify({ status: "SUCCEEDED", cleanup_complete: true }) }] })
    const outcome = await response
    assert.equal(outcome.error, undefined)
    assert.deepEqual(JSON.parse(outcome.value.content[0].text), { status: "SUCCEEDED", cleanup_complete: true })
    assert.equal(calls, 1)
  })
}

test("dock_visualizer_table expires at 135 s while short dock_storage_browse expires at 105 s", async (t) => {
  const runCase = async (name, deliverAt, shouldTimeout, expireAt) => {
    const client = new Client({ name: "op-owner", version: "1" })
    const server = new Server({ name: "op-runtime", version: "1" }, { capabilities: { tools: {} } })
    const pending = Promise.withResolvers()
    let calls = 0
    server.setRequestHandler(CallToolRequestSchema, async () => {
      calls++
      return pending.promise
    })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    try {
      t.mock.timers.enable({ apis: ["setTimeout", "Date"] })
      const response = client.callTool({ name, arguments: {} }, undefined,
        { timeout: runtimeCallTimeout(name, {}) })
        .then(value => ({ value }), error => ({ error: error.message }))
      for (let n = 0; n < 10; n++) await Promise.resolve()
      if (shouldTimeout) {
        t.mock.timers.tick(expireAt)
        const outcome = await response
        assert.match(outcome.error, /Request timed out/)
        pending.resolve({ content: [] })
      } else {
        t.mock.timers.tick(deliverAt)
        pending.resolve({ content: [{ type: "text", text: JSON.stringify({ status: "SUCCEEDED" }) }] })
        const outcome = await response
        assert.equal(outcome.error, undefined)
      }
      assert.equal(calls, 1)
    } finally {
      t.mock.timers.reset()
      await client.close()
      await server.close()
    }
  }
  await runCase("dock_visualizer_table", 0, true, 135_000)
  await runCase("dock_storage_browse", 104_000, false, 0)
  await runCase("dock_storage_browse", 0, true, 105_000)
})
