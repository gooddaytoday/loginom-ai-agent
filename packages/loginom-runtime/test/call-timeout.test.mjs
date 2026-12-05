import test from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { linkPage, runtime } from "../client/test/support/executor-fixture.mjs"
import { runtimeCallTimeout } from "../src/call-timeout.mjs"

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

for (const action_key of ["package.save_as", "package.save_checkpoint"]) {
  test(`${action_key} returns a receipt for a Save confirmed after 110 seconds`, { timeout: 5000 }, async (t) => {
    const page = linkPage()
    const saveStarted = Promise.withResolvers()
    const click = page.click.bind(page)
    const delay = 110_000
    let submissions = 0
    page.click = async (item) => {
      if (item.symbol === "file_dialog.confirm" && page.dialog === "save") {
        submissions++
        const complete = new Promise((resolve) => setTimeout(resolve, delay))
        saveStarted.resolve()
        await complete
        page.clock += delay
      }
      await click(item)
    }
    const engine = runtime(page)
    const client = new Client({ name: "save-owner", version: "1" })
    const server = new Server({ name: "save-runtime", version: "1" }, { capabilities: { tools: {} } })
    server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
      const { action_key, parameters, operation_id: operationId } = params.arguments
      const receipt = params.name === "dock_action_run"
        ? await engine.run(action_key, parameters, { operationId, signal })
        : await engine.inspect({ operationId, signal })
      return { content: [{ type: "text", text: JSON.stringify(receipt) }] }
    })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    t.after(async () => { await client.close(); await server.close() })
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] })
    const call = (name, args) => client.callTool({ name, arguments: args }, undefined,
      { timeout: runtimeCallTimeout(name, args) })
    const operation_id = "slow-save"
    const path = "/user/data/packages/slow-save.lgp"
    const response = call("dock_action_run", { action_key, operation_id, parameters: { path, conflict_policy: "fail" } })
      .then(reply => ({ reply }), error => ({ error: error.message }))
    await Promise.race([saveStarted.promise, response])
    t.mock.timers.tick(delay)
    const { reply, error } = await response
    assert.equal(error, undefined)
    const receipt = JSON.parse(reply.content[0].text)
    assert.equal(receipt.status, "SUCCEEDED", JSON.stringify(receipt))
    assert.equal(receipt.operation_id, operation_id)
    assert.equal(receipt.output.package_ref.path, path)

    const inspected = await call("dock_operation_inspect", { operation_id })
    const { output } = JSON.parse(inspected.content[0].text)
    assert.equal(output.state, "resolved")
    assert.equal(output.cleanup_confirmed, true)
    assert.deepEqual(output.outcome, receipt)
    assert.equal(submissions, 1)
  })
}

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
