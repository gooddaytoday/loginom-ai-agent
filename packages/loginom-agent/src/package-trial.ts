import { createHash } from "node:crypto"
import { Option, Schema } from "effect"
import { DockReply } from "@loginom-ai-agent/loginom-host/loginom-result"
import { CheckedSource, type CheckedCopy, type TrialReceipt } from "@loginom-ai-agent/loginom-host/package-check-rpc"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { ServiceHost, type Lease } from "./host"

const prepared = Schema.Struct({
  prepared: Schema.Literal(true),
  agent_copy: Schema.Struct({ originalPath: Schema.String, path: Schema.String }),
  workspace: Schema.Struct({ package_ref: Schema.Struct({ path: Schema.String }) }),
})
const job = Schema.Struct({
  operation_id: Schema.String, state: Schema.String, status: Schema.optionalKey(Schema.String),
  cleanup_complete: Schema.optionalKey(Schema.Boolean),
  error: Schema.optionalKey(Schema.NullOr(Schema.Struct({ code: Schema.optionalKey(Schema.String) }))),
})
const completed = Schema.Struct({
  node: Schema.Struct({ node_id: Schema.String }),
  execution: Schema.Struct({ status: Schema.Literal("completed"), execution_id: Schema.NonEmptyString }),
  output: Schema.Struct({ ports: Schema.Array(Schema.Struct({
    port: Schema.Number, execution_id: Schema.NonEmptyString, fresh: Schema.Literal(true),
    row_count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    schema: Schema.Array(Schema.Struct({ name: Schema.String, type: Schema.String })),
  })) }),
})

export async function runPackageTrial(lease: Lease, task: string, source: typeof CheckedSource.Type, node: string, call: ToolContext,
  active: () => Promise<boolean>): Promise<TrialReceipt> {
  const signal = call.signal
  const current = async () => {
    signal.throwIfAborted()
    if (!await active()) throw Error("PACKAGE_CHECK_SCOPE_DENIED")
    const connection = await ServiceHost.packageCopyConnection(signal)
    if (lease.generation !== source.generation || connection.generation !== source.generation || connection.identity !== source.connection)
      throw Error("PACKAGE_CHECK_SOURCE_CHANGED")
  }
  const key = createHash("sha256").update(JSON.stringify([call.sessionID, task, source.sha256])).digest("hex").slice(0, 24)
  const prepareID = "trial-copy-" + key
  const operation = "trial-" + key + "-" + node
  const invoke = async (name: string, args: Record<string, unknown>, checked?: CheckedCopy) => {
    await current()
    const reply = Schema.decodeUnknownSync(DockReply)(await lease.call(name, args, task, signal, undefined, undefined,
      undefined, undefined, { turn: call.messageID, call: call.id }, checked))
    const block = reply.content.find((part) => part.type === "text")
    const data = (typeof block?.text === "string"
      ? Option.getOrUndefined(Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))(block.text)) : undefined) ?? reply.structuredContent
    if (reply.isError) throw Error("PACKAGE_CHECK_TRIAL_UNCONFIRMED")
    return data
  }
  // The Host admits only tools from its most recently issued catalog. Preparing the
  // copy makes the node tools available. Stable IDs reconcile an exact retry.
  await lease.tools()
  const copy = Schema.decodeUnknownSync(prepared)(await invoke("dock_prepare", {
    intent: "open_package", copy_for_edit: true, package_path: source.path, operation_id: prepareID,
  }, { path: source.path, sha256: source.sha256 }))
  if (copy.agent_copy.originalPath !== source.path || copy.agent_copy.path === source.path ||
    copy.agent_copy.path !== copy.workspace.package_ref.path) throw Error("PACKAGE_CHECK_TRIAL_COPY_CHANGED")

  await lease.tools()
  let result = await invoke("dock_node_read", { operation_id: operation, source_operation_id: node, execution: "execute" },
    { path: source.path, sha256: source.sha256, trialNode: node })
  for (;;) {
    const state = Schema.decodeUnknownSync(job)(result)
    if (state.operation_id !== operation) throw Error("PACKAGE_CHECK_TRIAL_UNCONFIRMED")
    if (state.state === "settled") {
      if (state.status !== "SUCCEEDED" || state.cleanup_complete !== true)
        return { status: "unconfirmed", copyPath: copy.agent_copy.path, nodeGuid: node, reason: state.error?.code ?? state.status ?? "UNCONFIRMED" }
      const evidence = Schema.decodeUnknownSync(completed)(result)
      const port = evidence.output.ports.find((port) => port.port === 0 && port.execution_id === evidence.execution.execution_id)
      if (!port || evidence.node.node_id !== node) throw Error("PACKAGE_CHECK_TRIAL_UNCONFIRMED")
      return { status: "completed", copyPath: copy.agent_copy.path, nodeGuid: node,
        executionID: evidence.execution.execution_id, rowCount: port.row_count, columns: port.schema }
    }
    if (state.state !== "running" && state.state !== "queued") throw Error("PACKAGE_CHECK_TRIAL_UNCONFIRMED")
    result = await invoke("dock_node_wait", { operation_id: operation, timeout_ms: 10000 })
  }
}
