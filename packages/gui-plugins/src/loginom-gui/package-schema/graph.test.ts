import { expect, test } from "bun:test"
import { buildDiagram, cardWidth } from "./graph"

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
