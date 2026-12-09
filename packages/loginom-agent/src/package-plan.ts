import { isDeepStrictEqual } from "node:util"
import type { CheckedPlan } from "@loginom-ai-agent/loginom-host/package-check-rpc"
import { Schema } from "effect"

export const applyCheckedPlanTool = "package_apply_plan"

const nodeRef = Schema.Struct({ node_id: Schema.NonEmptyString, document_id: Schema.NonEmptyString, workflow_id: Schema.NonEmptyString })
const tab = Schema.Struct({ tab_tid: Schema.NonEmptyString, prefix: Schema.NonEmptyString })
const workflowRef = Schema.Struct({
  ...tab.fields,
  workflow_id: Schema.NonEmptyString,
  navigation_path: Schema.Array(Schema.Struct({ tid: Schema.NonEmptyString, label: Schema.String })),
})
const prepared = Schema.Struct({
  prepared: Schema.Literal(true),
  agent_copy: Schema.Struct({ originalPath: Schema.String, path: Schema.String }),
  workspace: Schema.Struct({
    target_verified: Schema.Literal(true), document_id: Schema.NonEmptyString, workflow_ref: workflowRef,
    package_ref: Schema.Struct({ path: Schema.String }),
  }),
})
const observation = Schema.Struct({
  status: Schema.Literal("SUCCEEDED"),
  output: Schema.Struct({
    package_identity: Schema.Struct({ path: Schema.String }),
    workflow_ref: tab,
    graph_identity: Schema.Struct({ status: Schema.Literal("observed") }),
    page: Schema.Struct({ scope: Schema.Literal("graph"), next_cursor: Schema.NullOr(Schema.String) }),
    nodes: Schema.Array(Schema.Struct({
      node_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
      label_text: Schema.optionalKey(Schema.NullOr(Schema.String)),
      type: Schema.optionalKey(Schema.NullOr(Schema.String)),
    })),
  }),
})
const job = Schema.Struct({
  operation_id: Schema.String, state: Schema.Literals(["queued", "running", "settled"]),
  status: Schema.optionalKey(Schema.String), cleanup_complete: Schema.optionalKey(Schema.Boolean),
  node: Schema.optionalKey(Schema.NullOr(nodeRef)),
  configuration: Schema.optionalKey(Schema.Struct({ status: Schema.String })),
  error: Schema.optionalKey(Schema.NullOr(Schema.Struct({ code: Schema.optionalKey(Schema.String) }))),
})
const verifiedOutput = Schema.Struct({
  execution: Schema.Struct({ status: Schema.Literal("completed"), execution_id: Schema.NonEmptyString }),
  output: Schema.Struct({ ports: Schema.Array(Schema.Struct({
    port: Schema.Number, fresh: Schema.Boolean, execution_id: Schema.NullOr(Schema.String),
    row_count: Schema.Int, schema: Schema.Array(Schema.Struct({ name: Schema.String })),
  })) }),
})
const saved = Schema.Struct({
  operation_id: Schema.String, status: Schema.Literal("SUCCEEDED"),
  output: Schema.Struct({
    save_completed: Schema.Literal(true), persisted_content_verified: Schema.optionalKey(Schema.Boolean),
    package_ref: Schema.Struct({ path: Schema.String }),
  }),
})
const described = Schema.Struct({
  node_types: Schema.Array(Schema.Struct({ type: Schema.String, modes: Schema.Array(Schema.String) })),
})

type Invoke = (name: string, args: Record<string, unknown>, trialNode?: string) => Promise<unknown>
type NodeRef = typeof nodeRef.Type
type Item = { title: string; status: "pending" | "verified" | "unconfirmed"; output?: { rows: number; columns: readonly string[] } }
type Result = {
  status: "saved" | "incomplete"
  items: Item[]
  copyPath?: string
  phase: string
  operationID?: string
  reason?: string
  persistedContentVerified?: boolean
}

export function hasBranch(plan: CheckedPlan) {
  return plan.edits.some((edit) => edit.mode === "branch")
}

export async function runCheckedPlan(plan: CheckedPlan, invoke: Invoke, operationPrefix: string): Promise<Result> {
  const items: Item[] = plan.edits.map((edit) => ({
    title: edit.mode === "branch" ? edit.title : edit.mode === "rename_only" ? edit.label : edit.description,
    status: "pending",
  }))
  const result: Result = { status: "incomplete", items, phase: "prepare" }
  let current: Item | undefined
  const next = (phase: string) => {
    result.phase = phase
    result.operationID = operationPrefix + "-" + phase
    return result.operationID
  }

  try {
    const copy = Schema.decodeUnknownSync(prepared)(await invoke("dock_prepare", {
      intent: "open_package", copy_for_edit: true, package_path: plan.path, operation_id: next("prepare"),
    }))
    const path = copy.agent_copy.path
    const workspace = copy.workspace
    if (copy.agent_copy.originalPath !== plan.path || path === plan.path || path !== workspace.package_ref.path)
      throw Error("PACKAGE_CHECK_PLAN_COPY_CHANGED")

    result.copyPath = path
    const onCopy = (node: NodeRef) => node.document_id === workspace.document_id && node.workflow_id === workspace.workflow_ref.workflow_id
    const bindings = await observeNodes(invoke, path, workspace.workflow_ref)
    const find = (guid: string, type: string, label: string) => {
      const matched = bindings.filter((node) => node.node_id === guid)
      if (matched.length !== 1 || matched[0].type !== type || matched[0].label_text !== label)
        throw Error("PACKAGE_CHECK_PLAN_TARGET_CHANGED")

      return { document_id: workspace.document_id, workflow_id: workspace.workflow_ref.workflow_id, node_id: guid }
    }

    result.phase = "preflight"
    const existing = new Map<string, NodeRef>()
    for (const edit of plan.edits) {
      if (edit.mode !== "branch") {
        existing.set(edit.nodeGuid, find(edit.nodeGuid, edit.nodeType, edit.before))
        continue
      }

      for (const input of edit.steps.flatMap((step) => step.inputs)) {
        if (input.kind === "existing") existing.set(input.ref, find(input.ref, input.sourceType, input.sourceLabel))
      }
    }

    const requests = plan.edits.flatMap((edit) => edit.mode === "branch"
      ? edit.steps.map((step) => [step.nodeType, step.operation] as const)
      : edit.mode === "rename_only" ? [] : [[edit.nodeType, edit.mode] as const])
    const descriptions = new Set<string>()
    for (const [type, mode] of requests) {
      const key = JSON.stringify([type, mode])
      if (descriptions.has(key)) continue

      const description = Schema.decodeUnknownOption(described)(await invoke("dock_action_describe", {
        node_types: [type], modes: [mode], refresh: true,
      }))
      if (description._tag !== "Some" || !description.value.node_types.some((card) => card.type === type && card.modes.includes(mode)))
        throw Error("PACKAGE_CHECK_PLAN_DESCRIPTION_UNAVAILABLE")

      descriptions.add(key)
    }

    const scope = { contract_revision: "1.0.0", document_id: workspace.document_id, workflow_ref: { workflow_id: workspace.workflow_ref.workflow_id } }
    const applied = plan.edits.map((edit, index) => ({ edit, item: items[index], id: index + 1 }))
    // Verify new outputs against the final settings of any shared input nodes.
    const ordered = [...applied.filter(({ edit }) => edit.mode !== "branch"), ...applied.filter(({ edit }) => edit.mode === "branch")]
    const created = new Set(bindings.map((node) => node.node_id))
    for (const { edit, item, id } of ordered) {
      current = item
      if (edit.mode !== "branch") {
        const renamed = edit.mode === "rename_only"
        const receipt = await settle(invoke, "dock_node_apply", {
          ...scope, operation_id: next("edit-" + id), finish: "done", mode: edit.mode, inputs: [],
          target: { kind: "existing", type: edit.nodeType, ref: existing.get(edit.nodeGuid), ...(renamed && { label: edit.label }) },
          parameters: renamed ? {} : edit.parameters,
        })
        if (!receipt.node || !onCopy(receipt.node) || receipt.node.node_id !== edit.nodeGuid ||
            (!renamed && receipt.configuration?.status !== "applied"))
          throw Error("PACKAGE_CHECK_PLAN_EDIT_UNCONFIRMED")
        if (renamed && !(await observeNodes(invoke, path, workspace.workflow_ref)).some((node) =>
          node.node_id === edit.nodeGuid && node.type === edit.nodeType && node.label_text === edit.label))
          throw Error("PACKAGE_CHECK_PLAN_EDIT_UNCONFIRMED")
        item.status = "verified"
        continue
      }

      const steps = new Map<string, NodeRef>()
      for (const [index, step] of edit.steps.entries()) {
        const inputs = step.inputs.map((input) => {
          const source = (input.kind === "existing" ? existing : steps).get(input.ref)
          if (!source) throw Error("PACKAGE_CHECK_PLAN_LINK_UNCONFIRMED")

          return { port: input.port, source, output: input.output, input: input.input }
        })
        const receipt = await settle(invoke, "dock_node_apply", {
          ...scope, operation_id: next("branch-" + id + "-" + (index + 1)), finish: "done", mode: step.operation,
          target: { kind: "new", type: step.nodeType, label: step.label }, parameters: step.parameters, mappings: [],
          inputs: inputs.filter((input) => input.port === "data").map(({ source, output, input }) => ({ source, output, input })),
          variable_inputs: inputs.filter((input) => input.port === "variables").map(({ source, output, input }) =>
            ({ source, output, input, kind: "variables" })),
          read: { ports: [], sample_rows: 0, require_exact_numbers: false },
        })
        if (!receipt.node || !onCopy(receipt.node) || receipt.configuration?.status !== "applied" || created.has(receipt.node.node_id))
          throw Error("PACKAGE_CHECK_PLAN_EDIT_UNCONFIRMED")

        steps.set(step.key, receipt.node)
        created.add(receipt.node.node_id)
      }

      const terminal = steps.get(edit.verify.step)
      if (!terminal) throw Error("PACKAGE_CHECK_PLAN_LINK_UNCONFIRMED")

      const receipt = await settle(invoke, "dock_node_read", {
        operation_id: next("verify-" + id), source_operation_id: terminal.node_id, execution: "execute",
      }, terminal.node_id)
      if (!receipt.node || !onCopy(receipt.node) || receipt.node.node_id !== terminal.node_id)
        throw Error("PACKAGE_CHECK_PLAN_OUTPUT_UNCONFIRMED")

      const output = Schema.decodeUnknownSync(verifiedOutput)(receipt.raw)
      const ports = output.output.ports.filter((port) => port.port === 0 && port.fresh && port.execution_id === output.execution.execution_id)
      if (ports.length !== 1) throw Error("PACKAGE_CHECK_PLAN_OUTPUT_UNCONFIRMED")

      const port = ports[0]
      item.output = { rows: port.row_count, columns: port.schema.map((column) => column.name) }
      if (item.output.rows !== edit.verify.rows || !isDeepStrictEqual(item.output.columns, edit.verify.columns))
        throw Error("PACKAGE_CHECK_PLAN_OUTPUT_MISMATCH")

      item.status = "verified"
    }

    current = undefined
    const saveID = next("save")
    const receipt = Schema.decodeUnknownSync(saved)(await invoke("dock_action_run", {
      operation_id: saveID, action_key: "package.save_checkpoint", parameters: { path, conflict_policy: "replace" },
    }))
    if (receipt.operation_id !== saveID || receipt.output.package_ref.path !== path)
      throw Error("PACKAGE_CHECK_PLAN_SAVE_UNCONFIRMED")

    return { ...result, status: "saved", persistedContentVerified: receipt.output.persisted_content_verified === true }
  } catch (error) {
    if (current) current.status = "unconfirmed"
    const reason = error instanceof Error && /^[A-Z][A-Z0-9_]{1,95}$/.test(error.message)
      ? error.message : "PACKAGE_CHECK_PLAN_UNCONFIRMED"

    return { ...result, reason }
  }
}

async function settle(invoke: Invoke, tool: string, args: Record<string, unknown>, trialNode?: string) {
  let raw = await invoke(tool, args, trialNode)
  for (;;) {
    const receipt = Schema.decodeUnknownSync(job)(raw)
    if (receipt.operation_id !== args.operation_id) throw Error("PACKAGE_CHECK_PLAN_RECEIPT_MISMATCH")

    if (receipt.state === "settled") {
      if (receipt.status !== "SUCCEEDED" || receipt.cleanup_complete !== true)
        throw Error(receipt.error?.code ?? "PACKAGE_CHECK_PLAN_OPERATION_UNCONFIRMED")

      return { ...receipt, raw }
    }

    raw = await invoke("dock_node_wait", { operation_id: args.operation_id, timeout_ms: 10000 })
  }
}

async function observeNodes(invoke: Invoke, path: string, preparedTab: typeof tab.Type) {
  const nodes: (typeof observation.Type)["output"]["nodes"][number][] = []
  const cursors = new Set<string>()
  let cursor: string | null = null
  do {
    const value = Schema.decodeUnknownSync(observation)(await invoke("dock_workspace_observe", cursor ? { cursor } : { scope: "graph" }))
    if (value.output.package_identity.path !== path || value.output.workflow_ref.tab_tid !== preparedTab.tab_tid ||
        value.output.workflow_ref.prefix !== preparedTab.prefix)
      throw Error("PACKAGE_CHECK_PLAN_COPY_CHANGED")

    nodes.push(...value.output.nodes)
    cursor = value.output.page.next_cursor
    if (cursor === null) return nodes
    if (cursors.size >= 128 || cursors.has(cursor)) throw Error("PACKAGE_CHECK_PLAN_GRAPH_UNCONFIRMED")

    cursors.add(cursor)
  } while (cursor)
  throw Error("PACKAGE_CHECK_PLAN_GRAPH_UNCONFIRMED")
}
