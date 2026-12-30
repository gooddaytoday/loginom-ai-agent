// Where a dashboard page takes its rows: the replies of Loginom node operations stored in the conversation, never the
// model's words. The stored text keeps every row the model saw; the call's metadata is cut and only identifies it.
import type { SessionMessage } from "@opencode/schema/session-message"
import { isRecord } from "@opencode/util/record"
import { DateTime, Option, Schema } from "effect"
import type { Cell, Column, Source, Table } from "./dashboard-page"

const RawCell = Schema.Struct({
  type: Schema.String,
  cell_type: Schema.optional(Schema.Unknown),
  is_null: Schema.optional(Schema.Boolean),
  value: Schema.optional(Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Null])),
  decimal: Schema.optional(Schema.String),
  display_text: Schema.optional(Schema.String),
  non_finite: Schema.optional(Schema.String),
})
const RawColumn = Schema.Struct({ name: Schema.String, label: Schema.optional(Schema.String), type: Schema.String })
const RawTable = Schema.Struct({
  port: Schema.Int,
  fresh: Schema.Literal(true),
  execution_id: Schema.optional(Schema.String),
  schema: Schema.Array(RawColumn),
  row_count: Schema.Int,
  sample: Schema.Array(Schema.Array(RawCell)),
  sample_complete: Schema.Boolean,
})
const RawVariables = Schema.Struct({
  port: Schema.Int,
  fresh: Schema.Literal(true),
  execution_id: Schema.optional(Schema.String),
  complete: Schema.Boolean,
  variables: Schema.Array(Schema.Struct({ ...RawColumn.fields, cell: RawCell })),
})
const Reply = Schema.Struct({
  result_version: Schema.Literal("user-v1"),
  operation_id: Schema.NonEmptyString,
  state: Schema.Literal("settled"),
  status: Schema.Literal("SUCCEEDED"),
  node: Schema.optional(Schema.Struct({ workflow_id: Schema.optional(Schema.String) })),
  output: Schema.Struct({
    ports: Schema.optional(Schema.Array(Schema.Unknown)),
    variable_ports: Schema.optional(Schema.Array(Schema.Unknown)),
  }),
})
const Prepared = Schema.Struct({
  workspace: Schema.Struct({
    package_ref: Schema.Struct({ path: Schema.String }),
    workflow_ref: Schema.Struct({ workflow_id: Schema.String }),
  }),
})
const decodePrepared = Schema.decodeUnknownOption(Schema.fromJsonString(Prepared))
const decodeReply = Schema.decodeUnknownOption(Schema.fromJsonString(Reply))
const decodeTable = Schema.decodeUnknownOption(RawTable)
const decodeVariables = Schema.decodeUnknownOption(RawVariables)

const types: ReadonlySet<string> = new Set(["integer", "real", "datetime", "boolean", "string"])
const typeOf = (type: unknown) => (typeof type === "string" && types.has(type) ? (type as Cell["type"]) : undefined)

/**
 * Every operation of the conversation whose reply returned a table or variables, in the order they were calculated. A
 * later reply of the same operation, such as its status, repeats the rows and does not make them newer.
 */
export async function dashboardSources(history: AsyncIterable<readonly SessionMessage.MediaInfo[]>) {
  const sources = new Map<string, Source>()
  // Which package each prepared workflow is of.
  const packages = new Map<string, string>()
  for await (const messages of history)
    for (const message of messages) {
      if (message.type !== "assistant") continue
      for (const part of message.content) {
        if (part.type !== "tool" || part.state.status !== "completed") continue
        if (part.name === "loginom_dock_prepare")
          for (const { workspace } of paragraphs(part.state).flatMap((text) => Option.toArray(decodePrepared(text))))
            packages.set(workspace.workflow_ref.workflow_id, workspace.package_ref.path)
        const source = sourceOf(part, part.state, packages)
        if (source) sources.set(source.id, { ...source, at: sources.get(source.id)?.at ?? source.at })
      }
    }
  return [...sources.values()]
}

type Call = Extract<Extract<SessionMessage.MediaInfo, { type: "assistant" }>["content"][number], { type: "tool" }>
type Completed = Extract<Call["state"], { status: "completed" }>

// Notices about the window or manual edits stand beside a reply, which is one paragraph of JSON.
const paragraphs = (state: Completed) =>
  state.content.flatMap((item) => (item.type === "text" ? item.text.split("\n\n") : []))

function sourceOf(call: Call, state: Completed, packages: ReadonlyMap<string, string>): Source | undefined {
  if (!/^loginom_dock_node_(?:apply|read|wait|status|resume)$/.test(call.name)) return
  const receipt = state.metadata?.loginom
  const reply = paragraphs(state)
    .flatMap((part) => Option.toArray(decodeReply(part)))
    .at(-1)
  if (!reply || !isRecord(receipt) || receipt.operationId !== reply.operation_id) return
  const tables = [
    ...(reply.output.ports ?? []).flatMap((port) =>
      Option.match(decodeTable(port), { onNone: () => [], onSome: tableOf }),
    ),
    ...(reply.output.variable_ports ?? []).flatMap((port) =>
      Option.match(decodeVariables(port), { onNone: () => [], onSome: variablesOf }),
    ),
  ]
  if (!tables.length) return
  const { label, guid } = isRecord(receipt.node) ? receipt.node : {}
  const path = packages.get(reply.node?.workflow_id ?? "")
  return {
    id: reply.operation_id,
    node: typeof label === "string" && label.trim() ? label : "Результат расчёта",
    ...(typeof guid === "string" && { guid }),
    ...(path && { package: path }),
    at: DateTime.toEpochMillis(call.time.completed ?? call.time.created),
    tables,
  }
}

function tableOf(port: typeof RawTable.Type): Table[] {
  if (port.sample.some((row) => row.length !== port.schema.length)) return []
  const rows = port.sample.map((row) => row.map(cellOf))
  return [
    {
      port: port.port,
      columns: port.schema.map((column, index) =>
        columnOf(
          column,
          rows.map((row) => row[index]),
        ),
      ),
      rows,
      total: port.row_count,
      complete: port.sample_complete && rows.length === port.row_count,
      run: port.execution_id,
    },
  ]
}

/** Variables are a table of one row, so a main number is taken from them as from any other. */
function variablesOf(port: typeof RawVariables.Type): Table[] {
  if (!port.variables.length) return []
  const row = port.variables.map((variable) => cellOf(variable.cell))
  return [
    {
      port: port.port,
      columns: port.variables.map((variable, index) => columnOf(variable, [row[index]])),
      rows: [row],
      total: 1,
      complete: port.complete,
      run: port.execution_id,
      variables: true,
    },
  ]
}

function columnOf(column: typeof RawColumn.Type, cells: Cell[]): Column {
  // A variant column is what its values are, when they are all alike.
  const found = [...new Set(cells.flatMap((cell) => (cell.raw === null ? [] : [cell.type])))]
  const mixed = found.every((type) => type === "integer" || type === "real") ? "real" : "string"
  const declared = typeOf(column.type)
  const type =
    (declared === "integer" && found.includes("real") ? "real" : declared) ??
    (found.length === 1 ? found[0] : found.length ? mixed : "string")
  return { name: column.name, label: column.label ?? column.name, type }
}

function cellOf(cell: typeof RawCell.Type): Cell {
  const type = typeOf(cell.type) ?? typeOf(cell.cell_type) ?? "string"
  if (cell.is_null) return { type, raw: null }
  if (cell.value === "[redacted]") return { type, raw: cell.value, hidden: true }
  if (cell.non_finite) return { type: "real", raw: cell.non_finite }
  const value = (type === "real" ? cell.decimal : undefined) ?? cell.value ?? cell.display_text
  // Loginom could not say what it is, for example a variant of an unknown kind.
  if (value === undefined || value === null) return { type: "string", raw: "не распознано" }
  if (type === "datetime" && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(String(value)))
    return { type, raw: "", unread: true }
  if (type === "integer" && !/^-?\d+$/.test(String(value))) return { type: "real", raw: String(value) }
  return { type, raw: String(value) }
}
