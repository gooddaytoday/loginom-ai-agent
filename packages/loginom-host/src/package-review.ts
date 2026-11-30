import { Schema } from "effect"
import { PackagePath } from "./package-access"
import { CopyRevision } from "./package-copy"

const position = Schema.Struct({ x: Schema.Finite, y: Schema.Finite })
const node = Schema.Struct({ guid: Schema.NonEmptyString, label: Schema.String })
const link = Schema.Struct({
  source: node.fields.guid,
  target: node.fields.guid,
  output: Schema.NonEmptyString,
  input: Schema.NonEmptyString,
})
const edit = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(["node_added", "node_removed"]), node }),
  Schema.Struct({
    kind: Schema.Literal("node_renamed"),
    guid: node.fields.guid,
    from: Schema.String,
    to: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("node_moved"),
    guid: node.fields.guid,
    label: node.fields.label,
    from: position,
    to: position,
  }),
  Schema.Struct({ kind: Schema.Literal("node_configured"), guid: node.fields.guid, label: node.fields.label }),
  Schema.Struct({
    kind: Schema.Literals(["link_added", "link_removed"]),
    link,
    sourceLabel: node.fields.label,
    targetLabel: node.fields.label,
  }),
])

export const PackageRun = Schema.Struct({
  run: Schema.Struct({
    kind: Schema.Literal("executed"),
    executionId: Schema.NonEmptyString,
    scope: Schema.Literal("workspace"),
  }),
  table: Schema.Struct({
    kind: Schema.Literal("tableRead"),
    executionId: Schema.NonEmptyString,
    rowCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
})

export const PackageReview = Schema.Struct({
  packageName: Schema.NonEmptyString,
  copyPath: PackagePath,
  originalPath: PackagePath,
  revision: CopyRevision,
  schemaUrl: Schema.optionalKey(Schema.String),
  edits: Schema.Array(edit).check(Schema.isMaxLength(1600)),
  summary: Schema.optionalKey(Schema.Struct({
    added: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    changed: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    removed: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  })),
  comparison: Schema.optionalKey(Schema.Struct({ original: PackageRun, copy: PackageRun })),
})

type Reason = { kind: "renamed"; from: string } | { kind: "moved" | "links" | "configured" }
type NodeRow = { label: string; kind: "added" | "changed" | "removed"; reasons: Reason[] }

export function nodeRows(edits: typeof PackageReview.Type.edits) {
  const rows = new Map<string, NodeRow>()
  const row = (guid: string, label: string) => {
    const existing = rows.get(guid)
    if (existing) return existing
    const created: NodeRow = { label, kind: "changed", reasons: [] }
    rows.set(guid, created)
    return created
  }

  for (const entry of edits) {
    if (entry.kind === "node_added" || entry.kind === "node_removed") {
      rows.set(entry.node.guid, {
        label: entry.node.label,
        kind: entry.kind === "node_added" ? "added" : "removed",
        reasons: [],
      })
    }
    if (entry.kind === "node_renamed") {
      const renamed = row(entry.guid, entry.to)
      renamed.label = entry.to
      renamed.reasons.push({ kind: "renamed", from: entry.from })
    }
    if (entry.kind === "node_moved") row(entry.guid, entry.label).reasons.push({ kind: "moved" })
    if (entry.kind === "node_configured") row(entry.guid, entry.label).reasons.push({ kind: "configured" })
  }
  for (const entry of edits) {
    if (entry.kind !== "link_added" && entry.kind !== "link_removed") continue
    for (const endpoint of [row(entry.link.source, entry.sourceLabel), row(entry.link.target, entry.targetLabel)]) {
      if (endpoint.kind === "changed" && !endpoint.reasons.some((reason) => reason.kind === "links"))
        endpoint.reasons.push({ kind: "links" })
    }
  }
  return [...rows.values()]
}

export function nodeCounts(rows: readonly NodeRow[]) {
  const counts = { added: 0, changed: 0, removed: 0 }
  for (const row of rows) counts[row.kind]++
  return counts
}
