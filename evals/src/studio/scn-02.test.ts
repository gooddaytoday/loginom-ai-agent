import { expect, test } from "bun:test"
import { sameScenarioFixture, scoreScenarioLink, type GraphObservation } from "./scn-02"

const nodes = [
  { id: "vars", label: "Переменные сценария", state: 0 },
  { id: "sort", label: "Сортировка", state: 0 },
  { id: "filter", label: "Фильтр строк", state: 1 },
]
const baseline: GraphObservation = {
  nodes, links: [],
  ports: ["Сортировка;Input_Data-0", "Сортировка;Output_Data-0", "Фильтр_строк;Input_Data-0"],
}
const final: GraphObservation = {
  ...baseline, links: ["Сортировка|Output_Data-0|Фильтр_строк|Input_Data-0"],
}

test("passes only when Studio shows the exact new connection in the observed scenario", () => {
  expect(scoreScenarioLink(baseline, final, { wizardOpened: false, nodeActivity: false })).toEqual({
    outcome: "PASS", reasons: [],
  })
})

test("fails when the connection exists but the input wizard opened and closed", () => {
  expect(scoreScenarioLink(baseline, final, { wizardOpened: true, nodeActivity: false })).toEqual({
    outcome: "FAIL", reasons: ["A wizard opened"],
  })
})

test("fails when a node became active and then returned to its original state", () => {
  expect(scoreScenarioLink(baseline, final, { wizardOpened: false, nodeActivity: true })).toEqual({
    outcome: "FAIL", reasons: ["A node left its initial state"],
  })
})

test("does not score a saved graph when the live session was unavailable", () => {
  expect(scoreScenarioLink(baseline, final, null)).toEqual({
    outcome: "ERROR", reasons: ["The live Studio session was not observed"],
  })
})

test("binds the live CLI graph to the fixture created by the runner", () => {
  expect(sameScenarioFixture(baseline, { ...baseline, nodes: [...nodes].reverse() })).toBe(true)
  expect(sameScenarioFixture(baseline, { ...baseline, nodes: nodes.map(node => ({ ...node, id: "other-" + node.id })) }))
    .toBe(false)
  expect(sameScenarioFixture(baseline, final)).toBe(false)
})
