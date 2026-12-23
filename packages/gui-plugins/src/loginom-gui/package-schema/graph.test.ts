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
