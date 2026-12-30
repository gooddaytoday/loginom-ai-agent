// The reply of a Loginom node operation as the runtime builds it: its own cell decoder, reply budget and feed metadata
// over values a test chooses.
import { decodePortCell } from "../../../loginom-runtime/client/lib/node-port-output.mjs"
import { nodeResultReply } from "../../../loginom-runtime/client/lib/node-result-reply.mjs"
import { loginomFeedMetadata } from "../../../loginom-runtime/client/lib/user-results.mjs"

type Row = unknown[]
const schema = (types: Record<string, string>) =>
  Object.entries(types).map(([name, type], index) => ({ index, name, label: `Метка ${name}`, type }))
export const tablePort = (types: Record<string, string>, rows: Row[], total = rows.length, port = 0) => ({
  port,
  port_guid: `port-${port}`,
  fresh: true,
  execution_id: "execution",
  freshness_basis: "completed_execution_port_source",
  schema: schema(types),
  row_count: total,
  sample: rows.map((row) => row.map((value, index) => decodePortCell(value, Object.values(types)[index]).cell)),
  sample_rows: rows.length,
  sample_complete: rows.length === total,
})
export const variablePort = (values: Record<string, [type: string, value: unknown]>) => ({
  port: 0,
  kind: "variables",
  port_guid: "variables-0",
  fresh: true,
  execution_id: "execution",
  complete: true,
  count: Object.keys(values).length,
  variables: Object.entries(values).map(([name, [type, value]], index) => ({
    id: index,
    index,
    name,
    label: `${name}|сумма`,
    type,
    cell: decodePortCell(value, type).cell,
  })),
})

/** `output` is undefined while the operation runs. */
export function nodeReply(
  id: string,
  output: object | undefined,
  {
    tool = "dock_node_apply",
    label = "Итоги",
    status = "SUCCEEDED",
    // An operation of its own node and run, unless a test repeats a node or reads the same run again.
    node: node_id = `node-${id}`,
    workflow: workflow_id = "workflow",
    execution = `document:1:${id}`,
  } = {},
) {
  const node = { document_id: "document", workflow_id, node_id }
  const run = <P extends object>(ports: P[] | undefined) => ports?.map((port) => ({ ...port, execution_id: execution }))
  const { ports, variable_ports, ...rest } = (output ?? {}) as { ports?: object[]; variable_ports?: object[] }
  const read = {
    ...rest,
    ...(ports && { ports: run(ports) }),
    ...(variable_ports && { variable_ports: run(variable_ports) }),
  }
  const outcome = {
    status,
    action_key: "node.apply",
    operation_id: id,
    phase: "verified",
    effect_possible: false,
    cleanup_complete: true,
    error: null,
    output: { node, execution: { status: "completed", execution_id: execution }, output: read, warnings: [] },
  }
  const reply = nodeResultReply(
    { operation_id: id, attempt: 1, state: output ? "settled" : "running", outcome: output ? outcome : null },
    { userProfile: true, tool } as Parameters<typeof nodeResultReply>[1],
  )
  const facts = { node: { ref: node, label, type: "transform.group_data" } }
  const result = { ...reply, _meta: { loginom: loginomFeedMetadata(reply, { tool, facts, inputReceipt: undefined }) } }
  // The runtime is another process: its reply arrives as JSON.
  return JSON.parse(JSON.stringify(result)) as typeof result
}
