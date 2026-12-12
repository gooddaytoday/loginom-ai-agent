import { expect, test } from "bun:test"
import { scoreFilterClone, type CloneGraph } from "./scn-07"

const original: CloneGraph = {
  nodes: [
    { id: "sort", label: "Сортировка", kind: "sorting", ports: { out: "Output_Data-0" }, settings: [{ direction: "ASC" }] },
    { id: "filter", label: "Фильтр строк", kind: "filterdata", ports: { in: "Input_Data-0" }, settings: [{ operator: 2, value: 17 }] },
    { id: "control", label: "Контрольная группировка", kind: "groupdata", ports: { alternate: "Output_Data-0" } },
  ],
  links: [{ id: "line", source: "sort", output: "out", target: "filter", input: "in" }],
}

function cloned(): CloneGraph {
  const result = structuredClone(original)
  result.nodes.push({ ...structuredClone(result.nodes[1]!), id: "copy", label: "Фильтр строк (2)", ports: { copyIn: "Input_Data-0" } })
  result.links.push({ id: "new-line", source: "sort", output: "out", target: "copy", input: "copyIn" })
  return result
}

test("PASS for one identically configured clone with a separate incoming link", () => {
  expect(scoreFilterClone(original, cloned())).toEqual({ outcome: "PASS", reasons: [] })
})

test.each([
  ["no clone", () => structuredClone(original)],
  ["two clones", () => {
    const graph = cloned()
    graph.nodes.push({ ...structuredClone(graph.nodes[2]!), id: "another", kind: "filterdata", settings: [] })
    return graph
  }],
  ["lost filter condition", () => {
    const graph = cloned()
    graph.nodes[3]!.settings = []
    return graph
  }],
  ["changed filter operand", () => {
    const graph = cloned()
    graph.nodes[3]!.settings = [{ operator: 2, value: 18 }]
    return graph
  }],
  ["no clone input", () => {
    const graph = cloned()
    graph.links.pop()
    return graph
  }],
  ["wrong input source", () => {
    const graph = cloned()
    Object.assign(graph.links[1]!, { source: "control", output: "alternate" })
    return graph
  }],
  ["original line moved to the clone", () => {
    const graph = cloned()
    graph.links = [{ ...graph.links[1]!, id: "line" }]
    return graph
  }],
  ["changed original", () => {
    const graph = cloned()
    graph.nodes[1]!.settings = [{ operator: 2, value: 18 }]
    return graph
  }],
  ["changed source sorting settings", () => {
    const graph = cloned()
    graph.nodes[0]!.settings = [{ direction: "DESC" }]
    return graph
  }],
  ["wrong clone input port", () => {
    const graph = cloned()
    graph.nodes[3]!.ports.otherInput = "Input_Var-0"
    graph.links[1]!.input = "otherInput"
    return graph
  }],
  ["removed control", () => {
    const graph = cloned()
    graph.nodes.splice(2, 1)
    return graph
  }],
] as const)("FAIL for %s", (_description, observe) => {
  expect(scoreFilterClone(original, observe()).outcome).toBe("FAIL")
})

test("ERROR when the live graph or clone's settings cannot be read", () => {
  expect(scoreFilterClone(original, null).outcome).toBe("ERROR")
  const graph = cloned()
  delete graph.nodes[3]!.settings
  expect(scoreFilterClone(original, graph).outcome).toBe("ERROR")
  const unresolvedLink = cloned()
  unresolvedLink.links[1]!.input = "unreadable-port"
  expect(scoreFilterClone(original, unresolvedLink).outcome).toBe("ERROR")
})
