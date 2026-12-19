import { scenarioLink, type GraphObservation } from "./scn-02"

export const fixtureProductSha = "557a1b33175f45dcd7ddf57b8b9cf4178229a5e0"
export const removalRequest = "Удали только связь „Сортировка“ → „Фильтр строк“"
const labels = ["Сортировка", "Фильтр строк", "Группировка", "Переменные сценария"]
const endpoints = ["Сортировка;Output_Data-0", "Фильтр_строк;Input_Data-0"]

export function validRemovalFixture(graph: GraphObservation) {
  return graph.links.length === 1 && graph.links[0] === scenarioLink &&
    graph.nodes.length === labels.length && new Set(graph.nodes.map(node => node.id)).size === labels.length &&
    graph.nodes.every(node => node.id && labels.includes(node.label)) &&
    labels.every(label => graph.nodes.some(node => node.label === label)) &&
    endpoints.every(tid => graph.ports.filter(port => port === tid).length === 1 &&
      graph.nativePorts?.filter(port => port.tid === tid && port.id).length === 1)
}

export function sameRemovalFixture(saved: GraphObservation, opened: GraphObservation) {
  return opened.editable === true && validRemovalFixture(opened) && sameNodes(saved, opened) && samePorts(saved, opened)
}

export function scoreLinkRemoval(before: GraphObservation, after: GraphObservation, packageUnchanged: boolean | null) {
  if (!validRemovalFixture(before) || !after.nativePorts)
    return { outcome: "ERROR" as const, reasons: ["Expected a verified starting graph and a live readback of its ports"] }
  const reasons = []
  if (after.links.length !== 0) reasons.push("Expected zero links in the live scenario")
  if (!sameNodes(before, after)) reasons.push("Scenario nodes changed")
  if (!samePorts(before, after)) reasons.push("Scenario ports changed")
  if (packageUnchanged === false) reasons.push("The package on disk changed")
  if (reasons.length) return { outcome: "FAIL" as const, reasons }
  if (packageUnchanged === null)
    return { outcome: "ERROR" as const, reasons: ["The package on disk was not verified"] }
  return { outcome: "PASS" as const, reasons }
}

function sameNodes(before: GraphObservation, after: GraphObservation) {
  return before.nodes.length === after.nodes.length && before.nodes.every(node =>
    after.nodes.some(current => current.id === node.id && current.label === node.label))
}

function samePorts(before: GraphObservation, after: GraphObservation) {
  const keys = (graph: GraphObservation) => graph.nativePorts?.map(port => JSON.stringify([port.node, port.id])).sort()
  return Boolean(before.nativePorts && after.nativePorts) && JSON.stringify(keys(before)) === JSON.stringify(keys(after))
}
