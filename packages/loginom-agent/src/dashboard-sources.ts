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
  schema: Schema.Array(RawColumn),
  row_count: Schema.Int,
  sample: Schema.Array(Schema.Array(RawCell)),
  sample_complete: Schema.Boolean,
})
const RawVariables = Schema.Struct({
  port: Schema.Int,
  fresh: Schema.Literal(true),
  complete: Schema.Boolean,
  variables: Schema.Array(Schema.Struct({ ...RawColumn.fields, cell: RawCell })),
})
const Reply = Schema.Struct({
  result_version: Schema.Literal("user-v1"),
  operation_id: Schema.NonEmptyString,
  state: Schema.Literal("settled"),
  status: Schema.Literal("SUCCEEDED"),
  output: Schema.Struct({
    ports: Schema.optional(Schema.Array(Schema.Unknown)),
    variable_ports: Schema.optional(Schema.Array(Schema.Unknown)),
  }),
})
const decodeReply = Schema.decodeUnknownOption(Schema.fromJsonString(Reply))
const decodeTable = Schema.decodeUnknownOption(RawTable)
const decodeVariables = Schema.decodeUnknownOption(RawVariables)

const types: ReadonlySet<string> = new Set(["integer", "real", "datetime", "boolean", "string"])
const typeOf = (type: unknown) => (typeof type === "string" && types.has(type) ? (type as Cell["type"]) : undefined)

/** Every operation of the conversation whose reply returned a table or variables, the latest last. */
export async function dashboardSources(history: AsyncIterable<readonly SessionMessage.MediaInfo[]>) {
  const sources = new Map<string, Source>()
  for await (const messages of history)
    for (const message of messages) {
      if (message.type !== "assistant") continue
      for (const part of message.content) {
        const source = part.type === "tool" ? sourceOf(part) : undefined
        if (!source) continue
        sources.delete(source.id)
        sources.set(source.id, source)
      }
    }
  return [...sources.values()]
}

type Call = Extract<Extract<SessionMessage.MediaInfo, { type: "assistant" }>["content"][number], { type: "tool" }>

function sourceOf(call: Call): Source | undefined {
  if (!/^loginom_dock_node_(?:apply|read|wait|status|resume)$/.test(call.name) || call.state.status !== "completed")
    return
  const receipt = call.state.metadata?.loginom
  // Notices about the window or manual edits stand beside the reply, which is one paragraph of JSON.
  const text = call.state.content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n\n")
  const reply = text
    .split("\n\n")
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
  const label = isRecord(receipt.node) ? receipt.node.label : undefined
  return {
    id: reply.operation_id,
    node: typeof label === "string" && label.trim() ? label : "Результат расчёта",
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
    },
  ]
}

function columnOf(column: typeof RawColumn.Type, cells: Cell[]): Column {
  // A variant column is what its values are, when they are all alike.
  const found = [...new Set(cells.flatMap((cell) => (cell.raw === null ? [] : [cell.type])))]
  const mixed = found.every((type) => type === "integer" || type === "real") ? "real" : "string"
  const type = typeOf(column.type) ?? (found.length === 1 ? found[0] : found.length ? mixed : "string")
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
  return { type, raw: String(value) }
}
