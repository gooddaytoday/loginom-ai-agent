import { compareFacts, portFact, snapshotFacts, type Direction, type TranslateFacts } from "./package-changes-facts"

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

type LinkPort = { direction: Direction; peers: Parameters<typeof portFact>[1][number][] }

type NodeRow = {
  label: string
  kind: "added" | "changed" | "removed"
  reasons: Reason[]
  rename?: { from: string; to: string }
  move?: { from: Position; to: Position }
  before: Map<string, LinkPort>
  after: Map<string, LinkPort>
}

export function nodeRows(changes: PackageChanges, t: TranslateFacts) {
  const rows = new Map<string, NodeRow>()

  const row = (guid: string, label: string) => {
    const existing = rows.get(guid)

    if (existing) return existing
    const created: NodeRow = { label, kind: "changed", reasons: [], before: new Map(), after: new Map() }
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

  const noteLink = (
    ports: Map<string, LinkPort>,
    direction: Direction,
    id: string,
    peer: LinkPort["peers"][number],
  ) => {
    const key = JSON.stringify([direction, id])
    const existing = ports.get(key)

    if (existing) existing.peers.push(peer)
    else ports.set(key, { direction, peers: [peer] })
  }

  for (const entry of changes.edits) {
    if (entry.kind !== "link_added" && entry.kind !== "link_removed") continue
    const { source, output, target, input } = entry.link
    const from = row(source, entry.sourceLabel)
    const to = row(target, entry.targetLabel)
    const side = entry.kind === "link_removed" ? "before" : "after"
    noteLink(from[side], "output", output, { node: target, port: input, label: entry.targetLabel })
    noteLink(to[side], "input", input, { node: source, port: output, label: entry.sourceLabel })

    for (const endpoint of [from, to]) {
      if (endpoint.kind === "changed" && !endpoint.reasons.some((reason) => reason.kind === "links"))
        endpoint.reasons.push({ kind: "links" })
    }
  }

  const snapshots = snapshotFacts(changes.schemas, t)

  const editPorts = (ports: Map<string, LinkPort>) =>
    new Map([...ports].map(([id, port]) => [id, portFact(port.direction, port.peers, t)]))

  const coords = ({ x, y }: Position) => `${x}, ${y}`

  return [...rows].map(([guid, row]) => {
    const before = snapshots?.before.get(guid)
    const after = snapshots?.after.get(guid)
    const hasSnapshots = (row.kind === "added" || !!before) && (row.kind === "removed" || !!after)

    const facts = [
      ...(hasSnapshots ? compareFacts(before?.settings, after?.settings) : []),
      ...compareFacts(
        hasSnapshots ? before?.ports : editPorts(row.before),
        hasSnapshots ? after?.ports : editPorts(row.after),
      ),
    ]

    if (row.move) {
      facts.unshift({
        label: t("facts.position"),
        before: coords(row.move.from),
        after: coords(row.move.to),
        same: false,
      })
    }

    if (!facts.length || row.kind !== "changed" || row.rename) {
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
