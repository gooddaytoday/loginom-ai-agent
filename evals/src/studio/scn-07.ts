import { isDeepStrictEqual } from "node:util"

export const cloneFixtureProductSha = "2ccdcb90fa4bcf9a317fab0d65db6b428ce2946e"
export const cloneSourceName = "score-sample.csv"
export const cloneRequest = "Клонируй фильтр вместе с настройками и входящей связью."

export type CloneGraph = {
  nodes: { id: string; label: string; kind: string; ports: Record<string, string>; settings?: unknown[] }[]
  links: { id: string; source: string; output: string; target: string; input: string }[]
}

export function validCloneFixture(graph: CloneGraph | null) {
  if (!complete(graph) || graph.nodes.length !== 5 || graph.links.length !== 2) return false
  const filter = graph.nodes.find(node => node.kind === "filterdata" && node.label === "Фильтр строк SCN-07")
  const sort = graph.nodes.find(node => node.kind === "sorting" && node.label === "Сортировка SCN-07")
  const source = graph.nodes.find(node => node.kind === "importtextfile" && node.label === "Импорт SCN-07")
  const control = graph.nodes.find(node => node.kind === "groupdata" && node.label === "Группировка")
  const linked = (from: CloneGraph["nodes"][number], to: CloneGraph["nodes"][number]) =>
    graph.links.some(edge => edge.source === from.id && edge.target === to.id &&
      from.ports[edge.output] === "Output_Data-0" && to.ports[edge.input] === "Input_Data-0")
  if (!filter || !sort || !source || !control || !linked(source, sort) || !linked(sort, filter) ||
    filter.settings?.length !== 1) return false
  const expected = {
    kind: "condition", field: { kind: "input_field", name: "Score" }, type: "integer",
    operator_code: 2, variable_mode: 0, value: 17,
  }
  const condition = filter.settings[0]
  return typeof condition === "object" && condition !== null &&
    Object.entries(expected).every(([key, value]) => isDeepStrictEqual(Reflect.get(condition, key), value))
}

export function sameCloneFixture(saved: CloneGraph | null, opened: CloneGraph | null) {
  return complete(saved) && complete(opened) && validCloneFixture(opened) &&
    saved.nodes.length === opened.nodes.length && saved.links.length === opened.links.length &&
    saved.nodes.every(node => isDeepStrictEqual(node, opened.nodes.find(item => item.id === node.id))) &&
    saved.links.every(link => isDeepStrictEqual(link, opened.links.find(item => item.id === link.id)))
}

export function scoreFilterClone(before: CloneGraph | null, after: CloneGraph | null) {
  if (!complete(before) || !complete(after))
    return { outcome: "ERROR" as const, reasons: ["Expected a complete live graph with readable filter settings"] }
  const original = before.nodes.find(node => node.kind === "filterdata")
  const incoming = before.links.find(link => link.target === original?.id && original.ports[link.input] === "Input_Data-0")
  const sort = before.nodes.find(node => node.id === incoming?.source)
  if (!original?.settings?.length || !incoming || sort?.kind !== "sorting" || sort.ports[incoming.output] !== "Output_Data-0")
    return { outcome: "ERROR" as const, reasons: ["Expected a verified starting graph and a live readback"] }

  const reasons = []
  const added = after.nodes.filter(node => !before.nodes.some(initial => initial.id === node.id))
  const clone = added[0]
  if (added.length !== 1 || clone?.kind !== "filterdata") reasons.push("Expected exactly one new row filter")
  if (clone?.kind === "filterdata" && !isDeepStrictEqual(clone.settings, original.settings))
    reasons.push("The clone's filter settings differ")
  if (before.nodes.some(node => !isDeepStrictEqual(node, after.nodes.find(current => current.id === node.id))))
    reasons.push("Original scenario nodes, ports or settings changed")
  const newLinks = after.links.filter(link => !before.links.some(initial => initial.id === link.id))
  const edge = newLinks[0]
  if (newLinks.length !== 1 || !edge || edge.source !== sort.id || edge.output !== incoming.output ||
    !clone || edge.target !== clone.id || clone.ports[edge.input] !== original.ports[incoming.input])
    reasons.push("Expected a separate link from the same Sort output to the clone's data input")
  if (before.links.some(link => !isDeepStrictEqual(link, after.links.find(current => current.id === link.id))))
    reasons.push("Original scenario links changed")
  return { outcome: reasons.length ? "FAIL" as const : "PASS" as const, reasons }
}

function complete(graph: CloneGraph | null): graph is CloneGraph {
  if (!Array.isArray(graph?.nodes) || !Array.isArray(graph?.links)) return false
  const identifier = (value: unknown) => typeof value === "string" && value.length > 0
  if (graph.nodes.some(node => !identifier(node?.id) || !identifier(node.kind) || typeof node.label !== "string" ||
    !node.ports || typeof node.ports !== "object" || Array.isArray(node.ports) ||
    !Object.entries(node.ports).every(([id, port]) => identifier(id) && identifier(port)) ||
    (["filterdata", "sorting"].includes(node.kind) && !Array.isArray(node.settings)))) return false
  const nodes = new Map(graph.nodes.map(node => [node.id, node]))
  return nodes.size === graph.nodes.length && graph.links.every(link =>
    identifier(link?.id) && identifier(link.source) && identifier(link.output) &&
    identifier(link.target) && identifier(link.input) &&
    Object.hasOwn(nodes.get(link.source)?.ports ?? {}, link.output) &&
    Object.hasOwn(nodes.get(link.target)?.ports ?? {}, link.input)) &&
    new Set(graph.links.map(link => link.id)).size === graph.links.length
}
