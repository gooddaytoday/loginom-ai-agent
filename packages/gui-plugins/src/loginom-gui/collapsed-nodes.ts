import type { Endpoint, Graph, Node, SchemaPair, Workflow } from "./package-schema/contract"
import { boundaryGuids } from "./package-schema/graph"

// The boundary nodes and the scenario variables: Loginom gives them the same GUID in every workflow.
const serviceGuids = [...boundaryGuids, "6620f9de-e585-39c7-88a9-35255088ebb7"]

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

/** Two ports joined from end to end, each as the JSON of its node and port. */
type Connection = { from: string; to: string }

/** One side of a comparison: its submodels that the `other` side lacks, and each link with the connections it is part of. */
function sideOf(workflows: readonly Workflow[], nodes: ReturnType<typeof nodesOf>, other: ReturnType<typeof nodesOf>) {
  const stepsIn = (workflow: Workflow): Node[] =>
    workflow.nodes.flatMap((node) => {
      if (node.guid && nodes.get(node.guid) && other.get(node.guid)) return [node]
      const nested = workflow.submodels.find((model) => holderOf(model) === node.guid && !other.has(holderOf(model)))

      return nested ? stepsIn(nested) : []
    })

  /** The steps in each submodel of this side alone that both sides have. */
  const blocks = new Map<string, readonly Node[]>()
  // The ports of those submodels: a link outside and a link inside meet at each of them.
  const joints = new Set<string>()

  for (const workflow of workflows) {
    const guid = holderOf(workflow)
    const submodel = other.has(guid) ? undefined : nodes.get(guid)
    const steps = submodel ? stepsIn(workflow) : []

    if (!submodel || !steps.length) continue
    blocks.set(guid, steps)

    for (const port of submodel.ports) if (port.kind !== "service") joints.add(JSON.stringify([guid, port.guid]))
  }

  const cut = workflows.flatMap((workflow) => {
    const holder = holderOf(workflow)
    const own = new Set(workflow.nodes.map((node) => node.guid))

    const point = ({ node_guid, port_guid }: Endpoint) => {
      const joint = JSON.stringify([holder, port_guid])

      if (own.has(node_guid)) {
        const shared = node_guid && (nodes.get(node_guid) === null || other.get(node_guid) === null)

        return JSON.stringify([shared ? `${node_guid}@${holder}` : node_guid, port_guid])
      }

      if (joints.has(joint)) return joint
      // The service nodes of a submodel are not among its nodes. Any other end is outside the scenario, so no workflow holds it.
      const outside = node_guid && !serviceGuids.includes(node_guid)

      return JSON.stringify([outside ? node_guid : `${node_guid}@${holder}`, port_guid])
    }

    return workflow.links.map((link) => ({ link, holder, from: point(link.source), to: point(link.target) }))
  })

  /** The real ends of a link: a joint stands for whatever is connected on its other side. */
  const ends = (point: string, side: "from" | "to", seen = new Set<string>()): string[] => {
    if (!joints.has(point)) return [point]

    if (seen.has(point)) return []
    seen.add(point)

    return cut.flatMap((link) => (link[side === "from" ? "to" : "from"] === point ? ends(link[side], side, seen) : []))
  }

  const links = cut.map((link) => ({
    ...link,
    whole: ends(link.from, "from").flatMap((from) => ends(link.to, "to").map((to): Connection => ({ from, to }))),
  }))

  return { nodes, blocks, links, submodels: workflows.flatMap((model) => (model.key.length > 1 ? [holderOf(model)] : [])) }
}

/**
 * Loginom collapses the chosen nodes into a new submodel: they keep their GUIDs and settings, and each link that crosses
 * the new border is cut in two at a port of the submodel. Expanding a submodel does the reverse. This finds such submodels
 * on both sides and joins the halves again, so that only connections that really appeared or disappeared are left as changes.
 */
export function collapsedNodes(pair: SchemaPair) {
  const oldWorkflows = everyWorkflow(pair.before.workflows)
  const newWorkflows = everyWorkflow(pair.after.workflows)
  const oldNodes = nodesOf(oldWorkflows)
  const newNodes = nodesOf(newWorkflows)
  const before = sideOf(oldWorkflows, oldNodes, newNodes)
  const after = sideOf(newWorkflows, newNodes, oldNodes)

  /** The node as it was before the save, in whichever workflow. */
  const previous = (guid: string | null) => (guid && newNodes.get(guid) && oldNodes.get(guid)) || undefined

  /** The inside of a submodel as it was before the save, in whichever workflow the submodel was. */
  const former = (workflow: Workflow) =>
    previous(holderOf(workflow)) && oldWorkflows.find((model) => holderOf(model) === holderOf(workflow))

  /** The links that only go another way now, with the connections each of them is part of. */
  const rerouted = new Map<string, readonly Connection[]>()

  const changedLinks = (own: typeof before.links, other: typeof before.links) => {
    const connected = new Set(other.flatMap(({ whole }) => whole.map(({ from, to }) => from + to)))
    const direct = new Set(other.map(({ from, to }) => from + to))
    const changed = new Set<string>()

    for (const { link, holder, from, to, whole } of own) {
      // A new half without its pair is a change. An old one led nowhere, so nothing was lost with its submodel.
      const paired = whole.length > 0 || own === before.links

      if (!paired || !whole.every((connection) => connected.has(connection.from + connection.to))) changed.add(linkKey(link, holder))
      else if (!direct.has(from + to)) rerouted.set(linkKey(link), whole).set(linkKey(link, holder), whole)
    }

    return changed
  }

  return {
    before,
    after,
    previous,
    former,
    rerouted,
    added: changedLinks(after.links, before.links),
    removed: changedLinks(before.links, after.links),
  }
}
