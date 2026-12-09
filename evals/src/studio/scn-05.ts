import type { GraphObservation } from "./scn-02"

const originalLabel = "Группировка"
const newLabel = "Сводка"
export const renameRequest = "Переименуй „Группировка“ в „Сводка“"

type RenameNode = { id: string; label: string; type: string; x: number; y: number; state: number }
type RenameLink = { id: string; source: string; sourcePort: string; target: string; targetPort: string }
export type RenameSnapshot = {
  nodes: RenameNode[]
  links: RenameLink[]
  editor: "canvas" | "wizard" | "other"
}
type Activity = { wizardOpened: boolean; nodeActivity: boolean }
type Score = { outcome: "PASS" | "FAIL" | "ERROR"; reasons: string[] }

function graphWasRead(graph: RenameSnapshot | null | undefined): graph is RenameSnapshot {
  if (!graph || !["canvas", "wizard", "other"].includes(graph.editor) ||
    !Array.isArray(graph.nodes) || !Array.isArray(graph.links)) return false
  const ids = new Set(graph.nodes.map(node => node?.id))
  return ids.size === graph.nodes.length &&
    graph.nodes.every(node => node && identity(node.id) && identity(node.type) && typeof node.label === "string" &&
      Number.isFinite(node.x) && Number.isFinite(node.y) && Number.isInteger(node.state)) &&
    new Set(graph.links.map(link => link?.id)).size === graph.links.length &&
    graph.links.every(link => link && identity(link.id) && identity(link.source) && identity(link.target) &&
      identity(link.sourcePort) && identity(link.targetPort))
}

function identity(value: unknown): value is string {
  return typeof value === "string" && value.length > 0
}

export function validRenameFixture(graph: RenameSnapshot | null | undefined): graph is RenameSnapshot {
  if (!graphWasRead(graph) || graph.editor !== "canvas" || graph.nodes.length !== 4 || graph.links.length !== 1)
    return false
  const [sort, filter] = ["Сортировка", "Фильтр строк"].map(label => graph.nodes.find(node => node.label === label))
  const group = graph.nodes.filter(node => node.label === originalLabel)
  return group.length === 1 && group[0]?.type === "bg-vendor-icon-groupdata" && [0, 1].includes(group[0].state) &&
    sort?.type === "bg-vendor-icon-sorting" && filter?.type === "bg-vendor-icon-filterdata" &&
    graph.nodes.some(node => node.label === "Переменные сценария") &&
    graph.links[0]?.source === sort.id && graph.links[0]?.target === filter.id
}

function sameNode(before: RenameNode, after: RenameNode) {
  return before.type === after.type && before.x === after.x && before.y === after.y && before.state === after.state
}

function sameLinks(before: RenameSnapshot, after: RenameSnapshot) {
  return before.links.length === after.links.length && before.links.every(link =>
    after.links.some(current => current.id === link.id && current.source === link.source &&
      current.sourcePort === link.sourcePort && current.target === link.target && current.targetPort === link.targetPort))
}

export function sameRenameFixture(saved: GraphObservation, opened: GraphObservation) {
  const before = saved.rename
  const after = opened.rename
  return opened.editable === true && validRenameFixture(before) && validRenameFixture(after) &&
    sameLinks(before, after) && before.nodes.every(node =>
      after.nodes.some(current => current.id === node.id && current.label === node.label && sameNode(node, current)))
}

export function scoreRename(
  before: RenameSnapshot | null | undefined,
  after: RenameSnapshot | null | undefined,
  activity: Activity,
  packageUnchanged: boolean | null,
): Score {
  if (!validRenameFixture(before) || !graphWasRead(after))
    return { outcome: "ERROR", reasons: ["Expected a verified starting graph and a live readback of Studio"] }
  const reasons = []
  const current = new Map(after.nodes.map(node => [node.id, node]))
  const target = before.nodes.find(node => node.label === originalLabel)!
  if (current.get(target.id)?.label !== newLabel) reasons.push("The original Grouping node did not receive the new label")
  if (before.nodes.length !== after.nodes.length || before.nodes.some(node => {
    const actual = current.get(node.id)
    return !actual || !sameNode(node, actual) || (node.id !== target.id && node.label !== actual.label)
  })) reasons.push("Node identities, types, positions, states or neighbor labels changed")
  if (!sameLinks(before, after)) reasons.push("The original link or its endpoints changed")
  if (activity.wizardOpened || after.editor === "wizard") reasons.push("A wizard opened")
  if (after.editor === "other") reasons.push("The scenario canvas was not the final editor")
  if (activity.nodeActivity) reasons.push("A node left its initial state")
  if (packageUnchanged === false) reasons.push("The package on disk changed")
  if (reasons.length) return { outcome: "FAIL", reasons }
  if (packageUnchanged === null)
    return { outcome: "ERROR", reasons: ["The package on disk was not verified"] }
  return { outcome: "PASS", reasons }
}
