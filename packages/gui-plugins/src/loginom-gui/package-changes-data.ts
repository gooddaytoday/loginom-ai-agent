import { compareFacts, snapshotFacts, type Direction, type TranslateFacts } from "./package-changes-facts"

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

type Position = { x: number; y: number }

type Reason = { kind: "renamed"; from: string } | { kind: "moved" | "links" | "configured" }

type LinkChange = { kind: "link_added" | "link_removed"; direction: Direction; peer: string }

type NodeRow = {
  label: string
  kind: "added" | "changed" | "removed"
  reasons: Reason[]
  rename?: { from: string; to: string }
  move?: { from: Position; to: Position }
  links: LinkChange[]
}

export function nodeRows(changes: PackageChanges, t: TranslateFacts) {
  const rows = new Map<string, NodeRow>()

  const row = (guid: string, label: string) => {
    const existing = rows.get(guid)

    if (existing) return existing
    const created: NodeRow = { label, kind: "changed", reasons: [], links: [] }
    rows.set(guid, created)

    return created
  }

  for (const entry of changes.edits) {
    if (entry.kind === "node_added" || entry.kind === "node_removed") {
      const node = row(entry.node.guid, entry.node.label)
      node.kind = entry.kind === "node_added" ? "added" : "removed"
    }

    if (entry.kind === "node_renamed") {
      const renamed = row(entry.guid, entry.to)
      renamed.label = entry.to
      renamed.rename = entry
      renamed.reasons.push({ kind: "renamed", from: entry.from })
    }

    if (entry.kind === "node_configured") row(entry.guid, entry.label).reasons.push({ kind: "configured" })

    if (entry.kind === "node_moved") {
      const moved = row(entry.guid, entry.label)
      moved.move = entry
      moved.reasons.push({ kind: "moved" })
    }
  }

  for (const entry of changes.edits) {
    if (entry.kind !== "link_added" && entry.kind !== "link_removed") continue
    const { source, target } = entry.link
    const from = row(source, entry.sourceLabel)
    const to = row(target, entry.targetLabel)
    from.links.push({ kind: entry.kind, direction: "output", peer: entry.targetLabel })
    to.links.push({ kind: entry.kind, direction: "input", peer: entry.sourceLabel })

    for (const endpoint of [from, to]) {
      if (endpoint.kind === "changed" && !endpoint.reasons.some((reason) => reason.kind === "links"))
        endpoint.reasons.push({ kind: "links" })
    }
  }

  const snapshots = snapshotFacts(changes.schemas, t)

  const coords = ({ x, y }: Position) => `${x}, ${y}`

  return [...rows].map(([guid, row]) => {
    const before = snapshots?.before.get(guid)
    const after = snapshots?.after.get(guid)
    const hasSnapshots = !!snapshots && (row.kind === "added" || !!before) && (row.kind === "removed" || !!after)
    const facts = hasSnapshots
      ? [...compareFacts(before?.settings, after?.settings), ...compareFacts(before?.ports, after?.ports)]
      : []
    const linkChanges = hasSnapshots ? [] : row.links.map(({ kind, direction, peer }) =>
      t(kind === "link_added" ? "facts.linkAdded" : "facts.linkRemoved", {
        port: t(direction === "input" ? "facts.input" : "facts.output"),
        peer: t(direction === "input" ? "facts.from" : "facts.to", {
          nodes: t("facts.quoted", { name: peer || t("facts.node") }),
        }),
      }),
    )

    if (row.move) {
      facts.unshift({
        label: t("facts.position"),
        before: coords(row.move.from),
        after: coords(row.move.to),
        same: false,
      })
    }

    if ((!facts.length && !linkChanges.length) || row.kind !== "changed" || row.rename) {
      const beforeName = row.kind === "added" ? undefined : (row.rename?.from ?? before?.label ?? row.label)
      const afterName = row.kind === "removed" ? undefined : (row.rename?.to ?? after?.label ?? row.label)
      facts.unshift({ label: t("facts.name"), before: beforeName, after: afterName, same: beforeName === afterName })
    }

    return {
      label: row.label,
      kind: row.kind,
      reasons: row.reasons,
      component: after?.component ?? before?.component,
      facts,
      linkChanges,
    }
  })
}

export function comparisonRows(comparison: PackageChanges["comparison"]) {
  if (!comparison) return
  const { original, copy } = comparison

  if (original.run.executionId === copy.run.executionId) return

  if (original.table.executionId !== original.run.executionId || copy.table.executionId !== copy.run.executionId) return

  return { original: original.table.rowCount, copy: copy.table.rowCount }
}
