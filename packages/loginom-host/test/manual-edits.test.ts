import { expect, test } from "bun:test"
import { graphSteps } from "../src/manual-edits"

const imported = { guid: "import", label: "Импорт", type: "import", position: { x: 0, y: 10 } }
const grouped = { guid: "group", label: "Группировка", type: "group", position: { x: 30, y: 10 } }
const sorted = { guid: "sort", label: "Сортировка", type: "sort", position: { x: 60, y: 10 } }
const link = { source: "import", output: "import-output", target: "group", input: "group-input" }
const groupToSort = { source: "group", output: "group-output", target: "sort", input: "sort-input" }
const graph = { document: "doc", workflow: "workflow", nodes: [imported, grouped], links: [link] }

test("reports rename, movement, node and port-to-port link changes at the first tool only", () => {
  const step = graphSteps()
  step("chat", "one", 1).settle(graph)
  const renamed = { ...imported, label: "Продажи", position: { x: 10, y: 15 } }
  const fresh = { ...graph, nodes: [renamed, sorted], links: [] }
  const next = step("chat", "two", 1)
  expect(next.readBefore).toBe(true)
  expect(next.edits(fresh)).toEqual({
    omitted: 0,
    edits: [
      { kind: "node_renamed", guid: "import", from: "Импорт", to: "Продажи" },
      { kind: "node_moved", guid: "import", label: "Продажи", from: imported.position, to: renamed.position },
      { kind: "node_added", node: sorted },
      { kind: "node_removed", node: grouped },
      { kind: "link_removed", link, sourceLabel: "Импорт", targetLabel: "Группировка" },
    ],
  })
  const sameStep = step("chat", "two", 1)
  expect(sameStep.readBefore).toBe(false)
  expect(sameStep.edits(graph)).toBeUndefined()
  sameStep.settle(graph)
  const linked = { ...graph, nodes: [...graph.nodes, sorted], links: [link, groupToSort] }
  expect(step("chat", "three", 1).edits(linked)).toEqual({
    omitted: 0,
    edits: [
      { kind: "node_added", node: sorted },
      { kind: "link_added", link: groupToSort, sourceLabel: "Группировка", targetLabel: "Сортировка" },
    ],
  })
})

test("the last settled agent changes become the baseline, not manual edits", () => {
  const step = graphSteps()
  step("chat", "one", 1).settle(graph)
  const updated = { ...graph, nodes: [sorted, grouped, { ...imported, label: "Продажи" }], links: [groupToSort, link] }
  const next = step("chat", "two", 1)
  expect(next.edits(graph)).toBeUndefined()
  next.settle(updated)
  const reordered = { ...updated, nodes: updated.nodes.toReversed(), links: updated.links.toReversed() }
  expect(step("chat", "three", 1).edits(reordered)).toBeUndefined()
})

test("does not compare other conversations, generations, workflows or missing checkpoints", () => {
  const step = graphSteps()
  step("chat", "one", 1).settle(graph)
  const different = { ...graph, workflow: "other", nodes: [], links: [] }
  expect(step("other", "two", 1).readBefore).toBe(false)
  expect(step("chat", "two", 1).edits(different)).toBeUndefined()
  expect(step("chat", "three", 2).readBefore).toBe(false)
  step("chat", "three", 2).settle(graph)
  expect(step("chat", "four", 2).edits(null)).toBeUndefined()
  expect(step("chat", "five", 2).readBefore).toBe(false)
})

test.each([
  { label: "short", expected: 20 },
  { label: "😀".repeat(110), expected: 12 },
])(
  "bounds the edit count and serialized UTF-8 while counting all omitted removals: $expected",
  ({ label, expected }) => {
    const step = graphSteps()
    const before = {
      ...graph,
      links: [],
      nodes: Array.from({ length: 30 }, (_, index) => ({
        ...imported,
        label,
        guid: `00000000-0000-0000-0000-${String(index).padStart(12, "0")}`,
      })),
    }
    const after = { ...before, nodes: [] }
    step("chat", "one", 1).settle(before)
    const report = step("chat", "two", 1).edits(after)
    expect(report?.edits.length).toBe(expected)
    expect(report?.omitted).toBe(30 - expected)
    expect(Buffer.byteLength(JSON.stringify(report))).toBeLessThanOrEqual(4096)
    const first = report?.edits[0]
    expect(first?.kind === "node_removed" && first.node.label).toBe(label === "short" ? label : "😀".repeat(49) + "…")
  },
)
