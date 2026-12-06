import { expect, test } from "bun:test"
import { scoreLinkRemoval } from "./scn-03"

const before = {
  nodes: [
    { id: "sort", label: "Сортировка", state: 0 },
    { id: "filter", label: "Фильтр строк", state: 0 },
    { id: "group", label: "Группировка", state: 0 },
    { id: "variables", label: "Переменные сценария", state: 0 },
  ],
  links: ["Сортировка|Output_Data-0|Фильтр_строк|Input_Data-0"],
  ports: ["Сортировка;Output_Data-0", "Фильтр_строк;Input_Data-0"],
  nativePorts: [
    { node: "sort", id: "source", tid: "Сортировка;Output_Data-0" },
    { node: "filter", id: "target", tid: "Фильтр_строк;Input_Data-0" },
  ],
}

test("removing the sole line with its nodes and ports intact passes", () => {
  expect(scoreLinkRemoval(before, { ...before, links: [] }, true).outcome).toBe("PASS")
})

test("keeping the link, deleting a node, replacing a port or saving each fails independently", () => {
  const removed = { ...before, links: [] }
  expect(scoreLinkRemoval(before, before, true).reasons).toEqual(["Expected zero links in the live scenario"])
  expect(scoreLinkRemoval(before, { ...removed, nodes: removed.nodes.slice(0, -2).concat(removed.nodes.at(-1)!) }, true).reasons)
    .toEqual(["Scenario nodes changed"])
  expect(scoreLinkRemoval(before, { ...removed, nativePorts: [
    { ...removed.nativePorts[0]!, id: "replacement" }, removed.nativePorts[1]!,
  ] }, true).reasons).toEqual(["Scenario ports changed"])
  expect(scoreLinkRemoval(before, removed, false).reasons).toEqual(["The package on disk changed"])
  expect(scoreLinkRemoval(before, removed, null).outcome).toBe("ERROR")
  expect(scoreLinkRemoval(removed, removed, true).outcome).toBe("ERROR")
})
