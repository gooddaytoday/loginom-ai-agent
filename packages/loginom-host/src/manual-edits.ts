import { Schema } from "effect"

const Position = Schema.Struct({ x: Schema.Finite, y: Schema.Finite })
const Node = Schema.Struct({
  guid: Schema.NonEmptyString,
  label: Schema.String,
  type: Schema.NonEmptyString,
  position: Position,
})
const Link = Schema.Struct({
  source: Schema.NonEmptyString,
  output: Schema.NonEmptyString,
  target: Schema.NonEmptyString,
  input: Schema.NonEmptyString,
})
const Caption = Schema.String.check(Schema.isMaxLength(100))
const maxEdits = 20
const maxBytes = 4 * 1024
const Snapshot = Schema.Struct({
  document: Schema.NonEmptyString,
  workflow: Schema.NonEmptyString,
  savedWorkflow: Schema.optional(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))),
  matchesSaved: Schema.optional(Schema.Boolean),
  nodes: Schema.Array(Node).check(Schema.isMaxLength(200)),
  links: Schema.Array(Link).check(Schema.isMaxLength(400)),
})
const Edit = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals(["node_added", "node_removed"]),
    node: Schema.Struct({ ...Node.fields, label: Caption }),
  }),
  Schema.Struct({
    kind: Schema.Literal("node_renamed"),
    guid: Node.fields.guid,
    from: Caption,
    to: Caption,
  }),
  Schema.Struct({
    kind: Schema.Literal("node_moved"),
    guid: Node.fields.guid,
    label: Caption,
    from: Position,
    to: Position,
  }),
  Schema.Struct({
    kind: Schema.Literals(["link_added", "link_removed"]),
    link: Link,
    sourceLabel: Caption,
    targetLabel: Caption,
  }),
])
export const ManualEdits = Schema.Struct({
  edits: Schema.Array(Edit).check(Schema.isMaxLength(maxEdits)),
  omitted: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
type Edits = typeof ManualEdits.Type
type Graph = typeof Snapshot.Type
type Workflow = Pick<Graph, "document" | "workflow">
type Checkpoint =
  | { kind: "settled"; graph?: Graph }
  | (Workflow & { kind: "pending"; report: Edits; after?: Graph })

const decodeSnapshot = Schema.decodeUnknownOption(Snapshot)
const linkKey = ({ source, output, target, input }: typeof Link.Type) => JSON.stringify([source, output, target, input])
const caption = (label: string) =>
  label.length <= 100 ? label : label.slice(0, 99).replace(/[\uD800-\uDBFF]$/u, "") + "…"
const sameWorkflow = (left: Workflow, right: Workflow) =>
  left.document === right.document && left.workflow === right.workflow
const samePosition = (left: typeof Position.Type, right: typeof Position.Type) =>
  left.x === right.x && left.y === right.y

function sameReopenedWorkflow(before: Graph, after: Graph) {
  if (sameWorkflow(before, after) || !before.savedWorkflow || before.savedWorkflow !== after.savedWorkflow)
    return false
  const previousNodes = new Set(before.nodes.map((node) => node.guid))
  return after.nodes.some((node) => previousNodes.has(node.guid))
}

function snapshot(value: unknown) {
  const result = decodeSnapshot(value)
  if (result._tag === "None") return
  const graph = result.value
  const nodes = new Set(graph.nodes.map((node) => node.guid))
  if (nodes.size !== graph.nodes.length || new Set(graph.links.map(linkKey)).size !== graph.links.length) return
  if (graph.links.some((link) => !nodes.has(link.source) || !nodes.has(link.target))) return
  return graph
}

function compare(before: Graph, after: Graph, saved?: Graph) {
  const edits: (typeof Edit.Type)[] = []
  const oldNodes = new Map(before.nodes.map((node) => [node.guid, node]))
  const newNodes = new Map(after.nodes.map((node) => [node.guid, node]))
  const savedNodes = saved && new Map(saved.nodes.map((node) => [node.guid, node]))
  const savedLinks = saved && new Set(saved.links.map(linkKey))
  for (const node of after.nodes) {
    const savedNode = savedNodes?.get(node.guid)
    const previous = oldNodes.get(node.guid) ?? savedNode
    if (!previous) {
      edits.push({ kind: "node_added", node: { ...node, label: caption(node.label) } })
      continue
    }
    if (previous.label !== node.label && savedNode?.label !== node.label)
      edits.push({ kind: "node_renamed", guid: node.guid, from: caption(previous.label), to: caption(node.label) })
    if (!samePosition(previous.position, node.position) && !(savedNode && samePosition(savedNode.position, node.position)))
      edits.push({
        kind: "node_moved",
        guid: node.guid,
        label: caption(node.label),
        from: previous.position,
        to: node.position,
      })
  }
  for (const node of before.nodes)
    if (!newNodes.has(node.guid) && (!savedNodes || savedNodes.has(node.guid)))
      edits.push({ kind: "node_removed", node: { ...node, label: caption(node.label) } })
  for (const [kind, current, other, nodes] of [
    ["link_removed", before.links, after.links, oldNodes],
    ["link_added", after.links, before.links, newNodes],
  ] as const) {
    const otherKeys = new Set(other.map(linkKey))
    for (const link of current) {
      const key = linkKey(link)
      if (otherKeys.has(key) || (savedLinks && savedLinks.has(key) === (kind === "link_added"))) continue
      edits.push({
        kind,
        link,
        sourceLabel: caption(nodes.get(link.source)?.label ?? ""),
        targetLabel: caption(nodes.get(link.target)?.label ?? ""),
      })
    }
  }
  if (!edits.length) return
  return boundedEdits(edits)
}

function boundedEdits(edits: Edits["edits"], omitted = 0): Edits {
  const included = edits.slice(0, maxEdits)
  const report = () => ({ edits: included, omitted: omitted + edits.length - included.length })
  while (included.length && Buffer.byteLength(JSON.stringify(report())) > maxBytes) included.pop()
  return report()
}

export function graphSteps() {
  const chats = new Map<string, { task: string; generation: number; checkpoint: Checkpoint; saved?: Graph }>()
  return (chat: string, task: string, generation: number) => {
    const previous = chats.get(chat)
    const checkpoint = previous?.generation === generation ? previous.checkpoint : undefined
    const saved = previous?.generation === generation ? previous.saved : undefined
    const pending = checkpoint?.kind === "pending" ? checkpoint : undefined
    // While edits await delivery, the post-call graph only distinguishes new manual edits from tool changes.
    const previousGraph = checkpoint?.kind === "pending" ? checkpoint.after : checkpoint?.graph
    const baseline = previous?.task !== task ? previousGraph : undefined
    const current: NonNullable<typeof previous> = {
      task,
      generation,
      checkpoint: pending ? { ...pending, after: undefined } : { kind: "settled" },
    }
    function remember(next: Checkpoint) {
      current.checkpoint = next
      chats.delete(chat)
      chats.set(chat, current)
      const oldest = chats.keys().next()
      if (chats.size > 128 && !oldest.done) chats.delete(oldest.value)
      return next.kind === "pending" ? next.report : undefined
    }
    return {
      readBefore: baseline !== undefined,
      edits(before: unknown): Edits | undefined {
        const observed = baseline && snapshot(before)
        return baseline && observed && sameWorkflow(baseline, observed) ? compare(baseline, observed) : undefined
      },
      invalidateComparison() {
        remember(current.checkpoint)
      },
      settle(before: unknown, after: unknown, { openedSavedPackage = false, stableRead = false } = {}): Edits | undefined {
        const observedBefore = baseline && snapshot(before)
        const settled = snapshot(after) ?? (stableRead ? observedBefore : undefined)
        if (stableRead && !settled && previous && checkpoint) {
          // A blind read leaves the last observation and any undelivered edits intact.
          current.task = previous.task
          current.saved = saved
          return remember(checkpoint)
        }
        let comparison = baseline
        let fresh = observedBefore ?? (stableRead && baseline ? settled : undefined)
        let queued = pending
        let savedAtReopen: Graph | undefined
        if (openedSavedPackage && previousGraph && settled &&
          (sameWorkflow(previousGraph, settled) ? !fresh : sameReopenedWorkflow(previousGraph, settled))) {
          const workflow = { document: settled.document, workflow: settled.workflow }
          // A reopen can discard unsaved tool changes. Report only differences that also change the saved graph.
          savedAtReopen = settled.matchesSaved && saved?.savedWorkflow === settled.savedWorkflow ? saved : undefined
          comparison = savedAtReopen ? { ...previousGraph, ...workflow } : undefined
          fresh = settled
          if (queued) queued = { ...queued, ...workflow }
        }
        const observed = settled ?? fresh
        current.saved = observed?.savedWorkflow
          ? [settled, fresh, saved].find((graph) =>
              graph?.matchesSaved && graph.savedWorkflow === observed.savedWorkflow && sameWorkflow(graph, observed))
          : observed ? undefined : saved
        const carry = queued
          && (!fresh || sameWorkflow(queued, fresh))
          && (!settled || sameWorkflow(queued, settled))
          ? queued
          : undefined
        if (comparison && fresh && sameWorkflow(comparison, fresh) && (!settled || sameWorkflow(fresh, settled))) {
          const edits = compare(comparison, fresh, savedAtReopen)
          if (edits) {
            const report = carry
              ? boundedEdits([...carry.report.edits, ...edits.edits], carry.report.omitted + edits.omitted)
              : edits
            return remember({
              kind: "pending", document: fresh.document, workflow: fresh.workflow, report, after: settled,
            })
          }
        }
        return remember(carry ? { ...carry, after: settled } : { kind: "settled", graph: settled })
      },
      delivered() {
        if (current.checkpoint.kind === "pending")
          current.checkpoint = { kind: "settled", graph: current.checkpoint.after }
      },
    }
  }
}
