import { expect, test } from "bun:test"
import type { Node, Snapshot } from "./contract"
import { rowFlow, settings, withSavedSettings } from "./settings"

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

  expect(settings(calc, t)).toEqual([{ label: "formula Share", value: "amount / total" }])
  expect(settings(join, t)).toEqual([{ label: "joinKeys", value: "store_id = id; date = date" }])
  expect(settings(sort, t)).toEqual([{ label: "sortedBy", value: "amount sort.descending, id" }])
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

test("a window diagram takes node settings from the saved package only for the same component", () => {
  const expressions = [{ name: "Share", expression: "1" }]

  const observed = "2026-11-27T00:00:00.000Z"

  const window: Snapshot = {
    source: "window",
    scope: "active_workflow",
    complete: false,
    observed_at: observed,
    package: { name: "Sales" },
    workflow: {
      document_id: "document",
      workflow_id: "workflow",
      navigation_path: [],
      nodes: [node("a", "bg-vendor-icon-calcdata"), node("b", "bg-vendor-icon-sorting")],
      links: [],
    },
  }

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

  const merged = withSavedSettings(window, saved)

  expect(merged.source === "window" && merged.workflow.nodes.map((item) => item.expressions)).toEqual([
    expressions,
    undefined,
  ])
})
