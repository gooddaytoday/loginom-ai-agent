import {
  groupBlocksFindingId,
  isOffer,
  packageReviewPlanMarker,
  readPackageReviewPlan,
  tidySchemeFindingId,
  type PackageReviewReport,
} from "@loginom-ai-agent/loginom-agent/package-review"
import type { SessionMessageInfo } from "@opencode/client/promise"
import { Option, Schema } from "effect"
import { latestChanges, place, type nodeRows, type PackageChanges } from "./package-changes-data"
import { kept, samePackage, type ReviewOutcome } from "./package-review-machine"
import { readCopy } from "./package-schema/marks"
import { decodeFacts, savedPackagePath } from "./step-phrase"

type Row = ReturnType<typeof nodeRows>[number]

export type ReviewChanges = ReturnType<typeof reviewChanges>

type Review = { turnID: string; report: PackageReviewReport }

/**
 * What the fixes of a review changed in the copy: the latest comparison of the reviewed package in their turns. Every
 * comparison is with the original package, so the one of a further round holds the changes of the rounds before it.
 * `unchanged`: the latest comparison has no edit. It reads the scenario alone: a file with another connection differs too.
 * `copyPath`: the file with the work of these turns, see `fixedCopy`.
 */
export function reviewChanges(
  session: Parameters<typeof latestChanges>[0],
  messages: readonly SessionMessageInfo[],
  review: Review,
  revertID?: string,
) {
  const history = kept(messages, revertID)
  let fixing = false

  const turns = history.flatMap((message) => {
    if (message.type === "user") fixing = !!fixPlan(message, review)

    return fixing && message.type === "assistant" ? [message] : []
  })

  // A Save compared without a single edit took back whatever the comparisons before it tell.
  const equal = turns.findLastIndex(({ content }) =>
    content.some((part) =>
      part.type === "tool" && part.state.status === "completed" && part.state.metadata?.loginomPackageUnchanged === true))

  const found = latestChanges(session, turns.slice(equal + 1), ({ originalPath }) =>
    samePackage(review.report.packagePath, originalPath))

  return { ...found, unchanged: equal >= 0 && !found.review, copyPath: fixedCopy(history, review) }
}

function fixPlan(message: SessionMessageInfo & { type: "user" }, { turnID }: Review) {
  const plan = readPackageReviewPlan(message.metadata?.[packageReviewPlanMarker])

  return plan?.reviewTurnID === turnID ? plan : undefined
}

const readCompared = Schema.decodeUnknownOption(Schema.Struct({ originalPath: Schema.String, copyPath: Schema.String }))

/**
 * The file that the last confirmed Save of these fixes wrote, or without a Save the copy that was prepared for them. After
 * a result that the person has read the work goes on in the next file, and only its Save names that one. A Save is of the
 * copy when it says how it compared: a copy saved under a name of the person's own, and any other package, says nothing.
 */
function fixedCopy(messages: readonly SessionMessageInfo[], review: Review) {
  const ours = (originalPath: string) => samePackage(review.report.packagePath, originalPath)
  const counted = new Set<string>()
  let fixing = false
  let open: string | undefined
  let prepared: string | undefined
  let saved: string | undefined

  for (const message of messages) {
    if (message.type === "user") fixing = !!fixPlan(message, review)

    if (message.type !== "assistant") continue

    for (const part of message.content) {
      if (part.type !== "tool" || part.state.status !== "completed") continue
      const metadata = part.state.metadata ?? {}
      const made = Option.getOrUndefined(readCopy(metadata.loginom))?.agentCopy

      if (made) {
        open = ours(made.originalPath) ? made.path : undefined

        if (fixing) prepared = open ?? prepared
      }

      const facts = Option.getOrUndefined(decodeFacts(metadata.loginom))
      const compared = Option.getOrUndefined(readCompared(metadata.loginomPackageChanges))

      const told = metadata.loginomPackageUnchanged === true || metadata.loginomCopyReviewDeferred === true ||
        metadata.loginomCopyReviewSkipped !== undefined

      // An inspection repeats the receipt of an earlier Save.
      const written = facts?.kind === "save" && facts.status === "SUCCEEDED" && !counted.has(facts.operationId)
        ? savedPackagePath(facts)
        : undefined

      const path = compared
        ? ours(compared.originalPath) && compared.copyPath
        : open && (written === open || told) && written

      if (!path) continue

      if (facts) counted.add(facts.operationId)
      open = path

      if (fixing) saved = path
    }
  }

  return saved ?? prepared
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
