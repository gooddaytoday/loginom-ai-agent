import {
  groupBlocksFindingId,
  isOffer,
  packageReviewPlanMarker,
  readPackageReviewPlan,
  tidySchemeFindingId,
  type PackageReviewReport,
} from "@loginom-ai-agent/loginom-agent/package-review"
import type { JsonValue, SessionMessageInfo, SessionMessageToolStateCompleted } from "@opencode/client/promise"
import { Option, Schema } from "effect"
import { decodePackageChanges, latestChanges, packageChangeDiagram, place, type nodeRows, type PackageChanges } from "./package-changes-data"
import { kept, samePackage, type ReviewOutcome } from "./package-review-machine"
import { readCopy } from "./package-schema/marks"
import { decodeFacts, savedPackagePath } from "./step-phrase"

type Row = ReturnType<typeof nodeRows>[number]

export type ReviewChanges = ReturnType<typeof reviewChanges>

type Review = { turnID: string; report: PackageReviewReport }

/** `apart`: the findings that this comparison has no answer for, see `fixedCopies`. */
type FixComparison = PackageChanges & { apart?: ReadonlySet<string> }

/**
 * What the fixes of a review changed in the copy: the latest comparison of the reviewed package in their turns. Every
 * comparison is with the original package, so the one of a further round holds the changes of the rounds before it.
 * `unchanged`: the latest comparison has no edit. It reads the scenario alone: a file with another connection differs too.
 * `copyPath`, `apart` and `apartAgain`: see `fixedCopies`. The comparison itself has `apart` too: `splitRows` gets nothing else.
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

  const copies = fixedCopies(history, review)
  const { apart } = copies
  const compared: FixComparison | undefined = found.review && (apart.size ? { ...found.review, apart } : found.review)

  return { ...found, ...copies, review: compared, unchanged: equal >= 0 && !found.review }
}

function fixPlan(message: SessionMessageInfo & { type: "user" }, { turnID }: Review) {
  const plan = readPackageReviewPlan(message.metadata?.[packageReviewPlanMarker])

  return plan?.reviewTurnID === turnID ? plan : undefined
}

const readCompared = Schema.decodeUnknownOption(Schema.Struct({ originalPath: Schema.String, copyPath: Schema.String }))

/** What the receipt of a step tells of a copy: which one is open, what a confirmed Save wrote and how that compared. */
function copyReceipt(metadata: NonNullable<SessionMessageToolStateCompleted["metadata"]>) {
  const facts = Option.getOrUndefined(decodeFacts(metadata.loginom))

  return {
    agentCopy: Option.getOrUndefined(readCopy(metadata.loginom))?.agentCopy,
    operationId: facts?.operationId,
    written: facts?.kind === "save" && facts.status === "SUCCEEDED" ? savedPackagePath(facts) : undefined,
    changes: Option.getOrUndefined(readCompared(metadata.loginomPackageChanges)),
    unchanged: metadata.loginomPackageUnchanged === true,
    skipped: metadata.loginomCopyReviewDeferred === true || metadata.loginomCopyReviewSkipped !== undefined,
  }
}

/**
 * `copyPath`: the file that the last confirmed Save of these fixes wrote, or without a Save the copy that was prepared for
 * them. After a result that the person has read the work goes on in the next file, and only its Save names that one. A Save
 * is of the copy when it says how it compared: a copy saved under a name of the person's own, and any other package, says
 * nothing.
 *
 * `apart`: the findings that the latest comparison has no answer for, because they were fixed in another copy. A
 * `dock_prepare` that names a new copy means that the one before is closed: its fixes went into the original, were
 * discarded or saved as a version. No step tells which, so only equal originals of the two comparisons bring the findings back.
 * `apartAgain`: the same for a comparison that the page makes now. That one is of the last saved copy, whatever was
 * compared before.
 */
function fixedCopies(messages: readonly SessionMessageInfo[], review: Review) {
  const ours = (originalPath: string) => samePackage(review.report.packagePath, originalPath)
  const counted = new Set<string>()
  // Each copy that was made has a number. A round and a comparison are of the copy that was there at their end.
  const rounds: { findings: string[]; copy: number }[] = []
  const comparisons = new Map<number, JsonValue>()
  let made = 0
  let compared: number | undefined
  let last: number | undefined
  let round: (typeof rounds)[number] | undefined
  let copy: { path: string; revision?: string } | undefined
  let open = false
  let prepared: string | undefined
  let saved: string | undefined

  for (const message of messages) {
    if (message.type === "user") {
      const plan = fixPlan(message, review)
      round = plan && { findings: plan.selected.map((item) => item.findingId), copy: made }

      if (round) rounds.push(round)
    }

    if (message.type !== "assistant") continue

    for (const part of message.content) {
      if (part.type !== "tool" || part.state.status !== "completed" || !part.state.metadata) continue
      const { agentCopy, operationId, written, changes, unchanged, skipped } = copyReceipt(part.state.metadata)

      if (agentCopy) open = ours(agentCopy.originalPath)

      if (agentCopy && open) {
        // After a discard the next copy has the same name.
        const renewed = copy?.revision && agentCopy.revision && copy.revision !== agentCopy.revision

        if (copy && (copy.path !== agentCopy.path || renewed)) made++
        copy = agentCopy

        if (round) prepared = copy.path
      }

      // An inspection repeats the receipt of an earlier Save.
      const own = open && !(operationId && counted.has(operationId)) && (written === copy?.path || unchanged || skipped)
      const path = changes ? ours(changes.originalPath) && changes.copyPath : own && written

      if (path) {
        if (operationId) counted.add(operationId)

        // The next file of the same copy: its revision is not known until it is opened again.
        if (copy?.path !== path) copy = { path }

        if (changes) comparisons.set(made, part.state.metadata.loginomPackageChanges)

        if (round) saved = path
      }

      if (!round) continue
      round.copy = made

      if (unchanged || (changes && path)) compared = made

      if (unchanged || skipped || path) last = made
    }
  }

  // A finding that was sent again is of its last round.
  const fixedIn = new Map(rounds.flatMap(({ findings, copy }) => findings.map((id) => [id, copy] as const)))

  const apartFrom = (shown: number | undefined): ReadonlySet<string> => {
    const answered = [...new Set(fixedIn.values())].filter((copy) =>
      shown === undefined || copy === shown || sameOriginal(comparisons.get(copy), comparisons.get(shown)))

    return new Set([...fixedIn].flatMap(([id, copy]) => (answered.includes(copy) ? [] : [id])))
  }

  return { copyPath: saved ?? prepared, apart: apartFrom(compared), apartAgain: apartFrom(last) }
}

/** Whether both comparisons are with one original, and not the later one with what the earlier made of it. */
function sameOriginal(...comparisons: (JsonValue | undefined)[]) {
  const [earlier, later] = comparisons.map((loginomPackageChanges) => {
    const changes = Option.getOrUndefined(decodePackageChanges({ loginomPackageChanges }))?.loginomPackageChanges
    const pair = changes && packageChangeDiagram(changes)

    return pair && { original: JSON.stringify(pair.before.workflows), copy: JSON.stringify(pair.after.workflows) }
  })

  return !!earlier && earlier.original === later?.original && earlier.original !== earlier.copy
}

/**
 * Every row of the copy's card where the review tells it: under each finding of the fix that names its node, in `offer`
 * when the line of «Навести порядок в схеме» already says the same, or else in `rest`. A new node is of a finding when a
 * link joins it to a node of that finding, unless that one did not work out. A finding without a change in its nodes has an empty list, and one whose
 * nodes the review gave no GUID for has none: whether they changed is not known. Neither has one that is `apart`: the
 * comparison is of another copy than the one it was fixed in.
 */
export function splitRows(rows: readonly Row[], changes: FixComparison, report: PackageReviewReport, outcome: ReviewOutcome) {
  const links = changes.edits.flatMap((edit) => (edit.kind === "link_added" ? [edit.link] : []))

  const nodesOf = (findingID: string) =>
    outcome.items.some(({ item }) => item.findingId === findingID) && !changes.apart?.has(findingID)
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

  // What did not work out has made no node and no link: those are of another finding, or left without one.
  const settingsOnly = (row: Row) => row.kind === "changed" && row.reasons.some(({ kind }) => kind !== "links")

  const findings = new Map(outcome.items.flatMap(({ item: { findingId }, status }) => {
    if (isOffer(findingId)) return []
    const nodes = nodesOf(findingId)
    const guids = guidsOf(findingId)
    const own = rows.filter((row) => belongs(row, guids) && (status !== "failed" || settingsOnly(row)))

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
