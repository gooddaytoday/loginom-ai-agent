import { posix } from "node:path"
import { PackagePath } from "@loginom-ai-agent/loginom-host/package-access"
import { CopyRevision } from "@loginom-ai-agent/loginom-host/package-copy"
import { Option, Schema } from "effect"

const archive = Schema.NonEmptyString.check(Schema.isMaxLength(Math.ceil((2 * 1024 * 1024) / 3) * 4))
const review = Schema.decodeUnknownOption(
  Schema.Struct({
    originalPath: PackagePath,
    copyPath: PackagePath,
    revision: CopyRevision,
    original: archive,
    copy: archive,
  }),
)

export async function packageChanges(value: unknown, sessionID: string, turnID: string) {
  const data = Option.getOrUndefined(review(value))

  if (!data) return
  const { reviewGraph } = await import("@loginom-ai-agent/loginom-host/package-docs/extract")
  const [before, after] = await Promise.all([
    reviewGraph(Buffer.from(data.original, "base64")),
    reviewGraph(Buffer.from(data.copy, "base64")),
  ]).catch(() => [])

  if (!before || !after) return
  const edits = []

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
  ] satisfies [string, typeof before, typeof after][]) {
    for (const [key, link] of left.links) {
      if (right.links.has(key)) continue
      const {
        source_node_guid: source,
        source_port_guid: output,
        target_node_guid: target,
        target_port_guid: input,
      } = link
      edits.push({
        kind,
        link: { source, output, target, input },
        sourceLabel: left.nodes.get(source)?.label ?? "",
        targetLabel: left.nodes.get(target)?.label ?? "",
      })
    }
  }

  if (!edits.length || Buffer.byteLength(JSON.stringify(edits), "utf8") > 16 * 1024) return

  const schemas = { before: historySchema(before), after: historySchema(after) }
  return {
    v: 1,
    sessionID,
    turnID,
    packageName: posix.basename(data.originalPath),
    copyPath: data.copyPath,
    originalPath: data.originalPath,
    revision: data.revision,
    edits,
    ...(Buffer.byteLength(JSON.stringify(schemas), "utf8") <= 64 * 1024 ? { schemas } : {}),
  }
}

function historySchema(
  graph: Awaited<ReturnType<typeof import("@loginom-ai-agent/loginom-host/package-docs/extract").reviewGraph>>,
) {
  return {
    source: "saved",
    scope: "package",
    complete: true,
    workflows: [
      {
        nodes: [...graph.nodes.values()].map(({ guid, label, facts }) => ({ guid, label, ...facts })),
        links: [...graph.links.values()].map((link) => ({
          source: { node_guid: link.source_node_guid, port_guid: link.source_port_guid },
          target: { node_guid: link.target_node_guid, port_guid: link.target_port_guid },
        })),
        submodels: [],
      },
    ],
  }
}
