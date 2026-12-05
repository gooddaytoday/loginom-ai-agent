import assert from "node:assert/strict"
import { actionReply } from "../../../loginom-runtime/client/lib/action-reply.mjs"
import { compactActionResult } from "../../../loginom-runtime/client/lib/user-results.mjs"
import { linkPage, runtime } from "../../../loginom-runtime/client/test/support/executor-fixture.mjs"

const page = linkPage()
const engine = runtime(page)
const save = (operation_id, path) => ({
  action_key: "package.save_as",
  operation_id,
  parameters: { path, conflict_policy: "fail" },
})
const first = save("save-as-first", "/user/data/packages/first.lgp")
page.onReopen = () => page.edges.push("Источник|Output_Data-0|Приёмник|Input_Data-0")
const original = await engine.run(first.action_key, first.parameters, { operationId: first.operation_id })
assert.equal(original.status, "AMBIGUOUS")
assert.equal(original.output.graph_matches, false)
assert.equal(engine.hasUnsettledWork(), true)
assert.equal((await engine.inspect({ operationId: first.operation_id })).output.state, "pending")
const observed = await engine.observe({ scope: "graph" })
assert.ok(observed.output.observation_id)
const inspect = { operation_id: first.operation_id }
const recover = {
  ...inspect,
  strategy: "abandon_operation",
  recovery_operation_id: "release-first-save",
  observation_id: observed.output.observation_id,
}
const released = await engine.recover(first.operation_id, {
  strategy: recover.strategy,
  recoveryOperationId: recover.recovery_operation_id,
  observationId: recover.observation_id,
})
assert.equal(released.output.resolution, "abandoned_after_observation")
assert.equal(released.output.original_outcome.status, "AMBIGUOUS")
const inspected = await engine.inspect({ operationId: inspect.operation_id })
assert.equal(inspected.output.state, "resolved")
assert.equal(inspected.output.cleanup_confirmed, true)
assert.equal(engine.hasUnsettledWork(), false)

page.onReopen = undefined
const next = save("save-as-next", "/user/data/packages/next.lgp")
const saved = await engine.run(next.action_key, next.parameters, { operationId: next.operation_id })
assert.equal(saved.status, "SUCCEEDED")
assert.equal(saved.output.reopened, true)
assert.equal(page.packagePath, next.parameters.path)

const tool = (name, input, receipt) => ({
  name,
  input,
  reply: actionReply(compactActionResult(receipt), { userProfile: true }),
})
console.log(
  JSON.stringify({
    original: tool("dock_action_run", first, original),
    recover: tool("dock_operation_recover", recover, released),
    inspect: tool("dock_operation_inspect", inspect, inspected),
    saved: tool("dock_action_run", next, saved),
    unsettledWork: engine.hasUnsettledWork(),
  }),
)
