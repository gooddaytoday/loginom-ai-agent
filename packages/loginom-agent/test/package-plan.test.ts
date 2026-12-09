import { expect, test } from "bun:test"
import type { CheckedPlan } from "@loginom-ai-agent/loginom-host/package-check-rpc"
import { validateActionParameters } from "../../loginom-runtime/client/lib/action-catalog.mjs"
import { nodeApiTools } from "../../loginom-runtime/client/lib/node-api.mjs"
import { createUserWorkflowBindings, userNodeTool } from "../../loginom-runtime/client/lib/user-workflow.mjs"
import { runCheckedPlan } from "../src/package-plan"

const sourcePath = "/fixture/source.lgp"
const copyPath = "/fixture/copies/source.lgp"
const documentID = "fixture-document"
const moduleID = "10000000-0000-4000-8000-000000000001"
const inputID = "10000000-0000-4000-8000-000000000002"
const sortID = "10000000-0000-4000-8000-000000000003"
const aggregateID = "10000000-0000-4000-8000-000000000004"
const metricRowsID = "10000000-0000-4000-8000-000000000005"
const alternativeID = "10000000-0000-4000-8000-000000000006"
const operationPrefix = "checked-test"

const graphWorkflow = { tab_tid: "fixture-tab", prefix: "fixture-prefix" }
const workflow = { ...graphWorkflow, workflow_id: "fixture-document-1", navigation_path: [] }
const ref = (node_id: string) => ({ document_id: documentID, workflow_id: workflow.workflow_id, node_id })
const savedInput = { kind: "existing", ref: inputID, sourceType: "imports.text", sourceLabel: "Orders", port: "data", input: 0, output: 0 } as const
const nodeApply = nodeApiTools.find((tool) => tool.name === "dock_node_apply")!
const plan: typeof CheckedPlan.Type = {
  path: sourcePath,
  sha256: "a".repeat(64),
  generation: 1,
  connection: "b".repeat(64),
  edits: [
    { mode: "rename_only", nodeGuid: sortID, nodeType: "transform.sorting", before: "Sort", label: "Orders by date" },
    {
      mode: "branch", title: "Order metrics", moduleGuid: moduleID,
      steps: [
        {
          key: "metrics", label: "Order metrics", nodeType: "variables.from_table", operation: "aggregate",
          parameters: { fields: [{ field: { kind: "input_field", name: "Quantity" }, aggregations: ["sum", "count"] }] },
          inputs: [savedInput],
        },
        {
          key: "metric_rows", label: "Metric rows", nodeType: "variables.to_table", operation: "rows", parameters: {},
          inputs: [{ kind: "step", ref: "metrics", sourceLabel: "Order metrics", sourceType: "variables.from_table", port: "variables", input: 0, output: 0 }],
        },
      ],
      verify: { step: "metric_rows", rows: 2, columns: ["Name", "DisplayName", "Value"] },
    },
    {
      mode: "branch", title: "Sorted copy of orders", moduleGuid: moduleID,
      steps: [
        {
          key: "order", label: "Sorted copy of orders", nodeType: "transform.sorting", operation: "keys",
          parameters: { keys: [{ field: { kind: "input_field", name: "Quantity" }, direction: "DESC" }] },
          inputs: [savedInput],
        },
      ],
      verify: { step: "order", rows: 3, columns: ["Quantity"] },
    },
  ],
}

type Call = { name: string; args: Record<string, unknown>; trialNode?: string }

function preparedCopy(options: {
  rows?: number
  columns?: readonly string[]
  inputLabel?: string
  waitForMetrics?: boolean
  foreignReceipt?: boolean
  unsupported?: string
} = {}) {
  const calls: Call[] = []
  const bindings = createUserWorkflowBindings()
  const apply = new Map([
    ["Orders by date", { id: sortID, type: "transform.sorting" }],
    ["Order metrics", { id: aggregateID, type: "variables.from_table" }],
    ["Metric rows", { id: metricRowsID, type: "variables.to_table" }],
    ["Sorted copy of orders", { id: alternativeID, type: "transform.sorting" }],
  ])
  const nodes = [
    { node_id: inputID, type: "imports.text", label_text: options.inputLabel ?? "Orders" },
    { node_id: sortID, type: "transform.sorting", label_text: "Sort" },
  ]
  let pendingRead: unknown

  const invoke = async (name: string, args: Record<string, unknown>, trialNode?: string) => {
    calls.push({ name, args, trialNode })

    switch (name) {
      case "dock_prepare":
        bindings.remember({ document_id: documentID, workflow_ref: workflow, previous_workflow_ref: undefined })
        return {
          prepared: true, agent_copy: { originalPath: sourcePath, path: copyPath }, workspace: {
            document_id: documentID, target_verified: true, ownership_verified: false,
            workflow_ref: workflow, package_ref: { path: copyPath },
          },
        }
      case "dock_workspace_observe": {
        const firstPage = args.cursor === undefined
        const visible = firstPage ? nodes.slice(0, 1) : nodes.slice(1)

        return {
          status: "SUCCEEDED", output: {
            package_identity: { path: copyPath }, workflow_ref: graphWorkflow, graph_identity: { status: "observed" },
            nodes: visible.map((node) => ({ ...node, node_ref: { kind: "node", node_label: node.label_text, workflow_ref: graphWorkflow } })),
            page: { scope: "graph", next_cursor: firstPage ? "fixture-page-2" : null },
          },
        }
      }
      case "dock_action_describe": {
        if (!Array.isArray(args.node_types) || !Array.isArray(args.modes)) throw Error("Expected a scoped node card request")

        const description = { node_types: args.node_types.filter((type) => type !== options.unsupported).map((type) => ({ type, modes: args.modes })) }
        bindings.rememberDescriptions(description, args.modes)
        return description
      }
      case "dock_node_apply": {
        validateActionParameters(userNodeTool(nodeApply).inputSchema, args)
        const refusal = bindings.checkNodeDescription(bindings.expandNode(args))
        if (refusal) return refusal

        const label = (args.target as { label: string }).label
        const next = apply.get(label)
        if (!next) throw Error("Unexpected node operation in fixture")
        const before = nodes.find((node) => node.node_id === next.id)
        if (before) before.label_text = label
        else nodes.push({ node_id: next.id, type: next.type, label_text: label })

        return {
          operation_id: args.operation_id, state: "settled", status: "SUCCEEDED", cleanup_complete: true,
          node: options.foreignReceipt && next.id === aggregateID ? { ...ref(next.id), document_id: "another-document" } : ref(next.id),
          configuration: { status: next.id === sortID ? "not_requested" : "applied" },
        }
      }
      case "dock_node_read": {
        const isMetrics = trialNode === metricRowsID
        const node = ref(isMetrics ? metricRowsID : alternativeID)
        const executionID = isMetrics ? "fixture-metric-execution" : "fixture-order-execution"
        const columns = isMetrics ? options.columns ?? ["Name", "DisplayName", "Value"] : ["Quantity"]

        const receipt = {
          operation_id: args.operation_id, state: "settled", status: "SUCCEEDED", cleanup_complete: true, node,
          execution: { status: "completed", execution_id: executionID },
          output: { ports: [{ port: 0, execution_id: executionID, fresh: true, row_count: isMetrics ? options.rows ?? 2 : 3,
            schema: columns.map((column) => ({ name: column, type: "string" })) }] },
        }
        if (isMetrics && options.waitForMetrics) {
          pendingRead = receipt
          return { operation_id: args.operation_id, state: "queued" }
        }

        return receipt
      }
      case "dock_node_wait":
        return pendingRead
      case "dock_action_run":
        return {
          operation_id: args.operation_id, status: "SUCCEEDED", cleanup_complete: true, action_key: "package.save_checkpoint",
          output: { package_ref: { path: copyPath }, save_completed: true, persisted_content_verified: true },
        }
      default:
        throw Error("Unexpected Dock operation in fixture: " + name)
    }
  }

  return { invoke, calls }
}

test("applies every agreed edit on one copy and verifies new terminal outputs before saving", async () => {
  const fixture = preparedCopy({ waitForMetrics: true })
  const result = await runCheckedPlan(plan, fixture.invoke, operationPrefix)

  expect(result).toMatchObject({ status: "saved", copyPath, persistedContentVerified: true, items: [
    { title: "Orders by date", status: "verified" },
    { title: "Order metrics", status: "verified", output: { rows: 2, columns: ["Name", "DisplayName", "Value"] } },
    { title: "Sorted copy of orders", status: "verified", output: { rows: 3, columns: ["Quantity"] } },
  ] })
  expect(fixture.calls.filter((call) => call.name === "dock_prepare")).toMatchObject([
    { args: { package_path: sourcePath, copy_for_edit: true } },
  ])
  expect(fixture.calls.filter((call) => call.name === "dock_workspace_observe").map((call) => call.args)).toEqual([
    { scope: "graph" }, { cursor: "fixture-page-2" }, { scope: "graph" }, { cursor: "fixture-page-2" },
  ])
  const writes = fixture.calls.filter((call) => call.name === "dock_node_apply")
  expect(writes).toMatchObject([
    { args: { target: { kind: "existing", ref: ref(sortID), label: "Orders by date" }, mode: "rename_only", finish: "done" } },
    { args: { target: { kind: "new", type: "variables.from_table" }, mode: "aggregate", finish: "done",
      inputs: [{ source: ref(inputID), output: 0, input: 0 }] } },
    { args: { target: { kind: "new", type: "variables.to_table" }, mode: "rows", finish: "done",
      variable_inputs: [{ source: ref(aggregateID), output: 0, input: 0, kind: "variables" }] } },
    { args: { target: { kind: "new", type: "transform.sorting" }, mode: "keys", finish: "done",
      inputs: [{ source: ref(inputID), output: 0, input: 0 }] } },
  ])
  expect(writes.map((call) => call.args.workflow_ref)).toEqual(writes.map(() => ({ workflow_id: workflow.workflow_id })))
  for (const write of writes.filter((call) => call.args.mode !== "rename_only")) {
    const target = write.args.target as { type: string }
    const admission = fixture.calls.slice(0, fixture.calls.indexOf(write)).find((call) =>
      call.name === "dock_action_describe" && Array.isArray(call.args.node_types) && call.args.node_types.includes(target.type) &&
      Array.isArray(call.args.modes) && call.args.modes.includes(write.args.mode))

    expect(admission).toBeDefined()
  }
  const reads = fixture.calls.filter((call) => call.name === "dock_node_read")
  expect(reads).toMatchObject([
    { trialNode: metricRowsID, args: { source_operation_id: metricRowsID, execution: "execute" } },
    { trialNode: alternativeID, args: { source_operation_id: alternativeID, execution: "execute" } },
  ])
  expect(fixture.calls.filter((call) => call.name === "dock_node_wait")).toMatchObject([
    { args: { operation_id: reads[0].args.operation_id } },
  ])
  expect(fixture.calls.filter((call) => call.name === "dock_action_run")).toMatchObject([
    { args: { action_key: "package.save_checkpoint", parameters: { path: copyPath } } },
  ])
  expect(fixture.calls.findLast((call) => call.name !== "dock_workspace_observe")?.name).toBe("dock_action_run")
})

test.each([{ rows: 3 }, { columns: ["DisplayName", "Name", "Value"] }])(
  "leaves the copy unsaved when the terminal receipt differs from the agreed output (%j)",
  async (output) => {
    const fixture = preparedCopy(output)
    const result = await runCheckedPlan(plan, fixture.invoke, operationPrefix)

    expect(result).toMatchObject({ status: "incomplete", reason: "PACKAGE_CHECK_PLAN_OUTPUT_MISMATCH", items: [
      { status: "verified" }, { status: "unconfirmed" }, { status: "pending" },
    ] })
    expect(fixture.calls.filter((call) => call.name === "dock_node_read").map((call) => call.trialNode)).toEqual([metricRowsID])
    expect(fixture.calls.filter((call) => call.name === "dock_action_run")).toEqual([])
  },
)

test("rejects a stale source identity on the copy before building its branch", async () => {
  const fixture = preparedCopy({ inputLabel: "Unexpected source" })
  const result = await runCheckedPlan(plan, fixture.invoke, operationPrefix)

  expect(result).toMatchObject({ status: "incomplete", reason: "PACKAGE_CHECK_PLAN_TARGET_CHANGED" })
  expect(fixture.calls.some((call) => call.name === "dock_workspace_observe")).toBe(true)
  expect(fixture.calls.filter((call) => call.name === "dock_node_apply")).toEqual([])
  expect(fixture.calls.filter((call) => call.name === "dock_action_run")).toEqual([])
})

test("does not link a branch step to a node receipt from another document", async () => {
  const fixture = preparedCopy({ foreignReceipt: true })
  const result = await runCheckedPlan(plan, fixture.invoke, operationPrefix)

  expect(result).toMatchObject({ status: "incomplete", reason: "PACKAGE_CHECK_PLAN_EDIT_UNCONFIRMED" })
  expect(fixture.calls.filter((call) => call.name === "dock_node_apply").map((call) => call.args.mode)).toEqual([
    "rename_only", "aggregate",
  ])
  expect(fixture.calls.some((call) => ["dock_node_read", "dock_action_run"].includes(call.name))).toBe(false)
})

test("declines graph writes for a mode absent from the runtime's node card", async () => {
  const fixture = preparedCopy({ unsupported: "variables.from_table" })
  const result = await runCheckedPlan(plan, fixture.invoke, operationPrefix)

  expect(result.status).toBe("incomplete")
  expect(fixture.calls.some((call) => call.name === "dock_action_describe")).toBe(true)
  expect(fixture.calls.filter((call) => call.name === "dock_node_apply").every((call) => call.args.mode === "rename_only")).toBe(true)
  expect(fixture.calls.some((call) => ["dock_node_read", "dock_action_run"].includes(call.name))).toBe(false)
})
