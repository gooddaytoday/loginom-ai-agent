import { collapsedNodes, holderOf, linkKey } from "./collapsed-nodes"
import type { Graph, Node, SchemaPair, Workflow } from "./package-schema/contract"
import { cardHeight, cardWidth } from "./package-schema/graph"

type Link = Graph["links"][number]

type Moves = Pick<ReturnType<typeof collapsedNodes>, "previous" | "former" | "rerouted">

function key(workflow: Workflow) {
  return JSON.stringify(workflow.key)
}

function nodeID(node: Node) {
  return node.boundary_role ? null : node.guid
}

/** A node that Loginom collapsed into a submodel or took out of it is in another workflow now, not removed. */
function removedNodes(before: Workflow, { previous }: Moves, after?: Workflow) {
  const retained = new Set(after?.nodes.map(nodeID))

  return before.nodes.filter((node) => {
    const guid = nodeID(node)

    return guid !== null && !retained.has(guid) && !previous(guid)
  })
}

type WorkflowPair = { before?: Workflow; after?: Workflow }

type NodeStatus = "added" | "changed" | "removed"

function pairWorkflows(before: readonly Workflow[], after: readonly Workflow[], { previous, former }: Moves): WorkflowPair[] {
  // A submodel that is in another workflow now has its pair there.
  const originals = new Map(before.flatMap((workflow) => (previous(holderOf(workflow)) ? [] : [[key(workflow), workflow]])))

  const pairs: WorkflowPair[] = after.map((workflow) => {
    const original = former(workflow) ?? originals.get(key(workflow))
    originals.delete(key(workflow))

    return { before: original, after: workflow }
  })

  return [...pairs, ...Array.from(originals.values(), (workflow) => ({ before: workflow }))]
}

export function overlayWorkflows(before: readonly Workflow[], after: readonly Workflow[], moves: Moves): Workflow[] {
  return pairWorkflows(before, after, moves).flatMap((pair) => {
    const { before, after } = pair

    if (!before) return after ? [{ ...after, submodels: overlayWorkflows([], after.submodels, moves) }] : []

    if (!after) {
      // The steps taken out of an expanded submodel are drawn where they are now.
      const nodes = before.nodes.filter((node) => !moves.previous(nodeID(node)))

      if (before.nodes.length && !nodes.length) return []

      return [{ ...before, nodes, submodels: overlayWorkflows(before.submodels, [], moves) }]
    }

    const removed = removedNodes(before, moves, after)
    const removedIDs = new Set(removed.map(nodeID))

    const links = before.links.filter(
      (link) =>
        (removedIDs.has(link.source.node_guid) || removedIDs.has(link.target.node_guid)) &&
        !moves.rerouted.has(linkKey(link, holderOf(before))),
    )

    return [
      {
        ...after,
        nodes: [
          ...after.nodes,
          ...removed.map((node) => ({
            ...node,
            position: after.nodes.some(
              (current) =>
                current.position &&
                node.position &&
                Math.abs(current.position.x - node.position.x) < cardWidth &&
                Math.abs(current.position.y - node.position.y) < cardHeight,
            )
              ? null
              : node.position,
          })),
        ],
        links: [...after.links, ...links],
        submodels: overlayWorkflows(before.submodels, after.submodels, moves),
      },
    ]
  })
}

export function pathIn(workflows: readonly Workflow[], previous: readonly Workflow[]) {
  const root = workflows.find((workflow) => key(workflow) === JSON.stringify(previous[0]?.key)) ?? workflows[0]

  if (!root) return []
  const path = [root]

  for (const workflow of previous.slice(1)) {
    const child = path.at(-1)?.submodels.find((model) => key(model) === key(workflow))

    if (!child) break
    path.push(child)
  }

  return path
}

export function workflowAt(workflows: readonly Workflow[], path: readonly Workflow[]) {
  const keys = path.map(key)
  let candidates = workflows
  let current: Workflow | undefined

  for (const id of keys) {
    current = candidates.find((workflow) => key(workflow) === id)

    if (!current) return
    candidates = current.submodels
  }

  return current
}

export function schemaNodeChanges(pair: SchemaPair) {
  const changes = new Map<string, { guid: string; label: string; kind: NodeStatus }>()
  const moves = collapsedNodes(pair)
  const { previous, added, removed } = moves

  const set = (node: Node, kind: NodeStatus) => {
    const guid = nodeID(node)

    if (guid) changes.set(guid, { guid, label: node.label, kind })
  }

  function compare(before: readonly Workflow[], after: readonly Workflow[]) {
    for (const pair of pairWorkflows(before, after, moves)) {
      const prior = new Map(pair.before?.nodes.map((node) => [nodeID(node), node]))
      const current = new Map(pair.after?.nodes.map((node) => [nodeID(node), node]))

      for (const node of pair.after?.nodes ?? []) {
        const guid = nodeID(node)

        if (!guid) continue
        const old = prior.get(guid)
        const moved = old ? undefined : previous(guid)

        if (!old && !moved) set(node, "added")
        // The coordinates in another workflow are not comparable.
        else if (JSON.stringify(old ?? { ...moved, position: node.position }) !== JSON.stringify(node)) set(node, "changed")
      }

      if (pair.before) for (const node of removedNodes(pair.before, moves, pair.after)) set(node, "removed")

      const markEndpoints = (link: Link) => {
        for (const guid of [link.source.node_guid, link.target.node_guid]) {
          if (!guid || changes.has(guid)) continue
          const node = current.get(guid)

          if (node) set(node, "changed")
        }
      }

      const { before: old, after: next } = pair

      if (old) for (const link of old.links) if (removed.has(linkKey(link, holderOf(old)))) markEndpoints(link)

      if (next) for (const link of next.links) if (added.has(linkKey(link, holderOf(next)))) markEndpoints(link)

      compare(pair.before?.submodels ?? [], pair.after?.submodels ?? [])
    }
  }

  compare(pair.before.workflows, pair.after.workflows)

  return changes
}
