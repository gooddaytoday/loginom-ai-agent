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

test("a large diagram shrinks to be whole and a small one keeps its size", () => {
  expect(fitScale({ width: 2000, height: 400 }, { width: 400, height: 500 })).toBe(0.2)
  expect(fitScale({ width: 300, height: 1000 }, { width: 400, height: 500 })).toBe(0.5)
  expect(fitScale({ width: 300, height: 200 }, { width: 400, height: 500 })).toBe(1)
  expect(fitScale({ width: 300, height: 200 }, { width: 0, height: 0 })).toBe(1)
})
