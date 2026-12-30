import { expect, test } from "bun:test"
import { graphSteps, type ManualEdits } from "../src/manual-edits"

const imported = { guid: "import", label: "Импорт", type: "import", position: { x: 0, y: 10 } }
const grouped = { guid: "group", label: "Группировка", type: "group", position: { x: 30, y: 10 } }
const sorted = { guid: "sort", label: "Сортировка", type: "sort", position: { x: 60, y: 10 } }
const link = { source: "import", output: "import-output", target: "group", input: "group-input" }
const groupToSort = { source: "group", output: "group-output", target: "sort", input: "sort-input" }
const graph = { document: "doc", workflow: "workflow", nodes: [imported, grouped], links: [link] }

test("reports rename, movement, node and port-to-port link changes at the first tool only", () => {
  const step = graphSteps()
  step("chat", "one", 1).settle(null, graph)
  const renamed = { ...imported, label: "Продажи", position: { x: 10, y: 15 } }
  const fresh = { ...graph, nodes: [renamed, sorted], links: [] }
  const next = step("chat", "two", 1)
  expect(next.readBefore).toBe(true)
  expect(next.settle(fresh, fresh)).toEqual({
    omitted: 0,
    edits: [
      { kind: "node_renamed", guid: "import", from: "Импорт", to: "Продажи" },
      { kind: "node_moved", guid: "import", label: "Продажи", from: imported.position, to: renamed.position },
      { kind: "node_added", node: sorted },
      { kind: "node_removed", node: grouped },
      { kind: "link_removed", link, sourceLabel: "Импорт", targetLabel: "Группировка" },
    ],
  })
  next.delivered()
  const sameStep = step("chat", "two", 1)
  expect(sameStep.readBefore).toBe(false)
  expect(sameStep.settle(graph, graph)).toBeUndefined()
  const linked = { ...graph, nodes: [...graph.nodes, sorted], links: [link, groupToSort] }
  expect(step("chat", "three", 1).settle(linked, linked)).toEqual({
    omitted: 0,
    edits: [
      { kind: "node_added", node: sorted },
      { kind: "link_added", link: groupToSort, sourceLabel: "Группировка", targetLabel: "Сортировка" },
    ],
  })
})

test("the last settled agent changes become the baseline, not manual edits", () => {
  const step = graphSteps()
  step("chat", "one", 1).settle(null, graph)
  const updated = { ...graph, nodes: [sorted, grouped, { ...imported, label: "Продажи" }], links: [groupToSort, link] }
  expect(step("chat", "two", 1).settle(graph, updated)).toBeUndefined()
  const reordered = { ...updated, nodes: updated.nodes.toReversed(), links: updated.links.toReversed() }
  expect(step("chat", "three", 1).settle(reordered, reordered)).toBeUndefined()
})

test("combines carried and newer manual edits without counting tool changes", () => {
  const step = graphSteps()
  step("chat", "one", 1).settle(null, graph)
  const renamed = { ...imported, label: "Продажи" }
  const edited = { ...graph, nodes: [renamed, grouped] }
  const movedByTool = { ...edited, nodes: [{ ...renamed, position: { x: 15, y: 30 } }, grouped] }
  step("chat", "two", 1).settle(edited, movedByTool)

  const editedAgain = { ...movedByTool, nodes: [...movedByTool.nodes, sorted] }
  const next = step("chat", "three", 1)
  expect(next.readBefore).toBe(true)
  expect(next.settle(editedAgain, editedAgain)).toEqual({
    omitted: 0,
    edits: [
      { kind: "node_renamed", guid: "import", from: "Импорт", to: "Продажи" },
      { kind: "node_added", node: sorted },
    ],
  })
  next.delivered()
  expect(step("chat", "four", 1).settle(editedAgain, editedAgain)).toBeUndefined()
})

test("a lost write reply keeps queued edits but invalidates the comparison graph", () => {
  const step = graphSteps()
  step("chat", "one", 1).settle(null, graph)
  const edited = { ...graph, nodes: [{ ...imported, label: "Продажи" }, grouped] }
  step("chat", "two", 1).settle(edited, edited)
  step("chat", "three", 1).invalidateComparison()

  const afterWrite = { ...edited, nodes: [...edited.nodes, sorted] }
  const next = step("chat", "four", 1)
  expect(next.readBefore).toBe(false)
  expect(next.settle(afterWrite, afterWrite)).toEqual({
    edits: [{ kind: "node_renamed", guid: "import", from: "Импорт", to: "Продажи" }],
    omitted: 0,
  })
})

test("reads with one usable snapshot still detect manual edits once", () => {
  const step = graphSteps()
  step("chat", "one", 1).settle(null, graph)
  const edited = { ...graph, nodes: [{ ...imported, label: "Продажи" }, grouped] }
  const first = step("chat", "two", 1)
  expect(first.settle(null, edited, { stableRead: true })).toEqual({
    edits: [{ kind: "node_renamed", guid: "import", from: "Импорт", to: "Продажи" }],
    omitted: 0,
  })

  const editedAgain = { ...edited, nodes: [edited.nodes[0], grouped, sorted] }
  const next = step("chat", "three", 1)
  expect(next.settle(editedAgain, null, { stableRead: true })?.edits.map((edit) => edit.kind)).toEqual([
    "node_renamed", "node_added",
  ])
  next.delivered()
  expect(step("chat", "four", 1).settle(editedAgain, editedAgain, { stableRead: true })).toBeUndefined()
})

test.each([
  { condition: "a verified reopen", opened: true, guid: "import", carried: true },
  { condition: "an ordinary call", opened: false, guid: "import", carried: false },
  { condition: "a reopen without a shared node", opened: true, guid: "different", carried: false },
])("saved-workflow edit carry for $condition", ({ opened, guid, carried }) => {
  const step = graphSteps()
  const saved = { ...graph, savedWorkflow: "a".repeat(64), nodes: [imported], links: [] }
  const edited = { ...saved, nodes: [{ ...imported, label: "Продажи" }] }
  step("chat", "one", 1).settle(null, saved)
  step("chat", "two", 1).settle(edited, edited)
  const reopened = { ...edited, document: "other", workflow: "other", nodes: [{ ...edited.nodes[0], guid }] }
  const reopenedStep = step("chat", "three", 1)
  const expected: typeof ManualEdits.Type | undefined = carried
    ? { edits: [{ kind: "node_renamed", guid: "import", from: "Импорт", to: "Продажи" }], omitted: 0 }
    : undefined
  expect(reopenedStep.settle(null, reopened, { openedSavedPackage: opened })).toEqual(expected)
  expect(step("chat", "three", 1).settle(null, reopened)).toEqual(expected)
})

test("reopening a saved graph ignores rollback of unsaved nodes, positions and links", () => {
  const step = graphSteps()
  const saved = { ...graph, savedWorkflow: "a".repeat(64), matchesSaved: true }
  step("chat", "one", 1).settle(null, saved)
  const dirty = {
    ...saved, matchesSaved: false,
    nodes: [{ ...imported, position: { x: 10, y: 30 } }, sorted],
    links: [{ ...link, target: sorted.guid }],
  }
  step("chat", "two", 1).settle(saved, dirty)
  const reopened = { ...saved, document: "other", workflow: "other" }
  expect(step("chat", "three", 1).settle(null, reopened, { openedSavedPackage: true })).toBeUndefined()
})

test("a later confirmed save replaces the saved graph used after reopen", () => {
  const step = graphSteps()
  const saved = { ...graph, savedWorkflow: "a".repeat(64), matchesSaved: true }
  step("chat", "one", 1).settle(null, saved)
  const savedAgain = { ...saved, nodes: [{ ...imported, label: "Сохранённое имя" }, grouped] }
  step("chat", "two", 1).settle(saved, savedAgain)
  const dirty = { ...savedAgain, matchesSaved: false, nodes: [{ ...imported, label: "Несохранённое имя" }, grouped] }
  step("chat", "three", 1).settle(savedAgain, dirty)
  const reopened = { ...savedAgain, document: "other", workflow: "other" }
  expect(step("chat", "four", 1).settle(null, reopened, { openedSavedPackage: true })).toBeUndefined()
})

test("a reopen without a confirmed saved graph only carries edits already observed", () => {
  const step = graphSteps()
  const unknown = { ...graph, savedWorkflow: "a".repeat(64), matchesSaved: false }
  step("chat", "one", 1).settle(null, unknown)
  const edited = { ...unknown, nodes: [{ ...imported, label: "Продажи" }, grouped] }
  step("chat", "two", 1).settle(edited, edited)
  const reopened = { ...unknown, document: "other", workflow: "other", matchesSaved: true }
  expect(step("chat", "three", 1).settle(null, reopened, { openedSavedPackage: true })).toEqual({
    edits: [{ kind: "node_renamed", guid: "import", from: "Импорт", to: "Продажи" }],
    omitted: 0,
  })
})

test.each([
  { scope: "workflow", snapshot: { ...graph, workflow: "other" }, generation: 1 },
  { scope: "generation", snapshot: graph, generation: 2 },
])("never carries pending edits to a different $scope", ({ snapshot, generation }) => {
  const step = graphSteps()
  step("chat", "one", 1).settle(null, graph)
  const edited = { ...graph, nodes: [{ ...imported, label: "Продажи" }, grouped] }
  expect(step("chat", "two", 1).settle(edited, edited)?.edits).toHaveLength(1)
  expect(step("chat", "three", generation).settle(snapshot, snapshot)).toBeUndefined()
})

test("does not compare other conversations, generations, workflows or missing checkpoints", () => {
  const step = graphSteps()
  step("chat", "one", 1).settle(null, graph)
  const different = { ...graph, workflow: "other", nodes: [], links: [] }
  expect(step("other", "two", 1).readBefore).toBe(false)
  expect(step("chat", "two", 1).settle(different, different)).toBeUndefined()
  expect(step("chat", "three", 2).readBefore).toBe(false)
  step("chat", "three", 2).settle(null, graph)
  expect(step("chat", "four", 2).settle(null, null)).toBeUndefined()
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
    step("chat", "one", 1).settle(null, before)
    const report = step("chat", "two", 1).settle(after, after)
    expect(report?.edits.length).toBe(expected)
    expect(report?.omitted).toBe(30 - expected)
    expect(Buffer.byteLength(JSON.stringify(report))).toBeLessThanOrEqual(4096)
    const first = report?.edits[0]
    expect(first?.kind === "node_removed" && first.node.label).toBe(label === "short" ? label : "😀".repeat(49) + "…")
  },
)
