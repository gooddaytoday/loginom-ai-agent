import type { Endpoint, Graph, Node, SchemaPair, Workflow } from "./package-schema/contract"

type Link = Pick<Graph["links"][number], "source" | "target">

function endpointKey(endpoint: Endpoint) {
  return [endpoint.node_guid, endpoint.port_guid ?? [endpoint.kind, endpoint.index]]
}

/** `holder` is the submodel or module that holds the link: the scenario variables share one GUID in all of them. */
export function linkKey(link: Link, holder = "") {
  return holder + JSON.stringify([endpointKey(link.source), endpointKey(link.target)])
}

export function holderOf(workflow: Workflow) {
  return workflow.key.at(-1) ?? ""
}

function everyWorkflow(workflows: readonly Workflow[]): Workflow[] {
  return workflows.flatMap((workflow) => [workflow, ...everyWorkflow(workflow.submodels)])
}

/** The nodes by GUID; `null` for a GUID that several nodes share, because it does not say which of them moved. */
function nodesOf(workflows: readonly Workflow[]) {
  const nodes = new Map<string, Node | null>()

  for (const node of workflows.flatMap((workflow) => workflow.nodes))
    if (node.guid) nodes.set(node.guid, nodes.has(node.guid) ? null : node)

  return nodes
}

/**
 * Loginom collapses the chosen nodes into a new submodel: they keep their GUIDs and settings, and each link that crosses
 * the new border is cut in two at a port of the submodel. This finds such submodels and joins the halves again, so that
 * only connections that really appeared or disappeared are left as changes. A half without its pair is such a change.
 */
export function collapsedNodes(pair: SchemaPair) {
  const before = everyWorkflow(pair.before.workflows)
  const after = everyWorkflow(pair.after.workflows)
  const oldNodes = nodesOf(before)
  const newNodes = nodesOf(after)

  /** The node as it was before the save, in whichever workflow. */
  const previous = (guid: string | null) => (guid && newNodes.get(guid) && oldNodes.get(guid)) || undefined

  const stepsIn = (workflow: Workflow): Node[] =>
    workflow.nodes.flatMap((node) => {
      if (previous(node.guid)) return [node]
      const nested = workflow.submodels.find((model) => holderOf(model) === node.guid && !oldNodes.has(holderOf(model)))

      return nested ? stepsIn(nested) : []
    })

  const blocks = new Map<string, readonly Node[]>()
  // The ports of those submodels: a link outside and a link inside meet at each of them.
  const joints = new Set<string>()

  for (const workflow of after) {
    const guid = holderOf(workflow)
    const submodel = oldNodes.has(guid) ? undefined : newNodes.get(guid)
    const steps = submodel ? stepsIn(workflow) : []

    if (!submodel || !steps.length) continue
    blocks.set(guid, steps)

    for (const port of submodel.ports) if (port.kind !== "service") joints.add(JSON.stringify([guid, port.guid]))
  }

  const connections = (workflows: readonly Workflow[]) =>
    workflows.flatMap((workflow) => {
      const holder = holderOf(workflow)
      const own = new Set(workflow.nodes.map((node) => node.guid))

      const point = ({ node_guid, port_guid }: Endpoint) => {
        const joint = JSON.stringify([holder, port_guid])

        if (own.has(node_guid)) {
          const shared = node_guid && (oldNodes.get(node_guid) === null || newNodes.get(node_guid) === null)

          return JSON.stringify([shared ? `${node_guid}@${holder}` : node_guid, port_guid])
        }

        // The boundary nodes and the variables of a submodel are not among its nodes.
        return joints.has(joint) ? joint : JSON.stringify([`${node_guid}@${holder}`, port_guid])
      }

      return workflow.links.map((link) => ({ link, holder, from: point(link.source), to: point(link.target) }))
    })

  const oldLinks = connections(before)
  const newLinks = connections(after)

  /** The real ends of a link: a joint stands for whatever is connected on its other side. */
  const ends = (point: string, side: "from" | "to", seen = new Set<string>()): string[] => {
    if (!joints.has(point)) return [point]

    if (seen.has(point)) return []
    seen.add(point)

    return newLinks.flatMap((link) =>
      link[side === "from" ? "to" : "from"] === point ? ends(link[side], side, seen) : [],
    )
  }

  const known = new Set(oldLinks.map(({ from, to }) => from + to))
  const kept = new Set<string>()
  const added = new Set<string>()
  const removed = new Set<string>()
  const rerouted = new Set<string>()

  for (const { link, holder, from, to } of newLinks) {
    const real = ends(from, "from").flatMap((source) => ends(to, "to").map((target) => source + target))

    for (const connection of real) kept.add(connection)

    if (!real.length || !real.every((connection) => known.has(connection))) added.add(linkKey(link, holder))
    else if (joints.has(from) || joints.has(to)) rerouted.add(linkKey(link)).add(linkKey(link, holder))
  }

  const direct = new Set(newLinks.map(({ from, to }) => from + to))

  for (const { link, holder, from, to } of oldLinks) {
    if (!kept.has(from + to)) removed.add(linkKey(link, holder))
    else if (!direct.has(from + to)) rerouted.add(linkKey(link)).add(linkKey(link, holder))
  }

  return { blocks, nodes: newNodes, previous, added, removed, rerouted, submodels: after.filter((model) => model.key.length > 1).map(holderOf) }
}
