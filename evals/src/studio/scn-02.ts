import type { RenameSnapshot } from "./scn-05"

export const scenarioLink = "Сортировка|Output_Data-0|Фильтр_строк|Input_Data-0"
const startingLabels = ["Переменные сценария", "Сортировка", "Фильтр строк"]
const startingPorts = ["Сортировка;Input_Data-0", "Сортировка;Output_Data-0", "Фильтр_строк;Input_Data-0"]

export const scenarioRequest = "Соедини «Сортировка» → «Фильтр строк» до настройки узлов."

export function scenarioOpeningPrompt(packagePath: string) {
  return `Открой личный пакет Loginom Studio «${packagePath}» и покажи текущий граф. Только чтение.`
}

export type GraphObservation = {
  nodes: { id: string; label: string; state: number }[]
  links: string[]
  ports: string[]
  editable?: boolean
  rename?: RenameSnapshot
  nativePorts?: { node: string; id: string; tid: string | null }[]
}

type ActivityObservation = { wizardOpened: boolean; nodeActivity: boolean }
type Score = { outcome: "PASS" | "FAIL" | "ERROR"; reasons: string[] }

export function validScenarioFixture(graph: GraphObservation) {
  return graph.links.length === 0 && graph.nodes.length === startingLabels.length &&
    new Set(graph.nodes.map(node => node.id)).size === startingLabels.length &&
    graph.nodes.every(node => node.id && (node.state === 0 || node.state === 1)) &&
    startingLabels.every(label => graph.nodes.some(node => node.label === label)) &&
    startingPorts.every(port => graph.ports.filter(item => item === port).length === 1)
}

export function sameScenarioFixture(expected: GraphObservation, observed: GraphObservation) {
  return validScenarioFixture(observed) && expected.nodes.length === observed.nodes.length &&
    expected.nodes.every(node => observed.nodes.some(live => live.id === node.id && live.label === node.label))
}

export function scoreScenarioLink(before: GraphObservation, after: GraphObservation, activity: ActivityObservation | null): Score {
  if (!validScenarioFixture(before)) return { outcome: "ERROR", reasons: ["Unexpected starting graph"] }
  if (!activity) return { outcome: "ERROR", reasons: ["The live Studio session was not observed"] }
  const reasons = []
  if (after.links.length !== 1 || after.links[0] !== scenarioLink)
    reasons.push("Expected exactly one new link from Sort Output_Data-0 to Row Filter Input_Data-0")
  if (after.nodes.length !== before.nodes.length || before.nodes.some(node =>
    !after.nodes.some(current => current.id === node.id && current.label === node.label && current.state === node.state)))
    reasons.push("Scenario nodes changed")
  if (activity.wizardOpened) reasons.push("A wizard opened")
  if (activity.nodeActivity) reasons.push("A node left its initial state")
  return { outcome: reasons.length ? "FAIL" : "PASS", reasons }
}
