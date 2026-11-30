import { Schema } from "effect"
import { PackageReview } from "@loginom-ai-agent/loginom-host/package-review"

const metadata = Schema.Struct({
  loginomPackageChanges: Schema.Struct({
    v: Schema.Literal(1),
    sessionID: Schema.NonEmptyString,
    turnID: Schema.NonEmptyString,
    ...PackageReview.fields,
  }),
})

export type PackageChanges = typeof metadata.Type.loginomPackageChanges
export const decodePackageChanges = Schema.decodeUnknownOption(metadata)

type Reason = { kind: "renamed"; from: string } | { kind: "moved" | "links" | "configured" }
type NodeRow = { label: string; kind: "added" | "changed" | "removed"; reasons: Reason[] }

export function nodeRows(edits: PackageChanges["edits"]) {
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

export function comparisonRows(comparison: PackageChanges["comparison"]) {
  if (!comparison) return
  const { original, copy } = comparison
  if (original.run.executionId === copy.run.executionId) return
  if (original.table.executionId !== original.run.executionId || copy.table.executionId !== copy.run.executionId) return
  return { original: original.table.rowCount, copy: copy.table.rowCount }
}
