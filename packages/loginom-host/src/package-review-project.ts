import { posix } from "node:path"
import { PackagePath } from "./package-access"
import { CopyRevision } from "./package-copy"
import { nodeCounts, nodeRows, PackageReview, PackageRun } from "./package-review"
import { Option, Schema } from "effect"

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
    ["link_removed", before.links, after.links],
    ["link_added", after.links, before.links],
  ] satisfies ["link_removed" | "link_added", typeof before.links, typeof after.links][]) {
    for (const [key, link] of left) {
      if (right.has(key)) continue
      const {
        source_node_guid: source,
        source_port_guid: output,
        target_node_guid: target,
        target_port_guid: input,
      } = link
      edits.push({
        kind,
        link: { source, output, target, input },
        sourceLabel: (after.nodes.get(source) ?? before.nodes.get(source))?.label ?? "",
        targetLabel: (after.nodes.get(target) ?? before.nodes.get(target))?.label ?? "",
      })
    }
  }

  if (!edits.length) return
  let bytes = 2
  const details: typeof edits = []
  for (const edit of edits) {
    bytes += Buffer.byteLength(JSON.stringify(edit)) + (details.length ? 1 : 0)
    if (bytes > 32 * 1024) break
    details.push(edit)
  }
  return {
    packageName: posix.basename(data.originalPath),
    copyPath: data.copyPath,
    originalPath: data.originalPath,
    revision: data.revision,
    edits: details,
    ...(details.length < edits.length ? { summary: nodeCounts(nodeRows(edits)) } : {}),
    ...(data.comparison ? { comparison: data.comparison } : {}),
  }
}
