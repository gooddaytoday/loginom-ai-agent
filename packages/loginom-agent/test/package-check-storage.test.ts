import { expect, test } from "bun:test"
import { Schema } from "effect"
import { Agent } from "@opencode/schema/agent"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Tool } from "@opencode/schema/tool"
import { CheckedPlan, CheckReport, checkToolName } from "@loginom-ai-agent/loginom-host/package-check-rpc"
import { savedPackageSchema } from "@loginom-ai-agent/loginom-host/package-schema"
import { salesCheckNodes, savedCheckFixture } from "../../loginom-host/test/package-check.fixture"
import { checkedImprovementGuidance, checkKey, clearPackageCheck, improvementKey, packageCheck, verifyPlannedCall } from "../src/package-check"

test("the checker separates supported fixes from optional advice and questions", () => {
  const tool = packageCheck({ storage: { get: async () => undefined, set: async () => {} } }, async () => undefined)

  expect(tool.description).toContain("Distinguish confirmed defects from optional advice and questions to verify.")
})

test("only the checked improvement turn receives the instructions to verify before copying", async () => {
  const binding = {
    path: "/fixture/sales.lgp",
    generation: 1,
    connection: "1".repeat(64),
    sha256: "2".repeat(64),
  }
  const records = new Map([[improvementKey("sales", "improve"), binding]])
  const storage = { get: async (key: string) => records.get(key) }
  const guidance = await checkedImprovementGuidance(storage, "sales", "improve")
  expect(guidance).toContain("Use the capabilities available in this session")
  expect(guidance).toContain("inspect the checked source without changing or executing it")
  expect(guidance).toContain("If none qualify, explain what still needs verification and finish without creating a copy")
  expect(await checkedImprovementGuidance(storage, "sales", "review")).toBeUndefined()
  expect(await checkedImprovementGuidance(storage, "other", "improve")).toBeUndefined()
  expect(await checkedImprovementGuidance({ get: async () => ({ path: binding.path }) }, "sales", "improve")).toBeUndefined()
})

test("deleting a conversation clears its check and every page of improvement bindings", async () => {
  const snapshot = checkKey("sales")
  const first = improvementKey("sales", "first")
  const second = improvementKey("sales", "second")
  const neighbor = improvementKey("sales-next", "first")
  const otherSnapshot = checkKey("sales-next")
  const records = new Map([
    [snapshot, true],
    [first, true],
    [second, true],
    [neighbor, true],
    [otherSnapshot, true],
  ])

  await clearPackageCheck({
    scan: async ({ prefix, after }) => {
      const remaining = [...records].filter(([key]) => key.startsWith(prefix) && (after === undefined || key > after)).sort()
      const [entry] = remaining.map(([key, value]) => ({ key, value }))
      return { entries: entry ? [entry] : [], next: remaining.length > 1 ? entry?.key : undefined }
    },
    remove: async (key) => { records.delete(key) },
  }, "sales")

  expect([...records.keys()]).toEqual([neighbor, otherSnapshot])
})

test("checked edits bind the exact target, caption and finish without narrowing ordinary chat", async () => {
  const edit = { mode: "rename_only", nodeGuid: "34797285-749b-48cc-b365-e237427a1120", nodeType: "transform.sorting", before: "Order", label: "Sorted rows" }
  const plan = { path: "/fixture/sales.lgp", sha256: "1".repeat(64), connection: "2".repeat(64), generation: 1, edits: [edit] }
  const target = { kind: "existing", ref: { node_id: edit.nodeGuid }, type: edit.nodeType, label: edit.label }
  const args = { target, mode: edit.mode, finish: "done", parameters: {} }
  expect(() => verifyPlannedCall(plan, "dock_node_apply", args)).not.toThrow()
  for (const patch of [{ mode: "keys" }, { finish: "execute" }, { target: { ...target, label: "Something else" } },
    { target: { ...target, ref: { node_id: "foreign" } } }]) {
    expect(() => verifyPlannedCall(plan, "dock_node_apply", { ...args, ...patch })).toThrow("OUTSIDE_PLAN")
    expect(() => verifyPlannedCall(undefined, "dock_node_apply", { ...args, ...patch })).not.toThrow()
  }
  expect(() => verifyPlannedCall(plan, "dock_node_delete", args)).toThrow("OUTSIDE_PLAN")
  const guidance = await checkedImprovementGuidance({ get: async () => plan }, "sales", "edit")
  expect(guidance).toContain(JSON.stringify([edit]))
  expect(guidance).toContain("Report persistence only if verified")
})

test("a checked settings change requires the displayed parameters without unrelated graph edits", () => {
  const parameters = { keys: [{ field: { kind: "input_field", name: "Order" }, direction: "DESC" }] }
  const edit = { mode: "keys", nodeGuid: "34797285-749b-48cc-b365-e237427a1120", nodeType: "transform.sorting", before: "Sort", description: "Reverse the order.", parameters }
  const plan = { path: "/fixture/orders.lgp", sha256: "a".repeat(64), connection: "b".repeat(64), generation: 1, edits: [edit] }
  const target = { kind: "existing", ref: { node_id: edit.nodeGuid }, type: edit.nodeType }
  const args = { target, mode: edit.mode, parameters, finish: "done", inputs: [] }
  expect(() => verifyPlannedCall(plan, "dock_node_apply", args)).not.toThrow()
  for (const patch of [{ parameters: {} }, { inputs: [1] }, { mappings: [1] }, { target: { ...target, label: "Another change" } }])
    expect(() => verifyPlannedCall(plan, "dock_node_apply", { ...args, ...patch })).toThrow("OUTSIDE_PLAN")
})

test("the checked report binds every eligible edit and keeps questions outside the plan", async () => {
  const signal = new AbortController().signal
  const call = {
    sessionID: Session.ID.create(), agent: Agent.ID.make("build"), messageID: SessionMessage.ID.create(),
    id: Tool.CallID.make("call_review"), progress: async () => {}, signal,
  }
  const path = "/fixture/branches.lgp"
  const records = new Map<string, Schema.Json>()
  records.set(checkKey(call.sessionID), {
    source: "loginom", sourcePath: path, name: "branches.lgp",
    checkedSource: { path, generation: 1, sha256: "a".repeat(64), connection: "b".repeat(64) },
    snapshot: await savedPackageSchema("branches.lgp", await savedCheckFixture(), signal),
  })
  const tool = packageCheck({ storage: { get: async (key) => records.get(key), set: async (key, value) => { records.set(key, value) } } },
    async () => ({ steering: false, inherited: false, tools: [{ name: checkToolName, input: { operation: "read" } }] }))
  const changes = [{ id: salesCheckNodes.city, label: "City totals" }, { id: salesCheckNodes.region, label: "Region totals" }]
  const question = { observation: "Both branches filter by date", suggestion: "Confirm the intended time window",
    nodeGuids: [salesCheckNodes.cityFilter, salesCheckNodes.regionFilter], question: "Which dates should each branch cover?" }
  const { metadata } = await tool.execute({ operation: "report", findings: [
    ...changes.map(({ id, label }) => ({ observation: "The branch aggregates revenue", suggestion: label,
      nodeGuids: [id], edit: { mode: "rename_only" as const, label } })),
    question,
  ] }, call)
  const report = Schema.decodeUnknownSync(CheckReport)(metadata?.packageCheck)
  expect(report.findings.map((finding) => finding.edit && finding.edit.mode !== "branch" ? finding.edit.nodeGuid : finding.question)).toEqual([
    salesCheckNodes.city, salesCheckNodes.region, question.question,
  ])
  const plan = Schema.decodeUnknownSync(CheckedPlan)(records.get(improvementKey(call.sessionID, "report:" + report.planID)))
  const renames = plan.edits.filter((edit) => edit.mode === "rename_only")
  expect(renames.map((edit) => edit.nodeGuid)).toEqual(changes.map((change) => change.id))
  for (const edit of renames) {
    expect(() => verifyPlannedCall(plan, "dock_node_apply", {
      mode: edit.mode, finish: "done", inputs: [], parameters: {},
      target: { kind: "existing", ref: { node_id: edit.nodeGuid }, type: edit.nodeType, label: edit.label },
    })).not.toThrow()
  }
  await expect(tool.execute({ operation: "report", findings: [{ ...question, edit: { mode: "rename_only", label: "Changed" } }] }, call))
    .rejects.toThrow("resolve the question")
})

test("the wizard grants a trial on the selected checked source, once per output for that turn", async () => {
  const signal = new AbortController().signal
  const user = { id: SessionMessage.ID.create() }
  const call = { sessionID: Session.ID.create(), messageID: SessionMessage.ID.create(), agent: Agent.ID.make("build"),
    id: Tool.CallID.make("call_trial"), signal, progress: async () => {} }
  const records = new Map<string, Schema.Json>()
  const path = "/fixture/review.lgp"
  const source = { path, generation: 2, sha256: "a".repeat(64), connection: "b".repeat(64) }
  const stored = { name: "review.lgp", source: "loginom", sourcePath: path, checkedSource: source,
    snapshot: await savedPackageSchema("review.lgp", await savedCheckFixture(), signal) }
  const key = checkKey(call.sessionID)
  const tools = [{ name: checkToolName, input: { operation: "read" } }]
  const calls: string[] = []
  const check = packageCheck({ storage: { get: async (key) => records.get(key),
    set: async (key, value) => { records.set(key, value) } } }, async () => ({ user, tools, steering: false, inherited: false }),
    async (checked, node) => {
      expect(checked).toEqual(source)
      calls.push(node)
      return { status: "completed", copyPath: "/fixture/copy.lgp", nodeGuid: node, executionID: "calculation-1", rowCount: 0, columns: [] }
    })
  const trial = { operation: "trial" as const, nodeGuid: salesCheckNodes.city }
  records.set(key, stored)
  await expect(check.execute(trial, call)).rejects.toThrow("NOT_GRANTED")
  records.set(key, { ...stored, trial: true })
  await expect(check.execute({ ...trial, nodeGuid: "foreign" }, call)).rejects.toThrow("INVALID_EVIDENCE")
  const second = { ...trial, nodeGuid: salesCheckNodes.region }
  const [result, duplicate, branch] = await Promise.all([trial, trial, second].map((input) => check.execute(input, call)))
  expect(duplicate).toEqual(result)
  expect(JSON.parse(String(branch.content)).nodeGuid).toBe(second.nodeGuid)
  expect(JSON.parse(String(result.content))).toMatchObject({ status: "completed", rowCount: 0 })
  expect(await check.execute(trial, call)).toEqual(result)
  expect(calls).toEqual([salesCheckNodes.city, salesCheckNodes.region])
  tools.push({ name: checkToolName, input: trial }, { name: checkToolName, input: second })
  const report = await check.execute({ operation: "report", findings: [] }, call)
  expect(Schema.decodeUnknownSync(CheckReport)(report.metadata?.packageCheck).trials).toHaveLength(2)
})
