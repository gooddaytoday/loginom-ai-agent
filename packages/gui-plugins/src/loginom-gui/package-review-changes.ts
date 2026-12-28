import {
  groupBlocksFindingId,
  isOffer,
  packageReviewPlanMarker,
  readPackageReviewPlan,
  tidySchemeFindingId,
  type PackageReviewReport,
} from "@loginom-ai-agent/loginom-agent/package-review"
import type { SessionMessageInfo } from "@opencode/client/promise"
import { Option } from "effect"
import { latestChanges, place, type nodeRows, type PackageChanges } from "./package-changes-data"
import { kept, samePackage, type ReviewOutcome } from "./package-review-machine"
import { readCopy } from "./package-schema/marks"

type Row = ReturnType<typeof nodeRows>[number]

export type ReviewChanges = ReturnType<typeof reviewChanges>

/**
 * What the fixes of a review changed in the copy: the latest comparison of the reviewed package in their turns. Every
 * comparison is with the original package, so the one of a further round holds the changes of the rounds before it.
 * `unchanged`: the latest comparison has no edit. It reads the scenario alone: a file with another connection differs too.
 * `copyPath`: the copy that these turns worked on, as far as a receipt names it together with this package.
 */
export function reviewChanges(
  session: Parameters<typeof latestChanges>[0],
  messages: readonly SessionMessageInfo[],
  review: { turnID: string; report: PackageReviewReport },
  revertID?: string,
) {
  let fixing = false

  const turns = kept(messages, revertID).flatMap((message) => {
    if (message.type === "user")
      fixing = readPackageReviewPlan(message.metadata?.[packageReviewPlanMarker])?.reviewTurnID === review.turnID

    return fixing && message.type === "assistant" ? [message] : []
  })

  // A Save compared without a single edit took back whatever the comparisons before it tell.
  const equal = turns.findLastIndex(({ content }) =>
    content.some((part) =>
      part.type === "tool" && part.state.status === "completed" && part.state.metadata?.loginomPackageUnchanged === true))

  const found = latestChanges(session, turns.slice(equal + 1), ({ originalPath }) =>
    samePackage(review.report.packagePath, originalPath))

  const copies = turns.flatMap(({ content }) =>
    content.flatMap((part) => {
      if (part.type !== "tool" || part.state.status !== "completed") return []
      const copy = Option.getOrUndefined(readCopy(part.state.metadata?.loginom))?.agentCopy

      return copy && samePackage(review.report.packagePath, copy.originalPath) ? [copy.path] : []
    }),
  )

  return { ...found, unchanged: equal >= 0 && !found.review, copyPath: copies.at(-1) ?? found.review?.copyPath }
}

/**
 * Every row of the copy's card where the review tells it: under each finding of the fix that names its node, in `offer`
 * when the line of «Навести порядок в схеме» already says the same, or else in `rest`. A new node is of a finding when a
 * link joins it to a node of that finding. A finding without a change in its nodes has an empty list, and one whose
 * nodes the review gave no GUID for has none: whether they changed is not known.
 */
export function splitRows(rows: readonly Row[], changes: PackageChanges, report: PackageReviewReport, outcome: ReviewOutcome) {
  const links = changes.edits.flatMap((edit) => (edit.kind === "link_added" ? [edit.link] : []))

  const nodesOf = (findingID: string) =>
    outcome.items.some(({ item }) => item.findingId === findingID)
      ? (report.findings.find((finding) => finding.id === findingID)?.nodes ?? [])
      : []

  const guidsOf = (findingID: string) => new Set(nodesOf(findingID).flatMap(({ guid }) => (guid ? [place(guid).node] : [])))
  const renamed = guidsOf(tidySchemeFindingId)
  const gathered = guidsOf(groupBlocksFindingId)

  const offered = (row: Row) =>
    row.stepGuids
      ? row.kind === "added" && row.stepGuids.some((step) => gathered.has(step))
      : row.kind === "changed" && renamed.has(place(row.guid).node) && row.reasons.every((reason) => reason.kind === "renamed")

  const belongs = (row: Row, guids: ReadonlySet<string>) => {
    const has = (guid: string) => guids.has(place(guid).node)

    if (has(row.guid)) return true

    // A submodel made of existing steps is no new node: its links to the neighbours are the ones that the steps had.
    if (row.stepGuids) return !offered(row) && row.stepGuids.some(has)

    return row.kind === "added" && links.some(({ source, target }) =>
      (source === row.guid && has(target)) || (target === row.guid && has(source)))
  }

  const findings = new Map(outcome.items.flatMap(({ item: { findingId } }) => {
    if (isOffer(findingId)) return []
    const nodes = nodesOf(findingId)
    const guids = guidsOf(findingId)
    const own = rows.filter((row) => belongs(row, guids))

    return own.length || (nodes.length && nodes.every((node) => node.guid)) ? [[findingId, own] as const] : []
  }))

  const placed = new Set([...findings.values()].flat())
  const others = rows.filter((row) => !placed.has(row))

  return { findings, offer: others.filter(offered), rest: others.filter((row) => !offered(row)) }
}

/** Whether the nodes of these rows still do what they did: a new name or place is no change of that. */
export const sameSettings = (rows: readonly Row[]) =>
  rows.every((row) => row.kind === "changed" && row.reasons.every(({ kind }) => kind === "renamed" || kind === "moved"))

/** The first lines of these rows and the lines left over. A node with lines on both sides is in both. */
export function cutRows(rows: readonly Row[], limit: number) {
  const shown: Row[] = []
  const more: Row[] = []
  let room = limit

  for (const row of rows) {
    if (!room) {
      more.push(row)
      continue
    }

    const facts = row.facts.slice(0, room)
    const linkChanges = row.linkChanges.slice(0, room - facts.length)
    const left = { facts: row.facts.slice(facts.length), linkChanges: row.linkChanges.slice(linkChanges.length) }
    shown.push({ ...row, facts, linkChanges })

    if (left.facts.length || left.linkChanges.length) more.push({ ...row, ...left, settingsUnavailable: false })
    room -= Math.max(1, facts.length + linkChanges.length)
  }

  return { shown, more }
}
