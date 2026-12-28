import { collapsedNodes, linkKey } from "./collapsed-nodes"
import { uploadName } from "./import-source-label"
import { compareFacts, peerLabel, portLabel, snapshotFacts, type Direction, type FactRow, type TranslateFacts } from "./package-changes-facts"

import { Option, Schema } from "effect"
import { PackageReview } from "@loginom-ai-agent/loginom-host/package-review"
import { guid, SchemaPair } from "./package-schema/contract"
import type { SessionMessageAssistant } from "@opencode/client/promise"

const metadata = Schema.Struct({
  loginomPackageChanges: Schema.Struct({
    v: Schema.Literal(1),
    sessionID: Schema.NonEmptyString,
    turnID: Schema.NonEmptyString,
    ...PackageReview.fields,
  }),
})

/** A comparison that the person asked for again. The page alone has it: nothing of it is in the conversation. */
type ComparedAgain = {
  /** The last answer of the conversation at that moment: the actions of the card need it to be the last one still. */
  seen: string
  /** The runtime refuses every action: it has not reviewed these files, or the open copy has changes that they do not have. */
  viewOnly?: true
}

export type PackageChanges = typeof metadata.Type.loginomPackageChanges & {
  again?: ComparedAgain
  /** What the files say now, after a later Save. The journal still knows the card by the revision above. */
  fresh?: typeof PackageReview.Type
  /** What became of the original since the copy was made from it. The runtime then refuses every action of the draft. */
  original?: "changed" | "missing"
}

/** The comparison to show: of the files as they are now, as far as the page knows them. */
export function shownChanges({ fresh, ...changes }: PackageChanges): PackageChanges {
  const { v, sessionID, turnID, again, original } = changes

  return fresh ? { ...fresh, v, sessionID, turnID, again, original } : changes
}

export const decodePackageChanges = Schema.decodeUnknownOption(metadata)

/**
 * The latest comparison that a confirmed Save left in these messages, with the key that its actions are kept under.
 * `deferred`: a Save after it, or the only one, was not compared. A later Save that was compared without a single edit
 * took back what the comparisons before it tell.
 */
export function latestChanges(
  session: { readonly id: string; readonly key: string; readonly directory: string },
  messages: readonly SessionMessageAssistant[],
  wanted: (review: PackageChanges) => boolean = () => true,
) {
  let deferred = false
  let original: PackageChanges["original"]

  for (const message of messages.toReversed()) {
    for (const part of message.content.toReversed()) {
      if (part.type !== "tool" || part.state.status !== "completed") continue
      const review: PackageChanges | undefined = Option.getOrUndefined(decodePackageChanges(part.state.metadata))?.loginomPackageChanges

      if (review?.sessionID === session.id && review.turnID === message.id &&
          (review.edits.length || review.summary) && wanted(review)) {
        return {
          key: JSON.stringify([session.key, session.directory, message.id, part.id, review.revision]),
          review: original ? { ...review, original } : review,
          deferred,
        }
      }

      if (part.state.metadata?.loginomPackageUnchanged === true) return { deferred }

      const skipped = part.state.metadata?.loginomCopyReviewSkipped

      if (part.state.metadata?.loginomCopyReviewDeferred === true || skipped !== undefined) deferred = true

      if (skipped === "original_changed") original ??= "changed"

      if (skipped === "original_missing") original ??= "missing"
    }
  }

  return { deferred }
}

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
export function place(value: string) {
  const [node, holder] = value.split("@")

  return { node: guid(node) ?? node, holder }
}

/** The submodels that Loginom made of existing steps or took apart again, and the edits that say nothing more than that. */
function movedSteps(changes: PackageChanges) {
  // Only a new or a removed submodel can hold them, so other comparisons do not decode their diagrams.
  const pair = changes.edits.some(({ kind }) => kind === "node_added" || kind === "node_removed") ? packageChangeDiagram(changes) : undefined

  if (!pair) return
  const { before, after, rerouted } = collapsedNodes(pair)
  const blocks = new Map([...before.blocks, ...after.blocks])

  if (!blocks.size) return
  const steps = new Set([...blocks.values()].flat().map((node) => node.guid))

  /** What a link that only goes another way now connects from end to end; nothing for a link that really changed. */
  const whole = ({ source, output, target, input }: EditLink) => {
    const from = place(source)
    const to = place(target)

    return rerouted.get(linkKey({
      source: { node_guid: from.node, port_guid: guid(output) ?? output },
      target: { node_guid: to.node, port_guid: guid(input) ?? input },
    }, from.holder ?? to.holder))
  }

  // Loginom adds and drops the boundary nodes and the variables of a submodel by itself; the diagram does not list them.
  const isService = (value: string, { submodels, blocks }: typeof before) => {
    const { node, holder = submodels.length === 1 ? submodels[0] : undefined } = place(value)

    return !before.nodes.has(node) && !after.nodes.has(node) && !!holder && blocks.has(holder)
  }

  const relinked = new Set(changes.edits.flatMap((entry) =>
    "link" in entry && !whole(entry.link) ? [entry.link.source, entry.link.target] : [],
  ))

  return {
    whole,
    of: (value: string) => blocks.get(place(value).node),
    isGone: (value: string) => isService(value, before),
    covers(entry: Edit) {
      if ("link" in entry) return false
      const value = "node" in entry ? entry.node.guid : entry.guid

      if (isService(value, before)) return true

      // The coordinates before and after belong to two different diagrams.
      if (entry.kind === "node_moved") return steps.has(place(value).node)

      return entry.kind === "node_added" && isService(value, after) && !relinked.has(value)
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
  const moved = movedSteps(changes)

  const row = (guid: string, label: string) => {
    const existing = rows.get(guid)

    if (existing) return existing
    const created: NodeRow = { label, kind: "changed", reasons: [], links: [] }
    rows.set(guid, created)

    return created
  }

  for (const entry of changes.edits) {
    if (moved?.covers(entry)) continue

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
      const node = row(entry.guid, entry.label)
      node.move = entry
      node.reasons.push({ kind: "moved" })
    }
  }

  for (const entry of changes.edits) {
    if (entry.kind !== "link_added" && entry.kind !== "link_removed") continue
    const { source, target, output, input } = entry.link
    // The submodel's own row tells a link that Loginom rerouted.
    const told = (end: string) => !moved?.isGone(end) && (!moved?.whole(entry.link) || !!moved.of(end))
    // A source outside the scenario has no name in the comparison and is no step of its own.
    const from = entry.sourceLabel && told(source) ? row(source, entry.sourceLabel) : undefined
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
  const joined = moved ? snapshotFacts(joinRerouted(changes.schemas, moved.whole), t, locale) : actual

  const coords = ({ x, y }: Position) => `${x}, ${y}`

  return [...rows].map(([guid, row]) => {
    const inside = moved?.of(guid)
    const steps = inside?.map((node) => uploadName(node.label))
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
      ...(steps
        ? [{ label: t("facts.steps"), ...(row.kind === "removed" ? { before: steps.join(", ") } : { after: steps.join(", ") }), same: false }]
        : []),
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
      stepGuids: inside?.flatMap((node) => node.guid ?? []),
      reasons: row.reasons,
      component: after?.component ?? before?.component,
      facts,
      linkChanges,
      settingsUnavailable,
    }
  })
}

/** The snapshots with each link that was cut at the border of a submodel in one piece, so that it is the same on both sides. */
function joinRerouted(schemas: PackageChanges["schemas"], whole: NonNullable<ReturnType<typeof movedSteps>>["whole"]) {
  if (!schemas) return

  type Link = (typeof schemas)["after"]["links"][number]

  const point = ({ node_guid, port_guid }: Link["source"]) => {
    const { node, holder } = place(node_guid)

    return JSON.stringify([holder ? `${node}@${holder}` : node, guid(port_guid) ?? port_guid])
  }

  const rerouted = ({ source, target }: Link) =>
    whole({ source: source.node_guid, output: source.port_guid, target: target.node_guid, input: target.port_guid })

  const all = [...schemas.before.links, ...schemas.after.links]
  const ends = new Map(all.flatMap(({ source, target }) => [source, target]).map((end) => [point(end), end]))

  const joined = all.flatMap(rerouted).flatMap((connection) => {
    const source = connection && ends.get(connection.from)
    const target = connection && ends.get(connection.to)

    return source && target ? [{ source, target }] : []
  })

  const join = (links: readonly Link[]) => [
    ...new Map([...links.filter((link) => !rerouted(link)), ...joined]
      .map((link) => [point(link.source) + point(link.target), link])).values(),
  ]

  return {
    ...schemas,
    before: { ...schemas.before, links: join(schemas.before.links) },
    after: { ...schemas.after, links: join(schemas.after.links) },
  }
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
    nodes: peerLabel(link.peer, t, link.peerPortName),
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
