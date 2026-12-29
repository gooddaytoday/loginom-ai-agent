// The end of a turn that left its own to-do list undone. A model, above all at a low effort, may save a draft halfway
// and report it as the result, although nothing stopped it. The to-do list is what it promised, and the person follows
// the work by it, so the service keeps the same execution working instead of leaving that to the person. A fix from the
// review card owes one thing more: what came of each finding.
import type { SessionDomain } from "@opencode/plugin/promise/session"
import type { SessionMessage } from "@opencode/schema/session-message"
import { isRecord } from "@opencode/util/record"
import { looseSteps, type LooseSteps } from "./block-steps"
import { type DataFact, decisionsMarker, decisionsReportTool, type DecisionsReport, readDecisions, standingTotals } from "./decisions-contract"
import { savedItself } from "./draft-autosave"
import {
  changedFindings, detailsRefusal, fixNumbersSource, isOffer, type NumbersRead, packageFixMarker, packageFixReportTool, packageReviewReportTool, readPackageFixRecord, refusedRead, samePackage,
  type PackageFixRecord, type PackageFixReport, type PackageReviewPlan,
} from "./package-review-contract"
import { planner, planningCall } from "./planning"
import { facts, isPoll, openedPackage, replyTexts, settingsLeft, stepShown, succeeded, type Attempt } from "./step-attempts"

type Messages = Awaited<ReturnType<SessionDomain["turnMessages"]>>
type Call = Extract<Extract<Messages[number], { type: "assistant" }>["content"][number], { type: "tool" }>

export const unfinishedSource = "loginom.unfinished"
export const calledOffSource = "loginom.called-off"
export const fixReportSource = "loginom.fix-report"
export const fixStartSource = "loginom.fix-start"
export const reviewReportSource = "loginom.review-report"
export const blocksSource = "loginom.blocks"
export const blocksLeftSource = "loginom.blocks-left"
export const decisionsSource = "loginom.decisions"
/** Metadata of an accepted report, beside its record: the facts that it answered, as they read then. */
export const decisionsFactsMarker = "loginomDecisionsFacts"
const mostRounds = 10

/** Whether the agent has a reason to end the turn: a refusal, a failure, or a card that waits for the person. */
const blocked = (call: Call) => {
  if (call.state.status !== "completed") return true
  const status = facts(call)?.status
  return (status !== undefined && status !== "SUCCEEDED") || awaitsConnection(call)
}

/** A refusal that changed nothing and asks for a corrected request: the agent can go on, with this step or without it. */
const correctable = (call: Call) => {
  const loginom = call.state.status === "streaming" ? undefined : call.state.metadata?.loginom
  const step = isRecord(loginom) && isRecord(loginom.step) ? loginom.step : undefined
  return step?.outcome === "not_applied" && step.retryAvailable === true
}

const awaitsConnection = (call: Call) =>
  call.state.status === "completed" && call.state.metadata?.connectionRequired === true

const acceptedReport = (call: Call) => call.name === packageFixReportTool && call.state.status === "completed"

/** So many changed steps are a piece of work of its own. A build that goes step by step shows the person each of them. */
const manyChanged = 3
const longestRequest = 2_000

const acceptedDecisions = (call: Call) => call.name === decisionsReportTool && call.state.status === "completed"

const openRefusal = "Not finished yet: "
/** How often a report comes back while nothing in it moves. Then it is taken: the card must not stay without a result. */
const idleRefusals = 2
/**
 * Whether the turn was told so often what is wrong with the words and the numbers of its report. Then it is taken without
 * them: a model that repeats the mistake would go round in it, or stop and leave the card without what came of the findings.
 */
export const detailsSettled = (messages: Messages) =>
  callsOf(messages).filter(
    ({ name, state }) => name === packageFixReportTool && state.status === "error" && state.error.message.includes(detailsRefusal),
  ).length >= idleRefusals
/** How often a turn is reminded of a report that was refused after the last reminder. */
const mostReminders = 3

const refusedOpen = (call: Call) =>
  call.name === packageFixReportTool && call.state.status === "error" && call.state.error.message.startsWith(openRefusal)

const callsOf = (messages: readonly SessionMessage.MediaInfo[]) =>
  messages.flatMap((message) =>
    message.type === "assistant" ? message.content.flatMap((part) => (part.type === "tool" ? [part] : [])) : [],
  )

/** The steps of the to-do list in one of these states, as the model last wrote it. */
function listed(calls: readonly Call[], ...statuses: unknown[]) {
  const lists = calls.flatMap(({ name, state }): unknown[][] =>
    name === "todowrite" && state.status === "completed" && Array.isArray(state.input.todos) ? [state.input.todos] : [],
  )
  return (lists.at(-1) ?? []).flatMap((todo) =>
    isRecord(todo) && statuses.includes(todo.status) ? [String(todo.content)] : [],
  )
}

/** Whether the last answer ends by asking the person something. */
function endsWithQuestion(messages: Messages) {
  const answer = messages.findLast((message) => message.type === "assistant")
  const said = (answer?.content ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")
  return said.trimEnd().endsWith("?")
}

/** Whether Loginom refused this step or it ended without success, in its own reply or in the one that waited for it. */
const stepRefused = (calls: readonly Call[], operationID: unknown) =>
  typeof operationID === "string" &&
  calls.some(
    (call) =>
      blocked(call) &&
      call.name !== packageFixReportTool &&
      (facts(call)?.operationId === operationID ||
        (call.state.status !== "streaming" && call.state.input.operation_id === operationID)),
  )

/** Whether Loginom still holds an operation nobody could close: until it is released, no change and no save goes through. */
function held(calls: readonly Call[]) {
  const outcomes = new Map<unknown, unknown>()
  for (const call of calls) {
    const loginom = call.state.status === "streaming" ? undefined : call.state.metadata?.loginom
    if (isRecord(loginom) && isRecord(loginom.step)) outcomes.set(loginom.operationId, loginom.step.outcome)
  }
  return [...outcomes.values()].includes("check_required")
}

const filled = (value: unknown): boolean =>
  Array.isArray(value) ? value.some(filled)
  : isRecord(value) ? Object.values(value).some(filled)
  : value !== undefined && value !== null && value !== ""

/** A node GUID as the steps, the review and the comparison all write it; a repeated one carries its holder there. */
const plainGuid = (value: unknown) => String(value).split("@")[0].toLowerCase()

/** What the comparison of a saved copy with the package shows, and the nodes in it; undefined when this call has none. */
function comparison({ state }: Call) {
  if (state.status !== "completed") return
  const changes = state.metadata?.loginomPackageChanges
  if (!isRecord(changes) && state.metadata?.loginomPackageUnchanged !== true) return
  // A new name or place is no change of what the node does.
  const edits = (isRecord(changes) && Array.isArray(changes.edits) ? changes.edits.filter(isRecord) : []).filter(
    ({ kind }) => kind !== "node_renamed" && kind !== "node_moved",
  )
  const nodes = edits.flatMap(({ guid, node, link }) => [
    guid,
    ...(isRecord(node) ? [node.guid] : []),
    ...(isRecord(link) ? [link.source, link.target] : []),
  ])
  return { edits: edits.map((edit) => JSON.stringify(edit)).toSorted().join("\n"), nodes: new Set(nodes.map(plainGuid)) }
}

/** Whether these settings go into a connection of the package, which the comparison does not read. */
const intoConnection = (parameters: unknown) =>
  isRecord(parameters) && (filled(parameters.connection) || (isRecord(parameters.soap) && filled(parameters.soap.connection)))

/**
 * The existing nodes that got settings in this turn and still are what they were in the package, with the steps that
 * wrote them. The saved copy is compared with the package anyway; a turn without such a comparison tells nothing, and
 * neither does the comparison of a node whose connection was set.
 */
function untouchedNodes(calls: readonly Call[]) {
  const at = calls.findLastIndex(comparison)
  const changed = at < 0 ? undefined : comparison(calls[at])?.nodes
  const steps = calls.flatMap(({ name, state }, index) => {
    if (name !== "loginom_dock_node_apply" || state.status === "streaming") return []
    const { operation_id: step, target, parameters, inputs, mappings } = state.input
    const ref = isRecord(target) && target.kind === "existing" && isRecord(target.ref) ? target.ref : undefined
    const told = index < at && state.status === "completed" && [parameters, inputs, mappings].some(filled)

    return ref ? [{ node: plainGuid(ref.node_id), step, told, unread: intoConnection(parameters) }] : []
  })
  const unread = new Set(steps.flatMap((step) => (step.unread ? [step.node] : [])))
  return steps.filter(({ node, told }) => told && !changed?.has(node) && !unread.has(node))
}

/**
 * The findings a report leaves open: called failed although no step was refused, changed without a look at the result, or
 * called fixed although the node still is what it was. An unchecked offer is not one of them. Loginom's answer to a rename
 * or a collapse is its proof, and nothing is run for the look of the diagram.
 */
function openFindings(calls: readonly Call[], items: readonly unknown[], nodesOf: (findingId: string) => readonly string[]) {
  const untouched = untouchedNodes(calls)
  const open = items.flatMap((item) => {
    if (!isRecord(item)) return []
    const id = String(item.findingId)
    const nodes = nodesOf(id).map(plainGuid)
    const left =
      item.status === "fixed"
        ? !isOffer(id) && untouched.some(({ node, step }) => step === item.checkedBy || nodes.includes(node))
        : (item.status === "failed" || !isOffer(id)) && !stepRefused(calls, item.checkedBy)

    return left ? [{ id, status: item.status }] : []
  })
  const ids = (status: string) => open.filter((item) => item.status === status).map((item) => item.id)
  return { all: open.map((item) => item.id), untried: ids("failed"), unchecked: ids("unchecked"), same: ids("fixed") }
}

/**
 * Why a report is not taken yet. The person chose these edits on the card. A model, above all at a low effort, does the
 * first of them and calls the rest failed, or leaves an edit unchecked because the data has no such case, and the person
 * reads «Исправил 0 из 3» over edits that are in the copy. So the report comes back with everything that is open, all of
 * it at once: a refusal that names one finding makes the model drop the others. It comes back again after each finding
 * settled meanwhile. A finding sent back becomes `fixed` only by a step begun after that, not by a new name for the same
 * knowledge.
 */
export function openReport(
  messages: Messages,
  report: PackageFixReport,
  nodesOf: (findingId: string) => readonly string[] = () => [],
) {
  const calls = callsOf(messages)
  const sent = calls.flatMap((call, index) =>
    refusedOpen(call) && call.state.status !== "streaming" && Array.isArray(call.state.input.items)
      ? [{ index, open: openFindings(calls.slice(0, index), call.state.input.items, nodesOf).all }]
      : [],
  )
  const last = sent.at(-1)
  const renamed = report.items.find((item) => {
    const back = item.status === "fixed" && sent.findLast(({ open }) => open.includes(item.findingId))
    return back && !stepShown(messagesAfter(messages, calls[back.index]), item.checkedBy ?? "")
  })

  if (renamed)
    return `Finding ${renamed.findingId} was open in the report before: "fixed" now needs checkedBy of a step you began after it and that showed the result.`
  const open = openFindings(calls, report.items, nodesOf)
  const work = calls.findLast((call) => call.name.startsWith("loginom_") && call.name !== packageFixReportTool)

  if (!open.all.length || (work && awaitsConnection(work)) || sent.length >= mostRounds) return
  const settled = (before: readonly string[], after: readonly string[]) => before.some((id) => !after.includes(id))
  const moved = sent.findLastIndex(({ open: before }, index) => settled(before, sent[index + 1]?.open ?? open.all))

  if (last && sent.length - 1 - moved >= idleRefusals) return
  const guide = [
    open.untried.length &&
      `${open.untried.join(", ")}: the copy has no such edit, and no step tried it. What counts is the result the person chose, not the tool the approach names. If you lack that node or function, reach the same result with what you have: a Calculator formula with RegExMatch or RegExMatchedSubExp reads XML or JSON kept in a string, a JavaScript node does what formulas cannot.`,
    open.unchecked.length &&
      `${open.unchecked.join(", ")}: the edit is in the copy, but no step showed its result. A row count proves nothing: read the rows of the very case the finding names, a small result whole (sample_rows), a large one through a helper node «Проверка: …» that filters the case. If the data has no such case, show the rule on example values: a helper Calculator «Проверка: …» after the edited node repeats the new formula with the values of the case in place of the fields, one column for each branch. When it gives what was wanted, the finding is fixed: checkedBy is that step, and text says that the data has no such case and the rule was checked on example values. Delete the helper after reading.`,
    open.same.length &&
      `${open.same.join(", ")}: called fixed, but the copy still has the settings of the package in the node you edited: what you wrote there was there before. Change it so that the result the person chose comes out, check the very case the finding names, save the copy.`,
  ].filter(Boolean)

  return `${openRefusal}${open.all.join(", ")}. The person chose each of them on the card, so do them now, one after another, save the copy, read the numbers of totals again after the last edit, then report every finding again.
${guide.join("\n")}
A finding stays failed or unchecked only with checkedBy: the operation_id of a step in which Loginom refused it.`
}

/** The part of a turn after this call: what the model did once the call was answered. */
function messagesAfter(messages: Messages, call: Call): Messages {
  const at = messages.findIndex((message) => message.type === "assistant" && message.content.includes(call))
  return messages.slice(at + 1)
}

/**
 * The steps still to do when a turn ends by the model's own choice, or nothing when the turn may end: it changed
 * nothing, as an answer to a question; its last call says why it stops; it asks the person something; it has reported
 * its fix; or it was sent back already and has done nothing since.
 */
export const unfinishedSteps = (messages: Messages) => ending(messages)?.open

/**
 * The steps the model called off in a turn that otherwise may end. Calling a step off is also the easy way out of one
 * whose check is missing, so the model is asked about it once.
 */
export function calledOffSteps(messages: Messages) {
  if (messages.some((message) => message.type === "synthetic" && message.metadata?.source === calledOffSource)) return
  return ending(messages)?.calledOff
}

function ending(messages: Messages): { open?: string[]; calledOff?: string[] } | undefined {
  let agent: string | undefined
  let last: Call | undefined
  let text = ""
  let changed = false
  let moved = true
  let rounds = 0
  for (const message of messages) {
    if (message.type === "synthetic" && message.metadata?.source === unfinishedSource) {
      rounds++
      moved = false
    }
    if (message.type !== "assistant") continue
    agent = message.agent
    text = message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")
    for (const part of message.content) {
      if (part.type !== "tool") continue
      const input = part.state.status === "streaming" || !isRecord(part.state.input) ? {} : part.state.input
      if (part.name === "todowrite") continue
      // The report of a fix ends the work. No report changes anything itself, and its refusal is no reason to stop.
      if (acceptedReport(part)) return
      if (part.name === packageFixReportTool || part.name === decisionsReportTool) continue
      last = part
      if (part.state.status === "completed" && !planningCall(part.name, input)) changed = moved = true
    }
  }
  if (!changed || agent === planner || !last || (blocked(last) && !correctable(last)) || text.trimEnd().endsWith("?")) return
  const steps = listed(callsOf(messages), "pending", "in_progress")
  const calledOff = listed(callsOf(messages), "cancelled")
  if (steps.length) return moved && rounds < mostRounds ? { open: steps } : undefined
  return calledOff.length ? { calledOff } : {}
}

/**
 * The linked steps of a scenario that a turn is about to leave one by one on the diagram. The skill asks for the blocks after
 * the last calculation, by when a long build has been compacted and the model no longer has it; and a model that begins
 * stops after the first few. So the turn comes back once for the blocks and once more for a real part left outside.
 */
export function blocksOwed(messages: Messages) {
  const asked = (source: string) =>
    messages.some((message) => message.type === "synthetic" && message.metadata?.source === source)
  if (asked(blocksLeftSource)) return
  const end = ending(messages)
  const calls = callsOf(messages)
  const loose = end && !end.open && !held(calls) ? looseSteps(calls) : undefined
  return loose && (loose.gathered || !asked(blocksSource)) ? { ...loose, answer: lostAnswer(messages) } : undefined
}

/** The answer the person got before the first reminder of blocks, when a compaction has taken it from the model since. */
function lostAnswer(messages: Messages) {
  const at = messages.findIndex((message) => message.type === "synthetic" && message.metadata?.source === blocksSource)
  if (at < 0 || !messages.slice(at).some((message) => message.type === "compaction")) return
  return messages
    .slice(0, at)
    .flatMap((message) => (message.type === "assistant" ? message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])) : []))
    .at(-1)
}

/**
 * The steps that changed what is calculated, by their own reply or the one that waited for them, stopped or released them:
 * where each stands among the calls and which node it changed. The settings stay in the node when the run after them did
 * not end, and settings of which Loginom does not tell may be there. A new name, a run, blocks and a file to write leave
 * the calculation as it was.
 */
function changes(calls: readonly Call[]) {
  const receipts = calls.flatMap((call) => (succeeded(call) ? [facts(call)] : []))
  const left = calls.flatMap(settingsLeft)
  return calls.flatMap(({ name, state }, at) => {
    if (state.status === "streaming") return []
    const { operation_id, node, target, parameters, inputs, variable_inputs, remove_inputs, mappings, bindings } = state.input
    const own = receipts.filter((receipt) => receipt?.operationId === operation_id)
    const deleted = name === "loginom_dock_node_delete" && isRecord(node) ? node : undefined
    const applied =
      name === "loginom_dock_node_apply" &&
      isRecord(target) &&
      !String(target.type).startsWith("exports.") &&
      (target.kind === "new" || [parameters, inputs, variable_inputs, remove_inputs, mappings, bindings].some(filled))
        ? target
        : undefined
    // Links are made before the window of the node opens, so they stay when its settings are dropped.
    const links = [inputs, variable_inputs, remove_inputs].some(filled)
    const kept = left.some(({ step, status, linked }) => step === operation_id && (status !== "discarded" || (links && linked)))
    if (!(deleted || applied) || !(own.length || kept)) return []
    const ref = deleted ?? (isRecord(applied?.ref) ? applied.ref : undefined)
    const stepNode = own.find((receipt) => receipt?.stepNode)?.stepNode
    return [{ at, step: operation_id, node: plainGuid(ref?.node_id ?? stepNode?.node_id ?? operation_id), made: applied?.kind === "new", gone: !!deleted, unread: intoConnection(parameters) }]
  })
}

/**
 * The files of the package that stood open at each call: Loginom keeps one open at a time, so it is the last one prepared.
 * None for a new draft, undefined when the steps do not say.
 */
function openPackages(calls: readonly Call[]) {
  // A conversation that goes on from another one opens the copy it finds as a package of its own.
  const originals = new Map(
    calls.flatMap((call) => {
      const copy = call.name === "loginom_dock_prepare" ? facts(call)?.agentCopy : undefined
      return copy ? [[copy.path, copy.originalPath] as const] : []
    }),
  )
  let open: readonly string[] | undefined
  return calls.map((call) => {
    const input = call.state.status === "streaming" ? {} : call.state.input
    const saved = String(input.action_key).startsWith("package.save") && isRecord(input.parameters) ? input.parameters.path : undefined
    if (call.name === "loginom_dock_prepare") open = openedPackage(call)?.flatMap((path) => [path, originals.get(path) ?? path])
    // Taken without its outcome: the draft may be that file now.
    if (open && typeof saved === "string") open = [...open, saved]
    // The application saves a draft by itself, and the review may be of that very file.
    if (call.name === packageReviewReportTool && !open?.length) open = undefined
    return open
  })
}

/**
 * The steps of a fix, over all its rounds, and those that changed what the package under review calculates. A fix begins
 * after the review of its package. Work on another package is no part of it, and where nobody can say which one was open,
 * the change counts.
 */
function fixSteps(messages: readonly SessionMessage.MediaInfo[], packagePath: string) {
  const review = messages.findLastIndex((message) =>
    callsOf([message]).some(
      ({ name, state }) => name === packageReviewReportTool && state.status === "completed" && state.input.packagePath === packagePath,
    ),
  )
  const rounds = messages.slice(review + 1)
  const calls = callsOf(rounds)
  const packages = openPackages(callsOf(messages)).slice(-calls.length)
  const foreign = (at: number) => packages[at] !== undefined && !packages[at].some((path) => samePackage(packagePath, path))
  const edits = changes(calls).filter(({ at }) => !foreign(at))
  // A node made for a check and deleted after it leaves the calculation as it was.
  const passing = new Set(edits.filter(({ gone, node }) => gone && edits.some((edit) => edit.made && edit.node === node)).map(({ node }) => node))
  return { rounds, calls, foreign, edits: edits.filter(({ node }) => !passing.has(node)) }
}

/**
 * What the person changed on the diagram before a round of the fix: the first step after their message tells of it, or the
 * call that waited for that step. Nothing tells whether such a change was set back. What was seen before the fix opened its
 * copy was changed elsewhere.
 */
const byPerson = (calls: readonly Call[]) => {
  const opened = calls.findIndex(({ name }) => name === "loginom_dock_prepare")
  return calls.flatMap((call, at) => {
    const receipt = facts(call)
    const begun = isPoll(call.name) ? placeOf(calls, receipt?.operationId) : at
    return opened >= 0 && at > opened && receipt?.manualEdits?.edits.some(({ kind }) => kind !== "node_renamed" && kind !== "node_moved")
      ? [{ at: begun < 0 ? at : begun, step: undefined, node: "", made: false, gone: false, unread: true }]
      : []
  })
}

/** Where a step stands. The first call: Loginom answers a repeated operation_id with the result it already had. */
const placeOf = (calls: readonly Call[], operationId?: unknown) =>
  calls.findIndex(({ name, state }) => !isPoll(name) && state.status !== "streaming" && state.input.operation_id === operationId)

const isSave = ({ state }: Call) => state.status !== "streaming" && String(state.input.action_key).startsWith("package.save")
/** Whether the file of the package may hold the draft as this call left it: after a save that Loginom did not refuse, or one by the application itself. */
const mayHaveSaved = (call: Call) =>
  isSave(call)
    ? facts(call)?.step?.outcome !== "not_applied"
    : replyTexts(call).some(savedItself)

/**
 * Where the steps of a fix read the numbers of the result: before its first change of the calculation, also in an earlier
 * round, or in the state of the saved copy. A change that never reached the file does not make its numbers old, and neither
 * do settings that a node had already. Where the report calls a finding done by such a change, no numbers from before it
 * count: the next save puts it into the file. The review itself reads no numbers, and what was read before it may have
 * changed since: the person works in Loginom between the turns.
 */
export function numbersRead(
  stored: readonly SessionMessage.MediaInfo[],
  turn: Messages,
  packagePath: string,
  items: PackageFixReport["items"],
): NumbersRead {
  const own = new Set(turn.map(({ id }) => id))
  const { rounds, calls, foreign, edits } = fixSteps([...stored.filter(({ id }) => !own.has(id)), ...turn], packagePath)
  const begun = calls.length - callsOf(turn).length
  const same = untouchedNodes(calls.filter((_, at) => !foreign(at)))
  // Set twice, the node may have been changed and set back. An earlier round may have had another original to compare with.
  const changed = [
    ...edits.filter(
      ({ at, node, step }) => at < begun || !same.some((edit) => edit.step === step) || same.filter((edit) => edit.node === node).length > 1,
    ),
    ...byPerson(calls).filter(({ at }) => !foreign(at)),
  ].toSorted((one, other) => one.at - other.at)
  const file = calls.findLastIndex((call, at) => !foreign(at) && mayHaveSaved(call))
  // Until the first try the file will get what is in the window. After a refused one nobody can say that.
  const untried = file < 0 && !calls.some((call, at) => !foreign(at) && isSave(call))
  const saved = changed.filter(({ at }) => untried || at <= file)
  const ahead = changed.find((edit) => !saved.includes(edit))?.at ?? Infinity
  const done = changedFindings(items).some(({ checkedBy }) => checkedBy && placeOf(calls, checkedBy) >= ahead)
  const compared = calls.flatMap((call, at) => {
    const found = at >= begun && !foreign(at) ? comparison(call) : undefined
    return found ? [{ at, ...found }] : []
  })
  const latest = compared.find(({ at }) => at === file)
  // A save with no change between it and the read shows the copy that the read saw. When the last one shows the same, and
  // each node changed since is in it as the package has it, all of that was set back.
  const setBack = (from: number) => {
    const beside = compared.find(({ at }) => !changed.some((edit) => edit.at > Math.min(from, at) && edit.at <= Math.max(from, at)))
    return beside?.edits === latest?.edits && saved.every(({ at, node, unread }) => at <= from || (!unread && latest?.nodes.has(node) === false))
  }

  return (operationId) => {
    if (!stepShown(rounds, operationId)) return
    const at = placeOf(calls, operationId)
    if (foreign(at)) return
    const current = at >= begun && (at >= (saved.at(-1)?.at ?? 0) || setBack(at))
    // A change that calculates at once shows its own result.
    const unsaved = at >= ahead
    return {
      original: at < (changed[0]?.at ?? Infinity),
      current: current && !unsaved && !done,
      ...(unsaved && at >= Math.max(begun, changed.at(-1)?.at ?? 0) && { unsaved }),
      ...(current && !unsaved && done && { behind: done }),
    }
  }
}

/** The card names so many nodes whose numbers were read. */
const mostNamed = 3
type Shown = { id: string; node: { guid: string; label: string } }

/**
 * The nodes whose rows the steps of this fix showed before the first change, with the latest such step, and those shown once
 * more as the saved copy has them. Where no step changed the calculation, one read is both, and there is nothing to say.
 */
export function resultsRead(messages: readonly SessionMessage.MediaInfo[], read: NumbersRead) {
  const shown = new Map(
    callsOf(messages).flatMap((call) => {
      const receipt = facts(call)
      return succeeded(call) && receipt?.ports?.length && receipt.node ? [[receipt.operationId, receipt.node] as const] : []
    }),
  )
  const steps = [...shown].map(([id, node]) => ({ id, node, at: read(id) }))
  const before = new Map(steps.flatMap((step): [string, Shown][] => (step.at?.original && !step.at.current ? [[step.node.guid, step]] : [])))
  const both = [...before.values()].flatMap((step) => {
    const after = steps.findLast(({ at, node }) => at?.current && node.guid === step.node.guid)
    return after ? [{ ...step, after: after.id }] : []
  })
  return { before: [...before.values()], both }
}

const ofOriginal = /до (?:прав|исправ|измен)|прежн|исходн|before|original/i
const ofCopy = /после|нов(?:ые|ых|ый|ого|ая)|after|new/i
const denies = /не (?:был[аио]? )?(?:прочит|посчит|счита|получ)|недоступ|not (?:been )?(?:read|calculated|available)|unavailable/i

/**
 * Whether the reason says that nobody read the numbers of the original, over a step that the agent itself has named as their
 * read in a report of this turn. Seen twice on a card. Without that name the main number may be in another node.
 */
export function numbersDenied(turn: Messages, phrase: string, { before }: ReturnType<typeof resultsRead>) {
  const named = callsOf(turn).flatMap(({ name, state }) =>
    name === packageFixReportTool && state.status !== "streaming" && Array.isArray(state.input.totals) ? state.input.totals : [],
  )
  // In one part of the phrase: the service may be what is unavailable, and the original only what it is compared with.
  const denied = !ofCopy.test(phrase) && phrase.split(/[.,:;]/).some((part) => ofOriginal.test(part) && denies.test(part))
  return (
    denied &&
    named.some((total) => isRecord(total) && before.some(({ id }) => id === total.beforeBy))
  )
}

/**
 * What the card says beside the reason of a report without numbers: the nodes that its steps have read. The application
 * does not know which of them holds the main numbers.
 */
export function numbersRecord({ before, both }: ReturnType<typeof resultsRead>): PackageFixRecord["totalsRead"] {
  const nodes = [...new Set((both.length ? both : before).map(({ node }) => node.label))].slice(0, mostNamed)
  return nodes.length ? { nodes, after: both.length > 0 } : undefined
}
const askAgain = "send totalsMissing again"
const runs = ({ name, state }: Call) =>
  name === "loginom_dock_node_read" || name === "loginom_dock_node_wait" ||
  (name === "loginom_dock_node_apply" && state.status !== "streaming" && state.input.finish === "execute")

/**
 * What a report without numbers passes over: steps of this fix that did read a result of the original. Said once, and no run
 * is asked for when one has failed since the last change, maybe on a service that takes money or minutes, or when Loginom
 * refused the save: the numbers would be of no file.
 */
export function numbersUntold(turn: Messages, { items, totalsMissing }: PackageFixReport, { before, both }: ReturnType<typeof resultsRead>) {
  const said = (words: string) =>
    callsOf(turn).some(({ name, state }) => name === packageFixReportTool && state.status === "error" && state.error.message.includes(words))
  if (said(askAgain) || !totalsMissing?.trim() || !changedFindings(items).length) return
  const calls = callsOf(turn)
  const lastSave = calls.findLast(isSave)
  if (!both.length && lastSave && !mayHaveSaved(lastSave)) return
  const failed = calls.slice(changes(calls).at(-1)?.at ?? 0).some((call) => blocked(call) && !correctable(call) && runs(call))

  if (both.length)
    return `${detailsRefusal}these steps read the same result before the first change and as the saved copy gives it: ${both.map(({ id, node, after }) => `«${node.label}» (beforeBy ${id}, afterBy ${after})`).join(", ")}. Give totals with them instead of totalsMissing, and run nothing for that. If none of them shows a main number of the result, ${askAgain}.`
  if (before.length && !failed && !said(refusedRead))
    return `${detailsRefusal}read the same numbers of the copy now: run the node that shows them with a new operation_id and no new settings, then send totals with that step as afterBy and the beforeBy given here: ${before.map(({ id, node }) => `«${node.label}» (node_id ${node.guid}, beforeBy ${id})`).join(", ")}. Only if Loginom refuses that run, or none of these shows a main number of the result, ${askAgain} with the true reason: the card shows it beside the nodes that were read.`
}

/** What a fix from the card has to report on, and what to note and read for it while the copy still is the original. */
export function fixNote({ selected, reviewTurnID, packagePath }: PackageReviewPlan, stored: readonly SessionMessage.MediaInfo[]) {
  // What earlier rounds of this fix handed in.
  const earlier = callsOf(stored).flatMap((call): PackageFixRecord[] => {
    const record = call.name === packageFixReportTool && call.state.status === "completed"
      ? readPackageFixRecord(call.state.metadata?.[packageFixMarker])
      : undefined
    return record?.reviewTurnID === reviewTurnID ? [record] : []
  })
  const told = earlier.flatMap((record) => record.items)
  const known = earlier.findLast((record) => record.totals?.length)?.totals
  const findings = selected.map(({ findingId, title }) => {
    const before = told.findLast((item) => item.findingId === findingId && item.before)?.before
    return `${findingId} — ${title}${before ? `; before, as reported earlier: «${before}»` : ""}`
  })
  const numbers = known
    ? `The main numbers of the result in the original are read already, run and read nothing more for them: ${known.map((total) => `«${total.name}» — ${total.before} (beforeBy ${total.beforeBy})`).join("; ")}. Give them in totals with the same name, before and beforeBy, and read the same ones again after the last edit.`
    : changedFindings(told).length || fixSteps(stored, packagePath).edits.length
      ? "The copy already has edits, so it cannot show the main numbers of the result in the original: run nothing for them. If a step of this fix read them before those edits, give totals with it as beforeBy, otherwise totalsMissing."
      : "Also before the first edit, read the main numbers of the result on the copy, up to five: the report needs them in totals, with the same ones read again after the last edit. What a step of this fix has already read needs no other run. If nothing has calculated them yet, run the copy once for them, even when it calls an external service, but wait two minutes at most: a run that is still going then is stopped with loginom_dock_node_stop, totalsMissing says so, and the edits go on. Only if no step read them before the edits, say in totalsMissing that the copy no longer shows the numbers of the original."
  // A name or a block has nothing to compare.
  const compared = [
    "Before the first edit, note in plain words how the original package calculates each of them: the report needs it as before, and the new rule as after.",
    numbers,
  ]
  return [
    `The findings of this fix for ${packageFixReportTool}, as findingId — title:`,
    ...findings,
    ...(selected.every((item) => isOffer(item.findingId)) ? [] : compared),
  ].join("\n")
}

/** Whether the turn changed a calculation and no report of the decisions behind it was taken since. */
function undecided(messages: Messages) {
  const calls = callsOf(messages)
  const last = changes(calls).at(-1)
  return last !== undefined && !calls.slice(last.at).some(acceptedDecisions)
}

/** Whether the turn's report still describes its calculation: nothing in it changed since. */
export function decisionsStand(messages: Messages) {
  const calls = callsOf(messages)
  const at = calls.findLastIndex(acceptedDecisions)
  return at >= 0 && (changes(calls).at(-1)?.at ?? -1) < at
}

/**
 * Whether the reply to a save asks for the report. A long build saves its draft on the way too, hours before the answer:
 * the save that the answer follows is the one with nothing else left in the to-do list.
 */
export const decisionsNoteOwed = (messages: Messages) => undecided(messages) && !stepsBeforeDecisions(messages).length

/** The steps still to do before the report: one open step is the answer itself. The model took the report for a way to stop. */
export function stepsBeforeDecisions(messages: Messages) {
  const open = listed(callsOf(messages), "pending", "in_progress")
  return open.length > 1 ? open : []
}

type Before = { facts: readonly DataFact[]; totals?: DecisionsReport["totals"] }

/**
 * What a report of this turn starts from: the facts that no earlier turn has answered as they read now, and the totals the
 * person was given last. An earlier report of the same turn counts for neither, since the person sees only the last one.
 */
export function decisionsBefore(
  stored: readonly SessionMessage.MediaInfo[],
  turn: Messages,
  found: readonly DataFact[],
): Before {
  const own = new Set(turn.map(({ id }) => id))
  const reports = callsOf(stored.filter(({ id }) => !own.has(id))).flatMap((call) =>
    acceptedDecisions(call) && call.state.status === "completed" ? [call.state.metadata] : [],
  )
  const answered = reports.flatMap((report) => {
    const told = report?.[decisionsFactsMarker]
    return Array.isArray(told) ? told.filter(isRecord) : []
  })
  const last = reports.flatMap((report) => readDecisions(report?.[decisionsMarker]) ?? []).at(-1)
  return {
    facts: found.filter((fact) => !answered.some(({ id, text }) => id === fact.id && text === fact.text)),
    ...(last && { totals: standingTotals(last.totals) }),
  }
}

/** What the model reads after a second failure of a read, until that read succeeds. The next failure ends the turn. */
export function repeatedReadReminder(reads: readonly Attempt[]) {
  const names = reads.map(({ call }) => {
    const source = call.state.status === "streaming" ? undefined : call.state.input.source_operation_id
    return call.name + (typeof source === "string" ? ` (source_operation_id: ${source})` : "")
  })
  return `<system-reminder>
Чтение отказало дважды: ${names.join(", ")}. Не повторяй его: следующий такой отказ остановит работу. Проверь результат иначе, например прочитай соседний узел или другой порт, либо переходи к следующему пункту и скажи в итоге, что осталось непроверенным.
</system-reminder>`
}

export const unfinishedReminder = (steps: readonly string[]) => `<system-reminder>
Работа не закончена. В списке дел остались шаги: ${steps.map((step) => `«${step}»`).join(", ")}. Сохранённый черновик — не итог.

Продолжай с первого из них прямо сейчас и доведи работу до конца. Не удаётся одним способом — попробуй другой. Нужно решение пользователя — задай один вопрос через question.
Шаг уже сделан — отметь его completed. Шаг не нужен, невозможен или правила навыка велят остановиться — отметь его cancelled и объясни в итоге почему. Итог дай, когда открытых шагов не останется.
</system-reminder>`

export const calledOffReminder = (steps: readonly string[]) => `<system-reminder>
Ты отменил шаги: ${steps.map((step) => `«${step}»`).join(", ")}. Отменить можно только то, что невозможно, запрещено правилами навыка или от чего отказался пользователь.

Остальное доделай сейчас: верни шагу in_progress, выполни недостающее, проверь результат на данных и отметь completed. Если все шаги отменены по праву, повтори итог для пользователя без изменений.
</system-reminder>`

// The person reads the last message, so a reminder that comes after the answer asks for it again.
const wholeAnswer =
  "Последним сообщением дай прежний итог целиком, а не пересказ: те же таблицы, файлы, пояснения и оговорки. Пользователь читает последнее сообщение."

export const blocksReminder = ({ chains, gathered, extended, answer }: LooseSteps & { answer?: string }) => `<system-reminder>
${
  gathered
    ? `Схема собрана не до конца: шагов в подмоделях — ${gathered}, связанных шагов снаружи — ${chains.flat().length}.`
    : extended
      ? "В открытый пакет добавлено много шагов, но они не собраны в логические блоки."
      : "Сценарий построен, но его шаги не собраны в логические блоки."
}${extended ? " Бери только шаги из списка: остальная схема была в пакете раньше." : ""} Связанные шаги обработки, название и node_id:
${chains.map((chain) => `- ${chain.map(({ guid, label }) => `«${label}» ${guid}`).join("; ")}`).join("\n")}

Блок — два и больше связанных шага с одним результатом, который можно назвать словами дела: «Расчёт задолженности», «Оценка дисциплины платежей». Блоки, которые обещал план, собери под теми же названиями. Источники, итоги и выгрузки остаются снаружи. Длинную схему собирай крупными блоками по смыслу работы, а не парами шагов: тогда ход расчёта читается слева направо в десяти–пятнадцати элементах.

Собери блоки прямо сейчас, ничего не спрашивая, и пройди список до конца: каждый шаг либо в блоке, либо не даёт общего результата с соседними. На каждый блок один вызов loginom_dock_node_group, nodes — все его шаги, label — название. Отказ называет узел: исправь выбор и повтори один раз. После последнего блока посмотри recalculation: allowed:true — один раз выполни узлы из results и сверь строки с прочитанными; allowed:false — не выполняй и скажи об этом в итоге. Если в этом ходе ты уже сохранял пакет, сохрани его снова в тот же файл.
${wholeAnswer} В самом конце ${gathered ? "вместо прежней фразы о блоках скажи обо всех, считая собранные раньше" : "добавь фразу о блоках"}: «Схема собрана в 2 блока: …». Если связанные шаги остались снаружи, там же одним предложением скажи, сколько их и почему.
Общего результата нет ни у каких двух шагов, пользователь ${gathered ? "сам назвал, что собрать, " : ""}собирает сценарий по шагам или просил без подмоделей — ничего не меняй и повтори итог${gathered ? " с этим предложением" : ""}.${answer ? `\n\nПрежний итог, который ты дал до сборки блоков:\n${answer}` : ""}
</system-reminder>`

/**
 * Whether a turn that saved a package or changed several steps ends without the report of its decisions. It is asked for
 * once, however the work went: a condition that was not met is what the person has to see first. A question ends the turn
 * rightly, and the connection card continues this same turn, which a reminder would prevent.
 */
export function decisionsOwed(messages: Messages) {
  const calls = callsOf(messages)
  const last = calls.findLast((call) => call.name !== "todowrite")
  const saved = calls.some(
    ({ name, state }) =>
      name === "loginom_dock_action_run" && state.status === "completed" && String(state.input.action_key).startsWith("package.save"),
  )
  return (
    undecided(messages) &&
    (saved || new Set(changes(calls).map(({ node }) => node)).size >= manyChanged) &&
    !messages.some((message) => message.type === "synthetic" && message.metadata?.source === decisionsSource) &&
    !(last && awaitsConnection(last)) &&
    !endsWithQuestion(messages)
  )
}

/** What the report is about. The facts are the application's own count, so the model answers for each of them. */
const decisionsAsked = ({ facts, totals }: Before) => `Ответь себе на два вопроса.
1. Какие правила ты выбрал сам? Какие строки считать, что делать с пустыми и повторами, какой период, единицы, округление.
2. Что странно в данных?${
  facts.length
    ? ` Вот что нашлось в файлах; на каждый факт — пункт data с его id: как он учтён или что на итог не влияет.\n${facts.map(({ id, text }) => `- \`${id}\` — ${text}`).join("\n")}`
    : ""
}${
  totals?.length
    ? `\nПрежние итоги: ${totals.map(({ name, value }) => `«${name}» — ${value}`).join("; ")}; дай их в totals под теми же именами.`
    : ""
}`

/** The person's request, when a compaction has taken its words from the model since. */
function lostRequest(messages: Messages) {
  const prompt = messages.find((message) => message.type === "user")
  if (!prompt || !messages.some((message) => message.type === "compaction")) return ""
  return `\n\nПросьба пользователя в этом ходе, дословно:\n${prompt.text.slice(0, longestRequest)}`
}

export const decisionsNote = (messages: Messages, before: Before) =>
  `Вызови ${decisionsReportTool} прямо сейчас, до итогового ответа: под ним человек увидит, что ты решил за него. ${decisionsAsked(before)}${lostRequest(messages)}`

export const decisionsReminder = (messages: Messages, before: Before) => `<system-reminder>
Расчёт изменён, а отчёта о решениях нет: человек не видит, что ты решил за него. Вызови ${decisionsReportTool} прямо сейчас, ничего не спрашивая. ${decisionsAsked(before)}

${wholeAnswer} Об отчёте в нём не говори.${lostRequest(messages)}
</system-reminder>`

/**
 * Whether a fix from the review card ends without its report. It is asked for once, however the turn ends: a failure or a
 * question is what the card has to show too, and again when a report was refused since. Work that never began has nothing
 * to report, and the connection card continues this same turn, which a reminder would prevent.
 */
export function fixReportOwed(messages: Messages) {
  const reminded = messages.flatMap((message, index) =>
    message.type === "synthetic" && message.metadata?.source === fixReportSource ? [index] : [],
  )
  if (
    reminded.length >= mostReminders ||
    (reminded.length > 0 &&
      !callsOf(messages.slice(reminded.at(-1))).some((call) => call.name === packageFixReportTool && call.state.status === "error"))
  )
    return false
  const answers = messages.flatMap((message) => (message.type === "assistant" ? [message] : []))
  const calls = answers.flatMap((message) =>
    message.content.flatMap((part) => (part.type === "tool" && part.name !== "todowrite" ? [part] : [])),
  )
  const last = calls.at(-1)
  if ((last && awaitsConnection(last)) || calls.some(acceptedReport) || answers.at(-1)?.agent === planner) return false
  return calls.some(
    (call) =>
      call.name.startsWith("loginom_") &&
      call.name !== packageFixReportTool &&
      call.state.status !== "streaming" &&
      !planningCall(call.name, call.state.input),
  )
}

/**
 * Whether the numbers of the accepted report are no longer those of the saved copy: it was saved with one more change since,
 * and the card would show them all the same. Asked for once.
 */
export function fixNumbersOld(stored: readonly SessionMessage.MediaInfo[], turn: Messages, packagePath: string) {
  const calls = callsOf(turn)
  const last = calls.at(-1)
  const state = calls.findLast(acceptedReport)?.state
  const record = state?.status === "completed" ? readPackageFixRecord(state.metadata?.[packageFixMarker]) : undefined
  if (
    !record?.totals?.length || (last && awaitsConnection(last)) ||
    turn.some((message) => message.type === "synthetic" && message.metadata?.source === fixNumbersSource)
  )
    return false
  const read = numbersRead(stored, turn, packagePath, record.items)
  return record.totals.some(({ afterBy }) => read(afterBy)?.current === false)
}

/**
 * Whether a fix from the review card ends before it began. Its tools come only with the skill, and a model that does not
 * activate it finds none, says «Исправил 0 из 3» and stops. A question, a missing connection and planning end it rightly.
 */
export function fixNotBegun(messages: Messages) {
  const answers = messages.flatMap((message) => (message.type === "assistant" ? [message] : []))
  const calls = callsOf(messages)
  return (
    messages.filter((message) => message.type === "synthetic" && message.metadata?.source === fixStartSource).length < 2 &&
    answers.length > 0 &&
    answers.at(-1)?.agent !== planner &&
    !endsWithQuestion(messages) &&
    !calls.some(awaitsConnection) &&
    !calls.some(
      (call) =>
        call.name.startsWith("loginom_") &&
        call.name !== packageFixReportTool &&
        call.state.status !== "streaming" &&
        !planningCall(call.name, call.state.input),
    )
  )
}

/** Whether a review ends with its report refused and not sent again: the person is left without the card, whatever the text says. */
export function reviewReportOwed(messages: Messages) {
  const report = callsOf(messages).findLast((call) => call.name === packageReviewReportTool)
  return (
    report?.state.status === "error" &&
    messages.filter((message) => message.type === "synthetic" && message.metadata?.source === reviewReportSource).length < 2
  )
}

export const reviewReportReminder = `<system-reminder>
Проверка закончена без карточки: последний отчёт не принят, и человек видит только текст. Исправь то, что назвал ответ ${packageReviewReportTool}, и отправь весь отчёт снова прямо сейчас, ничего не спрашивая. Если ответ просил рассмотреть блоки, а подходящих шагов нет, отправь отчёт прежним: теперь он будет принят.
Последним сообщением повтори итог проверки для человека.
</system-reminder>`

export const fixStartReminder = (titles: readonly string[]) => `<system-reminder>
Исправление не начато: в копии ничего не сделано, а человек выбрал в карточке ${titles.map((title) => `«${title}»`).join(", ")}.

Начни прямо сейчас. Инструменты правки появляются только после навыка: вызови skill с id "workflow-refactor", затем открой рабочую копию через loginom_dock_prepare и сделай каждый пункт по навыку. Начать не даёт сам Loginom — покажи его отказ.
</system-reminder>`

export const fixNumbersReminder = `<system-reminder>
Числа принятого отчёта относятся не к сохранённой копии: после него она изменилась или сохранить её не удалось. Карточка их больше не показывает. Сохрани копию, если в ней есть несохранённое, прочитай те же главные числа после последней правки и отправь ${packageFixReportTool} заново целиком. Числа исходного пакета оставь прежними, с тем же beforeBy. Loginom прочитать не даёт — вместо totals передай totalsMissing: каких чисел нет и почему.
Последним сообщением повтори итог для пользователя, а если ждёшь его ответа — вопрос.
</system-reminder>`

export const fixReportReminder = `<system-reminder>
Исправление закончено без отчёта: на карточке не видно, что вышло с каждым замечанием. Вызови ${packageFixReportTool} прямо сейчас, по одному пункту на каждое. К чему не приступал, сделай сейчас, а сделанное проверь. Не вышло — unchecked или failed с шагом, в котором Loginom отказал.
Последним сообщением повтори итог для пользователя, а если ждёшь его ответа — вопрос.
</system-reminder>`
