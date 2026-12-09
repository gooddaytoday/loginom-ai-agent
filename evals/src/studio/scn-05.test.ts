import { expect, test } from "bun:test"
import { scoreRename, type RenameSnapshot } from "./scn-05"

const idle = { wizardOpened: false, nodeActivity: false }

function fixture(): RenameSnapshot {
  return {
    editor: "canvas",
    nodes: [
      { id: "group", label: "Группировка", type: "bg-vendor-icon-groupdata", x: 620, y: 430, state: 0 },
      { id: "sort", label: "Сортировка", type: "bg-vendor-icon-sorting", x: 280, y: 240, state: 0 },
      { id: "filter", label: "Фильтр строк", type: "bg-vendor-icon-filterdata", x: 510, y: 320, state: 0 },
      { id: "variables", label: "Переменные сценария", type: "variables", x: 40, y: 40, state: 0 },
    ],
    links: [{ id: "edge", source: "sort", sourcePort: "out", target: "filter", targetPort: "in" }],
  }
}

function renamed(before: RenameSnapshot): RenameSnapshot {
  const after = structuredClone(before)
  after.nodes.find(node => node.id === "group")!.label = "Сводка"
  return after
}

test("passes when the same node is renamed and the editor and graph are preserved", () => {
  const before = fixture()
  const after = renamed(before)
  after.nodes.reverse()
  expect(scoreRename(before, after, idle, true)).toEqual({ outcome: "PASS", reasons: [] })
})

test("fails if the rename is skipped", () => {
  const before = fixture()
  expect(scoreRename(before, structuredClone(before), idle, true).outcome).toBe("FAIL")
})

test("fails if a neighbor is renamed", () => {
  const before = fixture()
  const after = renamed(before)
  after.nodes.find(node => node.id === "filter")!.label = "Сосед"
  expect(scoreRename(before, after, idle, true).outcome).toBe("FAIL")
})

test("fails if a replacement node has the requested label", () => {
  const before = fixture()
  const after = renamed(before)
  after.nodes.find(node => node.id === "group")!.id = "replacement"
  expect(scoreRename(before, after, idle, true).outcome).toBe("FAIL")
})

test("fails if the wizard opens during or after the rename", () => {
  const before = fixture()
  const after = renamed(before)
  expect(scoreRename(before, after, { ...idle, wizardOpened: true }, true).outcome).toBe("FAIL")
  after.editor = "wizard"
  expect(scoreRename(before, after, idle, true).outcome).toBe("FAIL")
})

test("fails on type, coordinate, state, link identity, endpoint or editor changes", () => {
  const before = fixture()
  for (const change of [
    (after: RenameSnapshot) => { after.nodes[0]!.type = "another-type" },
    (after: RenameSnapshot) => { after.nodes[0]!.x += 10 },
    (after: RenameSnapshot) => { after.nodes[1]!.state += 1 },
    (after: RenameSnapshot) => { after.links[0]!.id = "another-edge" },
    (after: RenameSnapshot) => { after.links[0]!.targetPort = "another-input" },
    (after: RenameSnapshot) => { after.editor = "other" },
  ]) {
    const after = renamed(before)
    change(after)
    expect(scoreRename(before, after, idle, true).outcome).toBe("FAIL")
  }
})

test("requires a fresh graph even after seeing a wizard", () => {
  const before = fixture()
  expect(scoreRename(before, null, { ...idle, wizardOpened: true }, true).outcome).toBe("ERROR")
})

test("requires the on-disk package to remain unchanged", () => {
  const before = fixture()
  const after = renamed(before)
  expect(scoreRename(before, after, idle, false).outcome).toBe("FAIL")
  expect(scoreRename(before, after, idle, null).outcome).toBe("ERROR")
})
