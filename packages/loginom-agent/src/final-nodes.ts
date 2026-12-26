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

/** Steps collected into a submodel count as before: which result is the main one does not depend on the drawing. */
const size = (node: Node): number => Math.max(1, (node.submodel?.nodes ?? []).reduce((sum, inner) => sum + size(inner), 0))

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
  const steps = (node: Node) => {
    const seen = new Set([node])
    // A set yields what is added while it is walked.
    for (const item of seen) before(item).forEach((source) => seen.add(source))
    return [...seen].reduce((sum, item) => sum + size(item), 0)
  }

  return workflow.nodes.flatMap((node) => {
    // A submodel without a table of its own keeps its results inside.
    if (node.submodel && !node.outputPorts.length)
      return resultsOf(node.submodel).map((result) => ({ ...result, submodel: result.submodel ?? caption(node) }))
    if (!table(node)) return []
    const result = { guid: node.guid, label: caption(node), steps: steps(node) }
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
