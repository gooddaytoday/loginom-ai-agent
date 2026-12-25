import type { SessionMessageInfo } from "@opencode/client/promise"
import { expect, test } from "bun:test"
import { cellText, dashboardSource, inputRows, mainResult, nodeFacts, rowName, turnTable } from "./number-facts"
import type { Snapshot } from "./package-schema/contract"

const column = (name: string, type: string, index: number) => ({ index, name, label: name, type })
const text = (value: string) => ({ type: "string", value, is_null: false })
const integer = (value: number) => ({ type: "integer", value, is_null: false })

const table = (guid: string, rows: unknown[][], rowCount = rows.length) => [
  {
    index: 0,
    guid,
    rowCount,
    columnCount: 2,
    preview: { schema: [column("Город", "string", 0), column("Сумма", "integer", 1)], sample: rows, sampleComplete: true },
  },
]

const step = (id: string, type: string, ports: unknown, extra: Record<string, unknown> = {}) => ({
  type: "tool",
  id: `call-${id}`,
  name: "loginom_dock_node_apply",
  state: {
    status: "completed",
    input: {},
    metadata: {
      loginom: {
        v: 1,
        operationId: id,
        state: "settled",
        status: "SUCCEEDED",
        node: { guid: id, label: `Узел ${id}`, type },
        ports,
        ...extra,
      },
    },
  },
})

const user = (id: string) => ({ type: "user", id, text: "" })
const assistant = (id: string, content: unknown[], extra = {}) => ({
  type: "assistant",
  id,
  content: [...content, { type: "text", id: `${id}-text`, text: "Готово" }],
  ...extra,
})
const history = (...messages: unknown[]) => messages as SessionMessageInfo[]

const grouped = step("g", "transform.group_data", table("g-out", [[text("Тула"), integer(5220680)]], 24))
const source = step("i", "imports.text", table("i-out", [[text("Тула"), integer(10)]]))
const exported = step("e", "exports.excel", table("e-out", [[text("Тула"), integer(10)]]))

test("the table is the last result of the finished turn, never an import or an export", () => {
  const found = turnTable(history(user("u1"), assistant("a1", [source, grouped, exported])))

  expect(found).toMatchObject({
    messageID: "a1",
    partID: "call-g",
    node: { label: "Узел g" },
    port: 0,
    columns: ["Город", "Сумма"],
    rowCount: 24,
  })
  expect(found?.rows).toHaveLength(1)
})

test("a turn without a table of its own has no line", () => {
  expect(turnTable(history(user("u1"), assistant("a1", [source, exported])))).toBeUndefined()
  expect(turnTable(history(user("u1"), assistant("a1", [grouped]), user("u2"), assistant("a2", [])))).toBeUndefined()
  expect(turnTable(history(user("u1"), assistant("a1", [grouped], { error: { type: "aborted" } })))).toBeUndefined()
  expect(turnTable(history(user("u1"), assistant("a1", [grouped])), "u1")).toBeUndefined()
})

test("a dashboard is offered for a table of several rows, and not under the dashboard itself", () => {
  const page = { type: "tool", id: "call-page", name: "dashboard_page", state: { status: "completed", input: {}, metadata: {} } }
  const total = step("t", "transform.group_data", table("t-out", [[text("Всего"), integer(7)]]))
  expect(dashboardSource(history(user("u1"), assistant("a1", [source, grouped])))?.node.label).toBe("Узел g")
  expect(dashboardSource(history(user("u1"), assistant("a1", [total])))).toBeUndefined()
  expect(dashboardSource(history(user("u1"), assistant("a1", [grouped, page])))).toBeUndefined()
  expect(dashboardSource(history(user("u1"), assistant("a1", [grouped, page]), user("u2"), assistant("a2", [grouped])))?.node.label).toBe("Узел g")
})

test("a dashboard is offered for the result, not for the agent's own check of it", () => {
  const named = (id: string, label: string, count: number) => {
    const part = applied(id, "transform.group_data", count)
    part.state.metadata.loginom.node.label = label
    return part
  }
  const turn = history(user("u1"), assistant("a1", [named("r", "Итоги", 24), named("d", "Проверка: дубликаты", 5)]))

  expect(dashboardSource(turn)?.node.label).toBe("Итоги")
  // The line «Откуда эти числа» keeps naming what the turn showed last.
  expect(turnTable(turn)?.node.label).toBe("Проверка: дубликаты")
  expect(dashboardSource(history(user("u1"), assistant("a1", [named("d", "Проверка: дубликаты", 5)])))).toBeUndefined()
})

test("numbers are told from text by the cell type and grouped only when long", () => {
  expect(cellText(integer(5220680), "ru")).toEqual({ text: "5\u00a0220\u00a0680", number: true })
  expect(cellText(integer(2026), "ru")).toEqual({ text: "2026", number: true })
  expect(cellText({ type: "real", decimal: "1234567.5", is_null: false }, "ru").text).toBe("1\u00a0234\u00a0567,5")
  const share = { type: "real", decimal: "25.018005317314984", is_null: false }
  expect(cellText(share, "ru").text).toBe("25,02")
  expect(cellText(share, "ru", true).text).toBe("25,018005317314984")
  expect(cellText({ type: "real", decimal: "0.00123456", is_null: false }, "ru").text).toBe("0,001235")
  expect(cellText({ type: "variant", cell_type: "integer", value: 7, is_null: false }, "ru").number).toBe(true)
  expect(cellText({ type: "real", display_text: "1 234,50", is_null: false }, "ru")).toEqual({ text: "1 234,50", number: true })
  expect(cellText(text("2026"), "ru")).toEqual({ text: "2026", number: false })
  expect(cellText({ type: "integer", is_null: true }, "ru")).toEqual({ text: "—", number: false })
  expect(rowName([text("Тула"), integer(10)], "ru")).toBe("Тула")
  expect(rowName([integer(10)], "ru")).toBeUndefined()
})

const node = (guid: string, type: string) => ({ guid, label: `Узел ${guid}`, type, position: null, ports: [] })
const link = (from: string, to: string, rows?: number) => ({
  source: { node_guid: from, port_guid: `${from}-out`, kind: "data", index: 0 },
  target: { node_guid: to, port_guid: `${to}-in`, kind: "data", index: 0 },
  ...(rows === undefined ? {} : { last_execution_row_count: rows }),
})
const snapshot = (rows?: number) =>
  ({
    source: "window",
    workflow: { nodes: [node("i", "imports.text"), node("g", "transform.group_data")], links: [link("i", "g", rows)] },
  }) as unknown as Snapshot

test("the rows entering a node come from the receipt of the node before it, and only when they still agree", () => {
  const messages = history(user("u1"), assistant("a1", [source, grouped]))
  const facts = nodeFacts(snapshot(1), "g")

  expect(facts?.node.label).toBe("Узел g")
  expect(inputRows(messages, facts!.inputs[0]!)).toMatchObject({ rowCount: 1, columns: ["Город", "Сумма"] })
  expect(inputRows(messages, nodeFacts(snapshot(7), "g")!.inputs[0]!)).toBeUndefined()
  expect(nodeFacts(snapshot(), "нет")).toBeUndefined()
})

const rows = (guid: string, count: number) => table(`${guid}-out`, [[text("Тула"), integer(1)]], count)
const applied = (id: string, type: string, count: number) => step(id, type, rows(id, count))
/** An export node wired to `from` by the call that made it. */
const written = () => step("x", "exports.excel", [], { export: { node: { nodeId: "x" } } })
const wired = (from: string) => {
  const part = written()
  return {
    ...part,
    state: { ...part.state, input: { inputs: [{ source: { node_id: from }, output: 0, input: 0 }] } },
  }
}
const scenario = [
  applied("i", "imports.text", 90),
  applied("g", "transform.group_data", 24),
  applied("c", "transform.calc_data", 1),
  applied("u", "transform.union_data", 25),
  applied("check", "transform.calc_data", 1),
]

test("the result is the table the person saw, not the checking node read last", () => {
  expect(turnTable(history(user("u1"), assistant("a1", scenario)))?.node.label).toBe("Узел u")
  // What feeds the exported file wins over a later, longer table.
  const later = [...scenario, applied("big", "transform.sort_data", 500), wired("g")]
  expect(turnTable(history(user("u1"), assistant("a1", later)))?.node.label).toBe("Узел g")
  // The link may have been made in an earlier turn than the last export.
  const messages = history(user("u1"), assistant("a1", [wired("g")]), user("u2"), assistant("a2", [...scenario, written()]))
  expect(turnTable(messages)?.node.label).toBe("Узел g")
  // With only one-row results the last one is the answer.
  expect(mainResult(history(assistant("a1", [applied("c", "transform.calc_data", 1), applied("check", "transform.calc_data", 1)])))?.node.label).toBe("Узел check")
})
