import { createHash } from "node:crypto"
import { posix } from "node:path"
import { replacementFingerprint } from "../../loginom-runtime/src/package-copy-source.mjs"
import { PackagePath } from "./package-access"
import { type CopyComparison, CopyRevision } from "./package-copy"
import { type CopyReviewSkip, PackageReview, PackageRun, type PackageReviewSchemas } from "./package-review"
import { projectVerifiedSavePair } from "./package-review-schema"
import { Option, Schema } from "effect"

type Graph = Awaited<ReturnType<typeof import("./package-docs/extract-bytes").reviewGraphs>>[number]
type ReviewNode = NonNullable<ReturnType<Graph["nodes"]["get"]>>
type SavedLink = NonNullable<ReturnType<Graph["links"]["get"]>>
type HistoryNode = PackageReviewSchemas["before"]["nodes"][number]
type Edit = (typeof PackageReview.Type.edits)[number]

const filterOperands = ["value", "lower_bound", "upper_bound"] as const
const inputKey = (link: SavedLink) => JSON.stringify([link.target_node_guid, link.target_port_guid])
const maxSchemaBytes = 64 * 1024
const jsonBytes = (value: PackageReviewSchemas | HistoryNode) => Buffer.byteLength(JSON.stringify(value), "utf8")

const maxArchiveBytes = 2 * 1024 * 1024
const archive = Schema.NonEmptyString.check(Schema.isMaxLength(Math.ceil(maxArchiveBytes / 3) * 4))
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")
const draftReview = Schema.Struct({ copy: Schema.Struct({
  original: PackagePath, path: PackagePath, baseline: CopyRevision, reviewID: CopyRevision, review: CopyRevision,
}) })
const copyRecord = Schema.Struct({
  pending: Schema.optionalKey(Schema.Unknown),
  copy: Schema.optionalKey(Schema.Struct({
    original: PackagePath,
    path: PackagePath,
    next: Schema.optionalKey(Schema.Unknown),
    baseline: Schema.optionalKey(CopyRevision),
    reviewID: Schema.optionalKey(CopyRevision),
    review: Schema.optionalKey(CopyRevision),
    discarded: Schema.optionalKey(Schema.Unknown),
    replacement: Schema.optionalKey(Schema.Unknown),
  })),
})

export async function refreshPackageReview(
  copyPath: string,
  revision: string,
  journal: unknown,
  read: (path: string) => Promise<Buffer | null>,
) {
  const unavailable = { kind: "unavailable" as const }
  const entry = Option.getOrUndefined(Schema.decodeUnknownOption(draftReview)(journal))?.copy
  if (!entry || entry.path !== copyPath || entry.review !== revision) return unavailable

  const copy = await read(copyPath)
  if (!copy) return unavailable

  const originalPath = entry.original
  const copyHash = sha256(copy)
  const current = replacementFingerprint({ originalPath, copyPath, originalHash: entry.baseline, copyHash, reviewID: entry.reviewID })
  if (current === revision) return

  const original = await read(originalPath)
  if (!original || sha256(original) !== entry.baseline) return unavailable

  const value = await projectPackageReview({
    originalPath, copyPath, revision: current, original: original.toString("base64"), copy: copy.toString("base64"),
  }, true)
  return value ? { kind: "changed" as const, value } : unavailable
}

/** Compares the saved files of a copy on the person's request, by the copy's record. Only the runtime writes that record. */
export async function comparePackageCopy(
  copyPath: string,
  journal: unknown,
  { home, canonical, read, review, unsaved }: {
    home: string
    canonical(path: string): string
    read(path: string): Promise<Buffer | null>
    /** Lets the conversation's open window review the copy, if there is one, and returns the record after it. */
    review(path: string): Promise<unknown>
    unsaved(): Promise<boolean | undefined>
  },
): Promise<typeof CopyComparison.Type> {
  const skipped = (reason: typeof CopyReviewSkip.Type) => ({ kind: "skipped" as const, reason })
  const { pending, copy } = Schema.decodeUnknownSync(copyRecord)(journal)
  const path = canonical(copyPath)
  const found = copy !== undefined && canonical(copy.path) === path

  // The record keeps the last copy only: an earlier one of this account is closed, one of another account was never here.
  if (!found && (!(copy || pending) || !(path.startsWith(home) || path.startsWith("/common/")))) return skipped("other_connection")
  if (pending || (typeof copy?.next === "string" && canonical(copy.next) === path)) return skipped("busy")
  if (!found || copy.discarded || copy.replacement) return skipped("closed")

  const original = await read(copy.original).catch(() => null)
  const saved = original && await read(copy.path).catch(() => null)
  if (!original || !saved) return skipped("unreadable")
  if (Math.max(original.length, saved.length) > maxArchiveBytes) return skipped("too_large")

  const files = { originalPath: copy.original, copyPath: copy.path, originalHash: sha256(original), copyHash: sha256(saved) }
  const originalChanged = files.originalHash !== copy.baseline
  // Another review of a reviewed copy would take the actions from the card that the conversation already has.
  const record = copy.review || originalChanged ? copy
    : Schema.decodeUnknownSync(copyRecord)(await review(copy.path)).copy
  const recorded = originalChanged ? undefined : record?.review
  const value = await projectPackageReview({
    originalPath: copy.original, copyPath: copy.path, original: original.toString("base64"), copy: saved.toString("base64"),
    // The runtime replaces the original by the revision of the files as they are now, a changed original too. Where it must
    // not, the revision is one that it never computes: its own review IDs are random or absent.
    revision: replacementFingerprint({ ...files, reviewID: recorded ? record?.reviewID : "view-only" }),
  }, true)
  if (!value) return skipped("unreadable")

  const dirty = await unsaved()
  if (!value.edits.length) return dirty ? skipped("copy_unsaved") : { kind: "unchanged", ...(dirty === false && { unsaved: dirty }) }
  return {
    kind: "changed", value,
    ...(recorded ? { review: recorded } : { viewOnly: true, ...(originalChanged && { originalChanged }) }),
    ...(dirty !== undefined && { unsaved: dirty }),
  }
}
const review = Schema.decodeUnknownOption(
  Schema.Struct({
    originalPath: PackagePath,
    copyPath: PackagePath,
    revision: CopyRevision,
    original: archive,
    copy: archive,
    comparison: Schema.optionalKey(Schema.Struct({
      original: PackageRun,
      copy: PackageRun,
      output: Schema.optionalKey(Schema.Struct({ node: Schema.NonEmptyString, port: Schema.NonEmptyString })),
    })),
  }),
)

export async function projectPackageReview(value: unknown, includeEmpty = false) {
  const data = Option.getOrUndefined(review(value))

  if (!data) return
  const { repeatedNodeKey, reviewGraphs } = await import("./package-docs/extract-bytes")
  const original = Buffer.from(data.original, "base64")
  const copy = Buffer.from(data.copy, "base64")
  const [before, after] = await reviewGraphs([original, copy]).catch(() => [])

  if (!before || !after) return
  const edits: Edit[] = []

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

    if (previous.settings !== next.settings || columnsChanged(previous.columns, next.columns))
      edits.push({ kind: "node_configured", guid, label })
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

  if (!edits.length && !includeEmpty) return
  const affected = new Set(
    edits.flatMap((edit) =>
      "link" in edit ? [edit.link.source, edit.link.target] : ["node" in edit ? edit.node.guid : edit.guid],
    ),
  )
  const fullSchemas: PackageReviewSchemas = {
    scope: "changed_nodes",
    before: historySchema(before, affected),
    after: historySchema(after, affected, before),
  }
  const schemas = jsonBytes(fullSchemas) <= maxSchemaBytes ? fullSchemas : settingsSchema(before, after, edits)
  const schemaPair = await projectVerifiedSavePair({
    revision: data.revision,
    original: {
      path: data.originalPath,
      bytes: original,
      settings: (guid, owner) => {
        const node = before.nodes.get(guid) ?? before.nodes.get(repeatedNodeKey(guid, owner))
        if (node) return historyNode(node)
      },
    },
    copy: {
      path: data.copyPath,
      bytes: copy,
      settings: (guid, owner) => {
        const node = after.nodes.get(guid) ?? after.nodes.get(repeatedNodeKey(guid, owner))
        if (node) return historyNode(node, before.nodes.get(node.guid))
      },
    },
  })
  const comparison = data.comparison
  const output = comparison?.output
  const node = output && [...after.nodes.values()].find((node) => guidKey(node.guid) === guidKey(output.node))
  const outputName = output && node?.facts.ports
    .find((port) => port.direction === "output" && guidKey(port.guid) === guidKey(output.port))?.name.trim().slice(0, 160)

  return {
    packageName: posix.basename(data.originalPath),
    copyPath: data.copyPath,
    originalPath: data.originalPath,
    revision: data.revision,
    edits,
    ...(schemas ? { schemas } : {}),
    ...(schemaPair ? { schemaPair } : {}),
    ...(comparison ? {
      comparison: { original: comparison.original, copy: comparison.copy, ...(outputName && { outputName }) },
    } : {}),
  }
}

/**
 * Loginom repeats the name, label, type and kind of a column in every node below its source, and adds, drops and renames it
 * there too. So the two versions of a node are compared by what it sets itself in the columns that both have. A column that
 * only the copy has counts when the node already set or used it, because Loginom adds one without a setting; not when it has
 * the settings of a column that is gone, because then the source has renamed it.
 */
function columnsChanged(before: ReviewNode["columns"], after: ReviewNode["columns"]) {
  const shared = (own: ReviewNode["columns"], other: ReviewNode["columns"]) =>
    JSON.stringify([...own].flatMap(([key, column]) => (other.has(key) ? [[key, column.own]] : [])))
  if (shared(before, after) !== shared(after, before)) return true

  const gone = new Set([...before].flatMap(([key, column]) => (after.has(key) ? [] : [column.own])))
  return [...after].some(([key, column]) => column.used && !before.has(key) && !gone.has(column.own))
}

function guidKey(guid: string) {
  return guid.replace(/[{}]/g, "").toLowerCase()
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
    const { guid, label, facts } = node
    if (!affected.has(guid)) {
      const ports = neighbors.get(guid)
      if (ports) nodes.push({ guid, label, ports: facts.ports.filter((port) => ports.has(port.guid)) })
      continue
    }
    nodes.push(historyNode(node, baseline?.nodes.get(guid)))
  }
  return { nodes, links }
}

function historyNode(node: ReviewNode, previous?: ReviewNode): HistoryNode {
  const { guid, label, fileFingerprint, facts } = node
  const file = facts.text_import
  const hiddenChange =
    file?.file_or_url !== undefined &&
    previous?.fileFingerprint !== undefined &&
    previous.fileFingerprint !== fileFingerprint &&
    previous.facts.text_import?.file_or_url === file.file_or_url
  return {
    guid,
    label,
    ...facts,
    ...(hiddenChange && { text_import: { ...file, hidden_source_changed: true } }),
    ...(previous && hiddenFilterChanged(previous, node) && { hidden_filter_changed: true }),
  }
}

function settingsSchema(before: Graph, after: Graph, edits: readonly Edit[]): PackageReviewSchemas | undefined {
  const beforeNodes: HistoryNode[] = []
  const afterNodes: HistoryNode[] = []
  const schema: PackageReviewSchemas = {
    scope: "changed_settings",
    before: { nodes: beforeNodes, links: [] },
    after: { nodes: afterNodes, links: [] },
  }
  let bytes = jsonBytes(schema)
  for (const edit of edits) {
    if (edit.kind !== "node_configured" && edit.kind !== "node_added" && edit.kind !== "node_removed") continue
    const guid = "node" in edit ? edit.node.guid : edit.guid
    const previous = before.nodes.get(guid)
    const next = after.nodes.get(guid)
    const pair = changedSettings(previous && historyNode(previous), next && historyNode(next, previous))
    if (!pair) continue

    const [left, right] = pair
    const leftBytes = left ? jsonBytes(left) + (beforeNodes.length ? 1 : 0) : 0
    const rightBytes = right ? jsonBytes(right) + (afterNodes.length ? 1 : 0) : 0
    const addition = leftBytes + rightBytes
    if (bytes + addition > maxSchemaBytes) continue
    if (left) beforeNodes.push(left)
    if (right) afterNodes.push(right)
    bytes += addition
  }
  if (beforeNodes.length || afterNodes.length) return schema
}

function changedSettings(before: HistoryNode | undefined, after: HistoryNode | undefined) {
  const filter = after?.hidden_filter_changed ||
    JSON.stringify(before?.filter_conditions) !== JSON.stringify(after?.filter_conditions)
  const grouping = JSON.stringify(before?.grouping_fields) !== JSON.stringify(after?.grouping_fields)
  const file = after?.text_import?.hidden_source_changed ||
    before?.text_import?.file_or_url !== after?.text_import?.file_or_url
  const separator = before?.text_import?.column_separator !== after?.text_import?.column_separator
  const formulas = JSON.stringify(before?.expressions) !== JSON.stringify(after?.expressions)
  const keys = JSON.stringify(before?.join_keys) !== JSON.stringify(after?.join_keys)
  const sorting = JSON.stringify(before?.sort_fields) !== JSON.stringify(after?.sort_fields)
  if (!filter && !grouping && !file && !separator && !formulas && !keys && !sorting) return

  const pick = (node: HistoryNode): HistoryNode => {
    const { guid, label, component, filter_conditions, hidden_filter_changed, grouping_fields } = node
    const { expressions, join_keys, sort_fields, field_labels } = node
    const { file_or_url, hidden_source_changed, column_separator } = node.text_import ?? {}
    return {
      guid,
      label,
      ports: [],
      ...(component && { component }),
      ...(filter && filter_conditions && { filter_conditions }),
      ...(hidden_filter_changed && { hidden_filter_changed }),
      ...(grouping && grouping_fields && { grouping_fields }),
      ...(formulas && expressions && { expressions }),
      ...(keys && join_keys && { join_keys }),
      ...(sorting && sort_fields && { sort_fields }),
      ...(field_labels && { field_labels }),
      ...((file || separator) && {
        text_import: {
          ...(file && file_or_url !== undefined && { file_or_url }),
          ...(file && hidden_source_changed && { hidden_source_changed }),
          ...(separator && column_separator !== undefined && { column_separator }),
        },
      }),
    }
  }
  return [before && pick(before), after && pick(after)] as const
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
