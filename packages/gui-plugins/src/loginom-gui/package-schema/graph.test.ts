import { expect, test } from "bun:test"
import { buildDiagram, cardWidth, fitScale } from "./graph"

test("the country diversity package's close summary and CSV positions keep a gap without changing their rows", () => {
  const [csv, summary] = buildDiagram({
    nodes: [
      { guid: "csv", label: "CSV", type: "TBGExportTextFile", ports: [], position: { x: 544, y: 192 } },
      { guid: "summary", label: "Summary", type: "TBGGroupDataEngine", ports: [], position: { x: 400, y: 208 } },
    ],
    links: [],
  }).nodes

  expect(csv.x - (summary.x + cardWidth)).toBeGreaterThan(0)
  expect(summary.y - csv.y).toBe(16)
})

test("a diagram shrinks to the panel's width, but never below a readable size", () => {
  expect(fitScale({ width: 500 }, 400)).toBe(0.8)
  expect(fitScale({ width: 3000 }, 400)).toBe(0.6)
  expect(fitScale({ width: 300 }, 400)).toBe(1)
  expect(fitScale({ width: 300 }, 0)).toBe(1)
})

test("inside a saved submodel the links to its input and output are drawn", () => {
  const port = (guid: string, direction: "input" | "output") => ({ guid, direction, kind: "workflow" as const, index: 0, name: "" })
  const parent = { guid: "block", label: "Подготовка продаж", type: "", position: null, ports: [port("in", "input"), port("out", "output")] }
  const filter = { guid: "filter", label: "Отбор", type: "", position: { x: 0, y: 0 }, ports: [port("source", "input"), port("rows", "output")] }
  // Loginom gives the two boundary nodes of every submodel these GUIDs; their ports carry the GUIDs of the submodel's own.
  const links = [
    { source: { node_guid: "da493381-d79a-3458-8192-b3fa1602118b", port_guid: "in" }, target: { node_guid: "filter", port_guid: "source" } },
    { source: { node_guid: "filter", port_guid: "rows" }, target: { node_guid: "0227b0f2-f56a-3ccd-9002-2addf19da5bb", port_guid: "out" } },
  ]
  const diagram = buildDiagram({ nodes: [filter], links }, parent)

  expect(diagram.links.map(({ source, target }) => [source.entry.node.boundary_role, target.entry.node.boundary_role])).toEqual([
    ["input", undefined],
    [undefined, "output"],
  ])
})
