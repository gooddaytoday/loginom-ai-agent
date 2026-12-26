import { collapsedNodes, linkKey } from "./collapsed-nodes"
import { uploadName } from "./import-source-label"
import { compareFacts, peerLabel, portLabel, snapshotFacts, type Direction, type FactRow, type TranslateFacts } from "./package-changes-facts"

import { Option, Schema } from "effect"
import { PackageReview } from "@loginom-ai-agent/loginom-host/package-review"
import { guid, SchemaPair } from "./package-schema/contract"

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

export type ChangesWithSchema = PackageChanges & { schemaDiff: SchemaPair }

const decodeSchemaPair = Schema.decodeUnknownOption(SchemaPair)

export function packageChangeDiagram(changes: PackageChanges): SchemaPair | undefined {
  const pair = changes.schemaPair

  if (!pair || pair.revision !== changes.revision || changes.copyPath === changes.originalPath) return
  const decoded = Option.getOrUndefined(decodeSchemaPair(pair))

  if (decoded?.before.packagePath === changes.originalPath && decoded.after.packagePath === changes.copyPath)
    return decoded
}

type Edit = PackageChanges["edits"][number]

type EditLink = Extract<Edit, { link: unknown }>["link"]

/** A GUID that the package repeats is written as `guid@holder` in the comparison. */
function place(value: string) {
  const [node, holder] = value.split("@")

  return { node: guid(node) ?? node, holder }
}

/** The submodels that Loginom made of existing steps, and the edits that say nothing more than that. */
function collapsedSteps(changes: PackageChanges) {
  // Only a new submodel can hold them, so other comparisons do not decode their diagrams.
  const pair = changes.edits.some((entry) => entry.kind === "node_added") ? packageChangeDiagram(changes) : undefined
  const collapsed = pair && collapsedNodes(pair)

  if (!collapsed?.blocks.size) return
  const { blocks, nodes, rerouted, submodels } = collapsed
  const steps = new Set([...blocks.values()].flat().map((node) => node.guid))

  const isRerouted = ({ source, output, target, input }: EditLink) => {
    const from = place(source)
    const to = place(target)

    return rerouted.has(linkKey({
      source: { node_guid: from.node, port_guid: guid(output) ?? output },
      target: { node_guid: to.node, port_guid: guid(input) ?? input },
    }, from.holder ?? to.holder))
  }

  const relinked = new Set(changes.edits.flatMap((entry) =>
    "link" in entry && !isRerouted(entry.link) ? [entry.link.source, entry.link.target] : [],
  ))

  return {
    isRerouted,
    of: (value: string) => blocks.get(place(value).node),
    covers(entry: Edit) {
      // The coordinates before and after belong to two different diagrams.
      if (entry.kind === "node_moved") return steps.has(place(entry.guid).node)

      if (entry.kind !== "node_added") return false
      const { node, holder = submodels.length === 1 ? submodels[0] : undefined } = place(entry.node.guid)

      // Loginom adds the boundary nodes and the variables of a submodel by itself; the diagram does not list them.
      return !nodes.has(node) && !!holder && blocks.has(holder) && !relinked.has(entry.node.guid)
    },
  }
}

type Position = { x: number; y: number }

type Reason = { kind: "renamed"; from: string } | { kind: "moved" | "links" | "configured" }

type LinkChange = {
  kind: "link_added" | "link_removed"
  direction: Direction
  port: string
  portName?: string
  peer: string
  peerPortName?: string
  soleInputLink?: boolean
}

type NodeRow = {
  label: string
  kind: "added" | "changed" | "removed"
  reasons: Reason[]
  rename?: { from: string; to: string }
  move?: { from: Position; to: Position }
  links: LinkChange[]
}

export function nodeRows(changes: PackageChanges, t: TranslateFacts, locale = "ru") {
  const rows = new Map<string, NodeRow>()
  const collapsed = collapsedSteps(changes)

  const row = (guid: string, label: string) => {
    const existing = rows.get(guid)

    if (existing) return existing
    const created: NodeRow = { label, kind: "changed", reasons: [], links: [] }
    rows.set(guid, created)

    return created
  }

  for (const entry of changes.edits) {
    if (collapsed?.covers(entry)) continue

    if (entry.kind === "node_added" || entry.kind === "node_removed") {
      const node = row(entry.node.guid, entry.node.label)
      node.kind = entry.kind === "node_added" ? "added" : "removed"
    }

    if (entry.kind === "node_renamed") {
      const renamed = row(entry.guid, entry.to)
      renamed.label = entry.to
      renamed.rename = entry
      renamed.reasons.push({ kind: "renamed", from: uploadName(entry.from) })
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
    const { source, target, output, input } = entry.link
    // The submodel's own row tells a link that Loginom rerouted through it.
    const told = (end: string) => !collapsed?.isRerouted(entry.link) || !!collapsed.of(end)
    const from = told(source) ? row(source, entry.sourceLabel) : undefined
    const to = told(target) ? row(target, entry.targetLabel) : undefined
    from?.links.push({
      kind: entry.kind, direction: "output", port: output, portName: entry.sourcePortName,
      peer: entry.targetLabel, peerPortName: entry.targetPortName,
    })
    to?.links.push({
      kind: entry.kind, direction: "input", port: input, portName: entry.targetPortName,
      peer: entry.sourceLabel, peerPortName: entry.sourcePortName, soleInputLink: entry.soleInputLink,
    })

    for (const endpoint of [from, to].filter((end) => end !== undefined)) {
      if (endpoint.kind === "changed" && !endpoint.reasons.some((reason) => reason.kind === "links"))
        endpoint.reasons.push({ kind: "links" })
    }
  }

  const actual = snapshotFacts(changes.schemas, t, locale)
  const joined = collapsed ? snapshotFacts(joinRerouted(changes.schemas, collapsed.isRerouted), t, locale) : actual

  const coords = ({ x, y }: Position) => `${x}, ${y}`

  return [...rows].map(([guid, row]) => {
    const steps = collapsed?.of(guid)?.map((node) => uploadName(node.label))
    const snapshots = steps ? actual : joined
    const before = snapshots?.before.get(guid)
    const after = snapshots?.after.get(guid)
    const hasSnapshots = !!snapshots && (row.kind === "added" || !!before) && (row.kind === "removed" || !!after)
    const hasPortSnapshots = hasSnapshots && changes.schemas?.scope === "changed_nodes"
    const fallback = hasPortSnapshots ? undefined : linkFallback(row.links, t)
    const settings = hasSnapshots ? compareFacts(before?.settings, after?.settings) : []

    const settingsUnavailable = row.kind === "changed"
      ? row.reasons.some((reason) => reason.kind === "configured") && !settings.some((fact) => !fact.same)
      : !hasSnapshots && !steps

    const facts: FactRow[] = [
      ...(steps ? [{ label: t("facts.steps"), after: steps.join(", "), same: false }] : []),
      ...settings,
      ...(hasPortSnapshots ? compareFacts(before?.ports, after?.ports) : (fallback?.facts ?? [])),
    ]

    const linkChanges = fallback?.events ?? []

    if (row.move) {
      facts.unshift({
        label: t("facts.position"),
        before: coords(row.move.from),
        after: coords(row.move.to),
        same: false,
      })
    }

    if ((!facts.length && !linkChanges.length && !settingsUnavailable) || row.kind !== "changed" || row.rename) {
      const beforeName = row.kind === "added" ? undefined : uploadName(row.rename?.from ?? before?.label ?? row.label)
      const afterName = row.kind === "removed" ? undefined : uploadName(row.rename?.to ?? after?.label ?? row.label)
      facts.unshift({ label: t("facts.name"), before: beforeName, after: afterName, same: beforeName === afterName })
    }

    return {
      guid,
      label: uploadName(row.label),
      kind: row.kind,
      steps: steps?.length,
      reasons: row.reasons,
      component: after?.component ?? before?.component,
      facts,
      linkChanges,
      settingsUnavailable,
    }
  })
}

/** The snapshots with each link that was cut at the border of a new submodel in one piece again, as it was. */
function joinRerouted(schemas: PackageChanges["schemas"], isRerouted: (link: EditLink) => boolean) {
  if (!schemas) return

  const rerouted = ({ source, target }: (typeof schemas)["after"]["links"][number]) =>
    isRerouted({ source: source.node_guid, output: source.port_guid, target: target.node_guid, input: target.port_guid })

  const links = [
    ...schemas.after.links.filter((link) => !rerouted(link)),
    ...schemas.before.links.filter(rerouted),
  ]

  return { ...schemas, after: { ...schemas.after, links } }
}

function linkFallback(links: LinkChange[], t: TranslateFacts) {
  const inputs = new Map<string, LinkChange[]>()

  for (const link of links) {
    if (link.direction !== "input" || !link.soleInputLink || !link.peerPortName) continue
    const matches = inputs.get(link.port)

    if (matches) matches.push(link)
    else inputs.set(link.port, [link])
  }

  const paired = new Set<LinkChange>()
  const facts: FactRow[] = []

  const peer = (link: LinkChange) => t(link.direction === "input" ? "facts.from" : "facts.to", {
    nodes: peerLabel(link.peer || t("facts.node"), t, link.peerPortName),
  })

  for (const links of inputs.values()) {
    if (links.length !== 2) continue
    const before = links.find((link) => link.kind === "link_removed")
    const after = links.find((link) => link.kind === "link_added")

    if (!before || !after) continue
    facts.push({
      label: portLabel("input", t, after.portName || before.portName),
      before: peer(before),
      after: peer(after),
      same: false,
    })
    paired.add(before)
    paired.add(after)
  }

  const events = links.flatMap((link) =>
    paired.has(link) ? [] : [t(link.kind === "link_added" ? "facts.linkAdded" : "facts.linkRemoved", {
      port: portLabel(link.direction, t, link.portName),
      peer: peer(link),
    })],
  )

  return { facts, events }
}

export function comparisonRows(comparison: PackageChanges["comparison"]) {
  if (!comparison) return
  const { original, copy } = comparison

  if (original.run.executionId === copy.run.executionId) return

  if (original.table.executionId !== original.run.executionId || copy.table.executionId !== copy.run.executionId) return

  return { original: original.table.rowCount, copy: copy.table.rowCount, outputName: comparison.outputName }
}

/** A card counts only what happened: a zero says nothing. */
export function shownCounts(counts: { added: number; changed: number; removed: number }) {
  return (["added", "changed", "removed"] as const).flatMap((kind) =>
    counts[kind] ? [{ kind, number: counts[kind] }] : [],
  )
}

/** A copy is named by its file; the full place on the server stays in the tooltip. */
export function copyLabel(path: string) {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.lgp$/i, "")
}
