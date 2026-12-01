import { posix } from "node:path"
import { PackagePath } from "./package-access"
import { CopyRevision } from "./package-copy"
import { PackageReview, PackageRun, type PackageReviewSchemas } from "./package-review"
import { Option, Schema } from "effect"

type Graph = Awaited<ReturnType<typeof import("./package-docs/extract").reviewGraph>>
type ReviewNode = NonNullable<ReturnType<Graph["nodes"]["get"]>>
type SavedLink = NonNullable<ReturnType<Graph["links"]["get"]>>

const filterOperands = ["value", "lower_bound", "upper_bound"] as const
const inputKey = (link: SavedLink) => JSON.stringify([link.target_node_guid, link.target_port_guid])

const archive = Schema.NonEmptyString.check(Schema.isMaxLength(Math.ceil((2 * 1024 * 1024) / 3) * 4))
const review = Schema.decodeUnknownOption(
  Schema.Struct({
    originalPath: PackagePath,
    copyPath: PackagePath,
    revision: CopyRevision,
    original: archive,
    copy: archive,
    comparison: Schema.optionalKey(Schema.Struct({ original: PackageRun, copy: PackageRun })),
  }),
)

export async function projectPackageReview(value: unknown) {
  const data = Option.getOrUndefined(review(value))

  if (!data) return
  const { reviewGraph } = await import("./package-docs/extract")
  const [before, after] = await Promise.all([
    reviewGraph(Buffer.from(data.original, "base64")),
    reviewGraph(Buffer.from(data.copy, "base64")),
  ]).catch(() => [])

  if (!before || !after) return
  const edits: (typeof PackageReview.Type.edits)[number][] = []

  for (const [guid, next] of after.nodes) {
    const previous = before.nodes.get(guid)
    const { label, x, y } = next

    if (!previous) {
      edits.push({ kind: "node_added", node: { guid, label } })
      continue
    }

    if (previous.label !== label) edits.push({ kind: "node_renamed", guid, from: previous.label, to: label })

    if (previous.x !== x || previous.y !== y)
      edits.push({ kind: "node_moved", guid, label, from: { x: previous.x, y: previous.y }, to: { x, y } })

    if (previous.settings !== next.settings) edits.push({ kind: "node_configured", guid, label })
  }

  for (const [guid, { label }] of before.nodes)
    if (!after.nodes.has(guid)) edits.push({ kind: "node_removed", node: { guid, label } })

  for (const [kind, left, right] of [
    ["link_removed", before, after],
    ["link_added", after, before],
  ] satisfies ["link_removed" | "link_added", Graph, Graph][]) {
    const inputCounts = new Map<string, number>()
    for (const link of left.links.values()) {
      const input = inputKey(link)
      inputCounts.set(input, (inputCounts.get(input) ?? 0) + 1)
    }

    for (const [key, link] of left.links) {
      if (right.links.has(key)) continue
      const {
        source_node_guid: source,
        source_port_guid: output,
        target_node_guid: target,
        target_port_guid: input,
      } = link
      const from = left.nodes.get(source)
      const to = left.nodes.get(target)
      const sourcePortName = portName(from, output, "output")
      const targetPortName = portName(to, input, "input")
      edits.push({
        kind,
        link: { source, output, target, input },
        sourceLabel: from?.label ?? "",
        targetLabel: to?.label ?? "",
        ...(sourcePortName && { sourcePortName }),
        ...(targetPortName && { targetPortName }),
        ...(sourcePortName && inputCounts.get(inputKey(link)) === 1 && { soleInputLink: true }),
      })
    }
  }

  if (!edits.length) return
  const affected = new Set(
    edits.flatMap((edit) =>
      "link" in edit ? [edit.link.source, edit.link.target] : ["node" in edit ? edit.node.guid : edit.guid],
    ),
  )
  const schemas: PackageReviewSchemas = {
    scope: "changed_nodes",
    before: historySchema(before, affected),
    after: historySchema(after, affected, before),
  }
  return {
    packageName: posix.basename(data.originalPath),
    copyPath: data.copyPath,
    originalPath: data.originalPath,
    revision: data.revision,
    edits,
    ...(Buffer.byteLength(JSON.stringify(schemas), "utf8") <= 64 * 1024 ? { schemas } : {}),
    ...(data.comparison ? { comparison: data.comparison } : {}),
  }
}

function portName(node: ReviewNode | undefined, guid: string, direction: "input" | "output") {
  return node?.facts.ports
    .find((port) => port.direction === direction && port.guid.toLowerCase() === guid.toLowerCase())?.name.slice(0, 160)
}

function historySchema(graph: Graph, affected: ReadonlySet<string>, baseline?: Graph): PackageReviewSchemas["before"] {
  const neighbors = new Map<string, Set<string>>()
  const links: PackageReviewSchemas["before"]["links"][number][] = []
  for (const link of graph.links.values()) {
    const source = { node_guid: link.source_node_guid, port_guid: link.source_port_guid }
    const target = { node_guid: link.target_node_guid, port_guid: link.target_port_guid }
    if (!affected.has(source.node_guid) && !affected.has(target.node_guid)) continue
    links.push({ source, target })
    for (const { node_guid, port_guid } of [source, target]) {
      if (affected.has(node_guid)) continue
      const ports = neighbors.get(node_guid) ?? new Set<string>()
      ports.add(port_guid)
      neighbors.set(node_guid, ports)
    }
  }

  const nodes: PackageReviewSchemas["before"]["nodes"][number][] = []
  for (const node of graph.nodes.values()) {
    const { guid, label, fileFingerprint, facts } = node
    if (!affected.has(guid)) {
      const ports = neighbors.get(guid)
      if (ports) nodes.push({ guid, label, ports: facts.ports.filter((port) => ports.has(port.guid)) })
      continue
    }
    const previous = baseline?.nodes.get(guid)
    const file = facts.text_import
    const hiddenChange =
      file?.file_or_url !== undefined &&
      previous?.fileFingerprint !== undefined &&
      previous.fileFingerprint !== fileFingerprint &&
      previous.facts.text_import?.file_or_url === file.file_or_url
    nodes.push({
      guid,
      label,
      ...facts,
      ...(hiddenChange && { text_import: { ...file, hidden_source_changed: true } }),
      ...(previous && hiddenFilterChanged(previous, node) && { hidden_filter_changed: true }),
    })
  }
  return { nodes, links }
}

function hiddenFilterChanged(before: ReviewNode, after: ReviewNode) {
  return after.rawFilterConditions?.some((condition, index) => {
    const previous = before.rawFilterConditions?.[index]
    const left = before.facts.filter_conditions?.[index]
    const right = after.facts.filter_conditions?.[index]
    if (!previous || !left || !right || previous.field !== condition.field || previous.relation !== condition.relation)
      return false

    return filterOperands.some((operand) =>
      previous[operand] !== condition[operand] && left[operand] === right[operand],
    )
  }) ?? false
}
