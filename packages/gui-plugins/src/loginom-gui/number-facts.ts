import { dashboardPageTool } from "@loginom-ai-agent/loginom-agent/dashboard-page"
import type { SessionMessageInfo } from "@opencode/client/promise"
import { Schema } from "effect"
import { decodeNodeOutput, deliveredRows, type OutputRows } from "./node-output"
import { guid, type Snapshot } from "./package-schema/contract"
import { locateNode } from "./package-schema/machine"

// «Откуда это число»: a table the program draws from the receipts of one node, so the node of every number is known.

export const NumberHint = Schema.Struct({ seen: Schema.Boolean })

export type Cell = OutputRows[number][number]

const sameGuid = (left: string, right: string) => (guid(left) ?? left) === (guid(right) ?? right)

/** The successful node results in a stretch of the conversation, in order. */
function tables(messages: readonly SessionMessageInfo[]) {
  return messages.flatMap((message) =>
    message.type !== "assistant"
      ? []
      : message.content.flatMap((part) => {
          if (part.type !== "tool" || part.state.status !== "completed" || !part.name.startsWith("loginom_dock_"))
            return []
          const output = decodeNodeOutput(part.state.metadata?.loginom)
          const node = output?.node

          if (!node) return []

          return output.ports.flatMap((port) => {
            const columns = port.details?.columns ?? port.preview?.schema

            if (!columns?.length || !port.rowCount) return []

            return [
              {
                messageID: message.id,
                partID: part.id,
                node,
                port: port.index,
                portGuid: port.guid,
                columns: columns.map((column) => column.label || column.name),
                rows: deliveredRows(port) ?? port.preview?.sample ?? [],
                rowCount: port.rowCount,
              },
            ]
          })
        }),
  )
}

export type NumberTable = ReturnType<typeof tables>[number]

function visible(messages: readonly SessionMessageInfo[], revertID?: string) {
  const end = messages.findIndex((message) => message.id === revertID)

  return end === -1 ? messages : messages.slice(0, end)
}

const wiring = Schema.Struct({ inputs: Schema.Array(Schema.Struct({ source: Schema.Struct({ node_id: Schema.String }) })) })
const exportedNode = Schema.Struct({ export: Schema.Struct({ node: Schema.Struct({ nodeId: Schema.String }) }) })
const producer = Schema.Struct({ node: Schema.Struct({ guid: Schema.String }) })

/** The node feeding the latest file exported in `stretch`, when the call that wired the export names it. */
function exportedFrom(history: readonly SessionMessageInfo[], stretch: readonly SessionMessageInfo[]) {
  const calls = (messages: readonly SessionMessageInfo[]) =>
    messages.flatMap((message) =>
      message.type !== "assistant"
        ? []
        : message.content.flatMap((part) =>
            part.type === "tool" && part.state.status === "completed" && part.name.startsWith("loginom_dock_")
              ? [{ input: part.state.input, receipt: part.state.metadata?.loginom }]
              : [],
          ),
    )
  const exported = calls(stretch).findLast((call) => Schema.is(exportedNode)(call.receipt))?.receipt

  if (!Schema.is(exportedNode)(exported)) return
  const target = exported.export.node.nodeId

  for (const call of calls(history).toReversed()) {
    if (!Schema.is(wiring)(call.input) || !call.input.inputs.length) continue
    const node = Schema.is(exportedNode)(call.receipt)
      ? call.receipt.export.node.nodeId
      : Schema.is(producer)(call.receipt)
        ? call.receipt.node.guid
        : undefined

    if (node && sameGuid(node, target)) return call.input.inputs[0]!.source.node_id
  }
}

/**
 * The result the person saw, among those of `stretch`: what feeds the exported file, else the last one with more than
 * one row (a total or a check is a single row), else the last one. Sources and exports are no results.
 */
export function mainResult(history: readonly SessionMessageInfo[], stretch = history, counts = (_: NumberTable) => true) {
  const results = tables(stretch).filter((table) => !/^(imports|exports)\./.test(table.node.type) && counts(table))
  const fed = exportedFrom(history, stretch)

  const picked =
    results.findLast((table) => fed !== undefined && sameGuid(table.node.guid, fed)) ??
    results.findLast((table) => table.rowCount > 1) ??
    results.at(-1)

  // The first output of the node is its main one.
  return picked && results.find((table) => table.partID === picked.partID)
}

/** The result of the finished last turn, among the tables that `counts` admits. */
export function turnTable(
  messages: readonly SessionMessageInfo[],
  revertID?: string,
  counts?: (table: NumberTable) => boolean,
) {
  const shown = visible(messages, revertID)
  const turn = shown.slice(shown.findLastIndex((message) => message.type === "user") + 1)
  const answer = turn.findLast((message) => message.type === "assistant")

  if (!answer || answer.error || !answer.content.some((part) => part.type === "text" && part.text.trim())) return

  return mainResult(shown, turn, counts)
}

/** The table a dashboard can show; undefined when the turn has already made the dashboard. */
export function dashboardSource(messages: readonly SessionMessageInfo[], revertID?: string) {
  const shown = visible(messages, revertID)
  const turn = shown.slice(shown.findLastIndex((message) => message.type === "user") + 1)
  const made = turn.some(
    (message) =>
      message.type === "assistant" &&
      message.content.some(
        (part) => part.type === "tool" && part.name === dashboardPageTool && part.state.status === "completed",
      ),
  )
  // The agent names its own checks so, and `finalNodes` of a package skips them the same way.
  const result = (table: NumberTable) => !table.node.label.startsWith("Проверка:")
  const found = made ? undefined : turnTable(messages, revertID, result)

  // A single row has nothing to compare or to follow over time.
  return found && found.rowCount > 1 ? found : undefined
}

/** `exact` keeps every digit: the table is for reading, the panel of one number shows it whole. */
export function cellText(cell: Cell, locale: string, exact = false) {
  if (cell.is_null) return { text: "—", number: false }
  const type = cell.cell_type ?? cell.type
  const number = type === "integer" || type === "real"
  const value = cell.non_finite ?? (number ? cell.decimal : undefined) ?? cell.value ?? cell.display_text
  const raw = value === undefined || value === null ? "—" : String(value)

  if (!number || !/^-?\d+(\.\d+)?$/.test(raw)) return { text: raw, number: number && raw !== "—" }

  // Years and codes stay whole; the string keeps every digit of a long value.
  const digits = exact
    ? { maximumFractionDigits: 20 }
    : Math.abs(Number(raw)) < 1
      ? { maximumSignificantDigits: 4 }
      : { maximumFractionDigits: 2 }
  const format = new Intl.NumberFormat(locale, { useGrouping: "min2", ...digits })

  return { text: format.format(raw as Intl.StringNumericLiteral), number }
}

/** What a row is about: its first two values that are not numbers. */
export function rowName(row: readonly Cell[], locale: string) {
  return (
    row
      .filter((cell) => !cell.is_null)
      .map((cell) => cellText(cell, locale))
      .filter((cell) => !cell.number)
      .slice(0, 2)
      .map((cell) => cell.text)
      .join(" · ") || undefined
  )
}

/** The node on the diagram and the data links entering it; undefined when the diagram does not have it. */
export function nodeFacts(snapshot: Snapshot, nodeGuid: string) {
  const found = locateNode(snapshot, nodeGuid)

  if (!found) return
  const graph = snapshot.source === "window" ? snapshot.workflow : found.path.at(-1)!
  const node = graph.nodes[found.selected]!

  const inputs = graph.links.flatMap((link) => {
    const { source, target } = link

    if (!node.guid || target.node_guid !== node.guid || target.kind !== "data" || !source.node_guid) return []

    return [
      {
        guid: source.node_guid,
        label: graph.nodes.find((item) => item.guid === source.node_guid)?.label,
        portGuid: source.port_guid,
        port: source.index,
        rowCount: link.last_execution_row_count,
      },
    ]
  })

  return { graph, node, inputs }
}

export type NodeInput = NonNullable<ReturnType<typeof nodeFacts>>["inputs"][number]

/** The first rows of an input, from the latest receipt of the node before. Nothing is read for this. */
export function inputRows(messages: readonly SessionMessageInfo[], input: NodeInput, revertID?: string) {
  const table = tables(visible(messages, revertID)).findLast(
    (table) =>
      sameGuid(table.node.guid, input.guid) &&
      (input.portGuid ? sameGuid(table.portGuid, input.portGuid) : table.port === input.port),
  )

  // A count that no longer matches the last run means the receipt is out of date.
  if (!table?.rows.length || (input.rowCount !== undefined && input.rowCount !== table.rowCount)) return

  return { columns: table.columns, rows: table.rows.slice(0, 5), rowCount: table.rowCount }
}
