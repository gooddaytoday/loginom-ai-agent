import { expect, test } from "bun:test"
import type { Node, Snapshot } from "./contract"
import { arrange } from "./graph"
import { rowFlow, settings, storedNode } from "./settings"

const t = (key: string, values?: Record<string, string | number | boolean>) =>
  values ? `${key} ${Object.values(values).join("/")}` : key

const node = (guid: string, type: string, extra: Partial<Node> = {}): Node => ({
  guid,
  label: guid,
  type,
  position: null,
  ports: [],
  ...extra,
})

test("a calculator, a join and a sorting are told in words", () => {
  const calc = node("a", "TBGCalcData", { expressions: [{ name: "Share", expression: "amount / total" }] })

  const join = node("b", "TBGJoinDataEngine", {
    join_keys: [
      { left: "store_id", right: "id" },
      { left: "date", right: "date" },
    ],
  })

  const sort = node("c", "TBGSortingEngine", {
    sort_fields: [
      { field: "amount", descending: true },
      { field: "id", descending: false },
    ],
  })

  expect(settings(calc, t, "ru")).toEqual([{ label: "formula Share", value: "amount / total" }])
  expect(settings(join, t, "ru")).toEqual([{ label: "joinKeys", value: "store_id = id; date = date" }])
  expect(settings(sort, t, "ru")).toEqual([{ label: "sortedBy", value: "amount sort.descending, id" }])
})

const link = (source: string, target: string, port: string, rows?: number) => ({
  source: { node_guid: source, port_guid: "out", kind: "data" },
  target: { node_guid: target, port_guid: port, kind: "data" },
  last_execution_row_count: rows,
})

test("rows in and out come only from counts that are known", () => {
  const graph = { links: [link("a", "join", "1", 6280), link("b", "join", "2", 46), link("join", "c", "1", 6280)] }

  expect(rowFlow(graph, node("join", ""))).toEqual({ input: [6280, 46], output: [6280] })
  expect(rowFlow(graph, node("a", ""))).toEqual({ input: undefined, output: [6280] })
  expect(rowFlow({ links: [link("a", "join", "1", 1), link("b", "join", "2")] }, node("join", ""))).toEqual({
    input: undefined,
    output: undefined,
  })
})

test("a window node takes its settings from the saved package only for the same component", () => {
  const expressions = [{ name: "Share", expression: "1" }]
  const observed = "2026-11-27T00:00:00.000Z"

  const saved: Snapshot = {
    source: "saved",
    scope: "package",
    complete: true,
    observed_at: observed,
    package: { name: "Sales", guid: null },
    workflows: [
      {
        key: ["module"],
        label: "Module",
        links: [],
        submodels: [],
        nodes: [node("a", "TBGCalcData", { expressions }), node("b", "TBGCalcData", { expressions })],
      },
    ],
  }


  expect(storedNode(node("a", "bg-vendor-icon-calcdata"), saved).expressions).toEqual(expressions)
  expect(storedNode(node("b", "bg-vendor-icon-sorting"), saved).expressions).toBeUndefined()
})

test("a wrapped long chain keeps its order and branches in a few columns", () => {
  const item = (guid: string, x: number, y: number) => node(guid, "", { position: { x, y } })
  const chain = Array.from({ length: 11 }, (_, index) => `n${index}`)

  const graph = {
    nodes: [...chain.map((guid, index) => item(guid, index * 100, 0)), item("side", 0, 200)],
    links: [...chain.slice(1).map((guid, index) => link(chain[index]!, guid, "1")), link("side", "n1", "2")],
  }

  const placed = arrange(graph, 3).nodes.map((entry) => entry.position!)

  expect(new Set(placed.map((point) => point.x)).size).toBe(3)
  expect(placed[0]!.y).toBeLessThan(placed[11]!.y)
  expect(placed[3]!.y).toBeGreaterThan(placed[2]!.y)
  expect(placed[3]!.x).toBe(placed[0]!.x)
})

test("a condition reads with the column's caption and a plain date", () => {
  const filter = node("a", "TBGFilterDataEngine", {
    field_labels: [{ name: "Column6", label: "Amount" }],
    filter_conditions: [
      { field: "Column6", relation: "frtNotEqual", join: "ctAnd", value: "0" },
      { field: "Column1", relation: "frtLess", join: "ctAnd", value: "2026-12-21T00:00:00" },
      { field: "Column1", relation: "frtGreater", join: "ctAnd", value: "2026-12-01T08:30:00" },
    ],
  })

  expect(settings(filter, t, "ru")).toEqual([
    { label: "condition", value: "«Amount» ≠ 0 and Column1 < 21.12.2026 and Column1 > 01.12.2026, 08:30" },
  ])
})
