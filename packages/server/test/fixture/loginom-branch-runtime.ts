import assert from "node:assert/strict"
import { Schema } from "effect"
import { salesCheckNodes as ids } from "../../../loginom-host/test/package-check.fixture"
import { savedGatePackage } from "../../../loginom-host/test/gate-saved-package.fixture"
import { CheckedCopy } from "../../../loginom-host/src/package-check-rpc"
import { createUserWorkflowBindings } from "../../../loginom-runtime/client/lib/user-workflow.mjs"
import { reviewBranch } from "./loginom-check-model"

const documentID = "gate-doc"
const workflow = { workflow_id: "gate-flow", tab_tid: "gate-tab", prefix: "gate", navigation_path: [{ tid: "sales", label: "Продажи" }] }
const reference = (id: string) => ({ node_id: id, document_id: documentID, workflow_id: workflow.workflow_id })
const textReply = (value: object) => ({ content: [{ type: "text", text: JSON.stringify(value) }] })
const readCall = Schema.decodeUnknownSync(Schema.Struct({ operation_id: Schema.String }))
const newNodeIDs = ["30e9ad75-9807-4418-9f45-a54fb07071c6", "09324c86-6ef5-4d0b-bb13-a07e0fac93ae"]

export function gateBranchRuntime(input: {
  original: string
  draft: string
  diagnostic: string
  destination: string
  copy: () => Promise<void>
  calls: string[]
}) {
  const nodes = [
    { id: ids.source, type: "imports.text", label: "Строки продаж" },
    { id: ids.regionFilter, type: "transform.filter_data", label: "Фильтр по дате · Регионы" },
    { id: ids.cityFilter, type: "transform.filter_data", label: "Фильтр по дате · Города" },
    { id: ids.region, type: "transform.group_data", label: "Выручка по регионам" },
    { id: ids.city, type: "transform.group_data", label: "Узел14" },
  ]
  let created = 0
  let checkedOutput = false
  const workflows = createUserWorkflowBindings()
  const renamed = "Выручка по городам"
  let diagnostic: { owner: string; modified: boolean } | undefined
  let approvedOwner: string | undefined

  async function call(request: Record<string, unknown>, owner: string) {
    const { args } = request
    const checked = request.checkedCopy === undefined ? undefined : Schema.decodeUnknownSync(CheckedCopy)(request.checkedCopy)
    if (request.name === "dock_prepare") {
      assert.partialDeepStrictEqual(args, { intent: "open_package", copy_for_edit: true, package_path: input.original })
      assert(checked && checked.path === input.original)
      if (!checked.plan) {
        assert.equal(diagnostic, undefined)
        diagnostic = { owner, modified: false }
        return textReply({
          prepared: true,
          agent_copy: { originalPath: input.original, path: input.diagnostic },
          workspace: { package_ref: { path: input.diagnostic } },
        })
      }
      if (diagnostic?.owner === owner && diagnostic.modified)
        return { ...textReply({ status: "NOT_APPLIED", error: { code: "checked_plan_copy_changed" } }), isError: true }

      approvedOwner = owner
      await input.copy()
      input.calls.push("begin")
      const result = {
        prepared: true,
        agent_copy: { originalPath: input.original, path: input.draft },
        workspace: { document_id: documentID, workflow_ref: workflow, package_ref: { path: input.draft },
          target_verified: true, ownership_verified: false },
      }
      workflows.remember({ ...result.workspace, previous_workflow_ref: undefined })
      return textReply(result)
    }
    if (request.name === "dock_node_read" && checked && !checked.plan) {
      assert.equal(checked.trialNode, ids.source)
      assert.partialDeepStrictEqual(args, { execution: "execute", source_operation_id: ids.source })
      assert(diagnostic && diagnostic.owner === owner)
      diagnostic.modified = true
      const { operation_id } = readCall(args)
      return textReply({
        operation_id, state: "settled", status: "SUCCEEDED", cleanup_complete: true,
        node: reference(ids.source),
        execution: { status: "completed", execution_id: operation_id + ":run" },
        output: { ports: [{ port: 0, execution_id: operation_id + ":run", fresh: true, row_count: 4,
          schema: [{ name: "Price", type: "integer" }] }] },
      })
    }

    assert.equal(owner, approvedOwner)
    if (request.name === "dock_workspace_observe") {
      return textReply({ status: "SUCCEEDED", output: {
        package_identity: { path: input.draft },
        workflow_ref: workflow,
        graph_identity: { status: "observed" },
        nodes: nodes.map((node) => ({ node_id: node.id, type: node.type, label_text: node.label,
          node_ref: { kind: "node", node_label: node.label, workflow_ref: workflow.workflow_id } })),
        page: { scope: "graph", next_cursor: null },
      } })
    }
    if (request.name === "dock_action_describe") {
      const query = Schema.decodeUnknownSync(Schema.Struct({
        node_types: Schema.Tuple([Schema.String]), modes: Schema.Tuple([Schema.String]),
      }))(args)
      const type = query.node_types[0]
      const mode = query.modes[0]
      assert(reviewBranch.steps.some((step) => step.nodeType === type && step.operation === mode))
      const description = { node_types: [{ type, modes: [mode] }] }
      workflows.rememberDescriptions(description, [mode])
      return textReply(description)
    }

    const { operation_id } = readCall(args)
    assert(checked && checked.path === input.original)
    assert.equal(checked.plan, true)
    const receipt = { operation_id, status: "SUCCEEDED", state: "settled", cleanup_complete: true, configuration: { status: "applied" } }

    if (request.name === "dock_node_apply") {
      assert.partialDeepStrictEqual(args, { finish: "done", document_id: documentID })
      assert.deepEqual(Schema.decodeUnknownSync(Schema.Struct({ workflow_ref: Schema.Unknown }))(args).workflow_ref,
        { workflow_id: workflow.workflow_id })
      assert.equal(workflows.checkNodeDescription(workflows.expandNode(args)), null,
        "The native node card must be read for this mode before applying")
      assert(args && typeof args === "object" && "target" in args)
      const target = args.target
      assert(target && typeof target === "object" && "kind" in target)
      if (target.kind === "existing") {
        const node = nodes.find(({ id }) => id === ids.city)
        assert(node && node.label === "Узел14")
        assert.partialDeepStrictEqual(args, { mode: "rename_only", parameters: {}, inputs: [],
          target: { kind: "existing", ref: reference(ids.city), type: node.type, label: renamed } })
        node.label = renamed
        input.calls.push("rename")
        return textReply({ ...receipt, node: reference(node.id), execution: { status: "not_requested" } })
      }

      const step = reviewBranch.steps[created]
      const guid = newNodeIDs[created]
      assert(step && guid, "The plan may only create the displayed nodes")
      assert.partialDeepStrictEqual(args, { mode: step.operation, parameters: step.parameters,
        target: { kind: "new", type: step.nodeType, label: step.label } })
      if (created === 0) {
        assert.partialDeepStrictEqual(args, { inputs: [{ source: reference(ids.source), output: 0, input: 0 }] })
      } else {
        assert.partialDeepStrictEqual(args, { inputs: [],
          variable_inputs: [{ source: reference(newNodeIDs[0]), output: 0, input: 0, kind: "variables" }] })
      }

      nodes.push({ id: guid, type: step.nodeType, label: step.label })
      created += 1
      input.calls.push("node:" + step.key)
      return textReply({ ...receipt, node: reference(guid), execution: { status: "not_requested" } })
    }
    if (request.name === "dock_node_read") {
      assert.equal(created, reviewBranch.steps.length)
      assert.equal(checked.trialNode, newNodeIDs[1])
      assert.partialDeepStrictEqual(args, { execution: "execute", source_operation_id: newNodeIDs[1] })
      checkedOutput = true
      input.calls.push("verify:summary")
      return textReply({
        ...receipt,
        node: reference(newNodeIDs[1]),
        execution: { status: "completed", execution_id: operation_id + ":run" },
        output: { ports: [{ port: 0, execution_id: operation_id + ":run", fresh: true, row_count: 1,
          schema: [{ name: "Price", type: "integer" }] }] },
      })
    }

    assert.equal(request.name, "dock_action_run")
    assert(checkedOutput && nodes.some(({ label }) => label === renamed), "Save follows proof of both edits")
    assert.partialDeepStrictEqual(args, { action_key: "package.save_checkpoint", parameters: { path: input.draft } })
    await Bun.write(input.destination, (await savedGatePackage(nodes)).bytes)
    input.calls.push("checkpoint")
    return textReply({ ...receipt, action_key: "package.save_checkpoint", output: {
      package_ref: { path: input.draft }, save_completed: true, persisted_content_verified: false,
    } })
  }

  return { call, status: () => ({ diagnostic, approvedOwner }) }
}
