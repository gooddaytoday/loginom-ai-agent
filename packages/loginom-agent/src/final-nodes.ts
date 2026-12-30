// Which nodes of a saved package hold its results. The model would ask the person or guess; the graph answers it: the
// table that goes to an export, then the ends of the longest chains.
import type { PackageInspection } from "@loginom-ai-agent/loginom-host/package-inspect"

type Workflow = PackageInspection["modules"][number]["workflow"]
type Node = Workflow["nodes"][number]
type FinalNode = {
  guid: string
  label: string
  module: string
  /** The submodel the node is in, when it is not in the module itself. */
  submodel?: string
  /** How many nodes the result is calculated from, itself included. */
  steps: number
  exportedBy?: string
  /** The output that goes to the export: a filter has two of the same columns. */
  port?: number
}

const variables = new Set([
  "IBGCalcVariables",
  "IBGReplaceVariables",
  "IBGModelVariablesComponent",
  "IBGDataToVariablesEngine",
])
const caption = (node: Node) => node.label || node.name

export function finalNodes(inspection: Pick<PackageInspection, "modules">): FinalNode[] {
  return inspection.modules
    .flatMap((module) =>
      resultsOf(module.workflow).map((result) => ({ ...result, module: module.label || module.name })),
    )
    .toSorted((a, b) => Number(!!b.exportedBy) - Number(!!a.exportedBy) || b.steps - a.steps)
    .slice(0, 8)
}

/**
 * How many steps this result is calculated from, itself included. A submodel stands for the steps inside it that lead to the
 * output taken, so collecting steps into one does not change which result is the main one.
 */
function stepsTo(workflow: Workflow, result: Node) {
  const seen = new Set<string>()
  const steps = new Set<string>()
  const visit = (flow: Workflow, node: Node, port: string | undefined, outside: (port: string) => void) => {
    const key = `${node.guid} ${(node.submodel && port) ?? ""}`

    if (seen.has(key)) return
    seen.add(key)
    const before = (input?: string) => {
      for (const link of flow.links) {
        if (link.targetNodeGuid !== node.guid || (input !== undefined && link.targetPortGuid !== input)) continue
        const source = flow.nodes.find((item) => item.guid === link.sourceNodeGuid)

        if (source) visit(flow, source, link.sourcePortGuid, outside)
        else outside(link.sourcePortGuid)
      }
    }
    const inside = node.submodel
    // The outer port and the port of the output node inside have one GUID.
    const ends = inside?.links.filter(
      (link) =>
        !inside.nodes.some((item) => item.guid === link.targetNodeGuid) &&
        (port === undefined || link.targetPortGuid === port),
    )

    if (!inside || !ends?.length) {
      steps.add(node.guid)
      return before()
    }
    for (const link of ends) {
      const end = inside.nodes.find((item) => item.guid === link.sourceNodeGuid)

      if (end) visit(inside, end, link.sourcePortGuid, before)
    }
  }
  visit(workflow, result, undefined, () => {})
  return steps.size
}

function resultsOf(workflow: Workflow): Omit<FinalNode, "module">[] {
  const nodes = new Map(workflow.nodes.map((node) => [node.guid, node]))
  const near = (guid: string, from: "sourceNodeGuid" | "targetNodeGuid", to: "sourceNodeGuid" | "targetNodeGuid") =>
    workflow.links.flatMap((link) => (link[from] === guid ? (nodes.get(link[to]) ?? []) : []))
  const before = (node: Node) => near(node.guid, "targetNodeGuid", "sourceNodeGuid")
  const after = (node: Node) => near(node.guid, "sourceNodeGuid", "targetNodeGuid")
  // A connection only serves other nodes.
  const serves = (node: Node) =>
    !before(node).length &&
    !after(node).length &&
    workflow.serviceLinks.some((link) => link.sourceNodeGuid === node.guid)
  const table = (node: Node) =>
    !node.isExport &&
    node.outputPorts.length > 0 &&
    !node.engineInterfaces.some((name) => variables.has(name)) &&
    !caption(node).startsWith("Проверка:") &&
    !serves(node)
  return workflow.nodes.flatMap((node) => {
    // A submodel without a table of its own keeps its results inside.
    if (node.submodel && !node.outputPorts.length)
      return resultsOf(node.submodel).map((result) => ({ ...result, submodel: result.submodel ?? caption(node) }))
    if (!table(node)) return []
    const result = { guid: node.guid, label: caption(node), steps: stepsTo(workflow, node) }
    const exported = workflow.links.flatMap((link) => {
      const target = link.sourceNodeGuid === node.guid ? nodes.get(link.targetNodeGuid) : undefined
      if (!target?.isExport) return []
      const port = node.outputPorts.findIndex((item) => item.guid === link.sourcePortGuid)
      return [{ ...result, exportedBy: caption(target), ...(port >= 0 && { port }) }]
    })
    if (exported.length) return exported
    return after(node).some((item) => table(item) || item.submodel) ? [] : [result]
  })
}
