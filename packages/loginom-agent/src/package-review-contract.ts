import { Option, Schema } from "effect"
import { sameValue } from "./decisions-contract"

export const packageInspectTool = "loginom_package_inspect"
export const packageFindTool = "loginom_package_find"
export const packageReviewReportTool = "loginom_package_review_report"
export const packageReviewMarker = "loginomPackageReview"
export const packageReviewPlanMarker = "loginomPackageReviewPlan"
export const packageFixReportTool = "loginom_package_fix_report"
export const packageFixMarker = "loginomPackageFix"
/** The reminder after which the numbers of the report before it are not those of the saved copy. The card takes them away. */
export const fixNumbersSource = "loginom.fix-numbers"

// The offer to give nodes clear names. The card shows it apart from the findings. In the report it is an ordinary note: a
// report with a field, kind or category that an earlier version of the application does not know has no card there.
export const tidySchemeFindingId = "tidy-scheme"
// The offer to gather nodes into submodels, a part of the same offer on the card. `nodes` go block after block, and
// `evidence` has one line «block ← caption, caption» for each block in the same order.
export const groupBlocksFindingId = "group-blocks"
/** The parts of «Навести порядок в схеме», in the order of the work: a block hides its nodes, so they get names before. */
export const offerFindingIds = [tidySchemeFindingId, groupBlocksFindingId]
export const isOffer = (findingID: unknown) => offerFindingIds.some((id) => id === findingID)

export const PackageReviewCategory = Schema.Literals(["error", "structure", "readability"])
export const PackageReviewSeverity = Schema.Literals(["high", "medium", "low"])
// Owner decision base-skills-set: a fix the agent makes, a decision the analyst answers, or a note. Without a kind, a fix.
export const PackageReviewKind = Schema.Literals(["fix", "decision", "note"])

// What a finding costs the analyst: the number is wrong now, the package breaks on new data, or it is hard to read.
export const PackageReviewGroup = Schema.Literals(["total", "future", "reading"])

export const PackageReviewNodeRef = Schema.Struct({
  label: Schema.NonEmptyString,
  guid: Schema.optionalKey(Schema.NonEmptyString),
  module: Schema.optionalKey(Schema.NonEmptyString),
})

export const PackageReviewApproach = Schema.Struct({
  id: Schema.NonEmptyString,
  label: Schema.NonEmptyString,
  description: Schema.NonEmptyString,
  recommended: Schema.optionalKey(Schema.Boolean),
  // The answer that changes nothing («Оставить как есть»): the finding then leaves the fix.
  keep: Schema.optionalKey(Schema.Boolean),
})

export const PackageReviewFinding = Schema.Struct({
  id: Schema.NonEmptyString,
  category: PackageReviewCategory,
  kind: Schema.optionalKey(PackageReviewKind),
  severity: PackageReviewSeverity,
  group: Schema.optionalKey(PackageReviewGroup),
  // Only what a calculation on a copy showed; without it a finding is not called an error.
  confirmed: Schema.optionalKey(Schema.Boolean),
  title: Schema.NonEmptyString,
  evidence: Schema.NonEmptyString,
  nodes: Schema.Array(PackageReviewNodeRef),
  approaches: Schema.Array(PackageReviewApproach),
})

export const PackageReviewExportRef = PackageReviewNodeRef

export const PackageReviewReport = Schema.Struct({
  version: Schema.Literal(1),
  packagePath: Schema.NonEmptyString,
  packageName: Schema.NonEmptyString,
  summary: Schema.NonEmptyString,
  inspectedIn: Schema.Literal("headless-browser"),
  // The consequence in numbers, taken from a calculation on a copy.
  impact: Schema.optionalKey(Schema.NonEmptyString),
  exportsPresent: Schema.Array(PackageReviewExportRef),
  findings: Schema.Array(PackageReviewFinding),
})
export type PackageReviewReport = typeof PackageReviewReport.Type

export const PackageReviewExecutionMode = Schema.Literals(["stepwise", "batch"])

export const PackageReviewSelectedItem = Schema.Struct({
  findingId: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  approachId: Schema.optionalKey(Schema.NonEmptyString),
  approachLabel: Schema.optionalKey(Schema.NonEmptyString),
  customMode: Schema.optionalKey(Schema.Boolean),
  note: Schema.optionalKey(Schema.String),
})

export const PackageReviewPlan = Schema.Struct({
  version: Schema.Literal(1),
  reviewTurnID: Schema.NonEmptyString,
  packagePath: Schema.NonEmptyString,
  packageName: Schema.NonEmptyString,
  mode: PackageReviewExecutionMode,
  selected: Schema.Array(PackageReviewSelectedItem),
  customItems: Schema.Array(Schema.NonEmptyString),
})
export type PackageReviewPlan = typeof PackageReviewPlan.Type

// What came of a fix, one item for each finding sent to it. A record of its own: a report or a plan with a field that an
// earlier version of the application does not know has no card there.
// fixed: the change is in the copy and a step showed the result; unchecked: it is there, and nothing showed the result;
// failed: it was tried and the copy has no such change.
export const PackageFixStatus = Schema.Literals(["fixed", "unchecked", "failed"])

export const PackageFixItem = Schema.Struct({
  findingId: Schema.NonEmptyString,
  status: PackageFixStatus,
  // One phrase for a person who did not build the package: what was checked, what was not, or why it failed.
  text: Schema.NonEmptyString,
  // What the package did and what the copy does now, in the same plain words. Records of earlier versions have neither.
  // An empty one passes here, so that validateFixReport names every finding without the words at once.
  before: Schema.optionalKey(Schema.String),
  after: Schema.optionalKey(Schema.String),
  // The operation_id of the step that showed the result, or of the one that Loginom refused.
  checkedBy: Schema.optionalKey(Schema.NonEmptyString),
})

/** The agent writes the account's own folder as `/user`, and the steps in Loginom give the folder's real name. */
export function samePackage(told: string, stored: string) {
  const inFolder = (path: string) => path.replace(/^\/[^/]+/, "")
  return told === stored || ([told, stored].some((path) => path.startsWith("/user/")) && inFolder(told) === inFolder(stored))
}

/** A main number of the result as the answer writes it, with the steps that read it: in the original and in the finished copy. */
export const PackageFixTotal = Schema.Struct({
  name: Schema.String,
  before: Schema.String,
  after: Schema.String,
  beforeBy: Schema.String,
  afterBy: Schema.String,
})
export type PackageFixTotal = typeof PackageFixTotal.Type

/** Whether the number is another one now. The application says so, not the agent. */
export const totalChanged = ({ before, after }: Pick<PackageFixTotal, "before" | "after">) => !sameValue(before, after)

// One of the two for a fix that changed something, none in the records of earlier versions. As with the words, an empty
// value or a sixth number passes here, so that validateFixReport names everything at once.
const numbers = {
  totals: Schema.optionalKey(Schema.Array(PackageFixTotal)),
  // One phrase: why the numbers of the original or of the copy were not calculated.
  totalsMissing: Schema.optionalKey(Schema.String),
}

export const PackageFixReport = Schema.Struct({ version: Schema.Literal(1), items: Schema.Array(PackageFixItem), ...numbers })
export type PackageFixReport = typeof PackageFixReport.Type

/** An accepted report as the conversation keeps it. */
export const PackageFixRecord = Schema.Struct({
  version: Schema.Literal(1),
  reviewTurnID: Schema.NonEmptyString,
  packagePath: Schema.NonEmptyString,
  items: Schema.Array(PackageFixItem),
  ...numbers,
  // The application's own word beside `totalsMissing`: which nodes the steps of the fix read before the first change, and
  // whether they read them in the finished copy too. It does not know which node has the main numbers.
  totalsRead: Schema.optionalKey(Schema.Struct({ nodes: Schema.Array(Schema.String), after: Schema.Boolean })),
})
export type PackageFixRecord = typeof PackageFixRecord.Type

const longestFixText = 240
const longestFixWords = 120
const mostTotals = 5
const decodeFix = Schema.decodeUnknownOption(PackageFixRecord)

export function readPackageFixRecord(input: unknown) {
  return Option.getOrUndefined(decodeFix(input))
}

/** What is wrong with the list of findings itself: until each has its item, nothing else in the report can be judged. */
export function wrongFindings(report: PackageFixReport, plan: PackageReviewPlan) {
  const sent = plan.selected.map((item) => item.findingId)
  const told = report.items.map((item) => item.findingId)
  const missing = sent.filter((id) => !told.includes(id))
  if (missing.length) return `The fix report has no item for: ${missing.join(", ")}. Every finding of the plan needs one, done or not.`
  const unknown = told.filter((id, index) => !sent.includes(id) || told.indexOf(id) !== index)
  if (unknown.length) return `Report each finding of the plan once. Not in the plan or repeated: ${unknown.join(", ")}.`
}

/**
 * Whether what a step of this fix read is still the original's, and whether it is what the saved copy gives. `unsaved`: it
 * would be, once the copy is saved. `behind`: it is, until the copy gets a change that the report calls done.
 */
export type NumbersRead = (operationId: string) =>
  | { original: boolean; current: boolean; unsaved?: boolean; behind?: boolean }
  | undefined

/**
 * Everything wrong with a report at once, so that one repair is enough. `shown` tells whether a step of this turn with that
 * operation_id succeeded, `read` where in the fix a step stands; without it the words and the numbers are not judged.
 */
export function validateFixReport(
  report: PackageFixReport,
  plan: PackageReviewPlan,
  shown: (operationId: string) => boolean,
  read?: NumbersRead,
): string | undefined {
  const astray = wrongFindings(report, plan)
  if (astray) return astray
  const details = read ? wrongDetails(report, read) : []
  const faults = [
    ...report.items.flatMap((item) =>
      item.status === "fixed" && (!item.checkedBy || !shown(item.checkedBy))
        ? [`Finding ${item.findingId}: "fixed" needs checkedBy, the operation_id of a successful step of this turn that showed the result. If no step showed it, the status is "unchecked".`]
        : [],
    ),
    ...(details.length ? [detailsRefusal + details.join(" ")] : []),
  ]
  if (faults.length) return [...faults, "Repair all of this and send the whole report again."].join(" ")
}

/** The words and the numbers begin so in a refusal. The card can do without them, and not without what came of a finding. */
export const detailsRefusal = "The words and the numbers of the card: "

function wrongDetails(report: PackageFixReport, read: NumbersRead) {
  const untold = untoldChanges(report.items)
  const uncounted = wrongTotals(report, read)
  return [
    ...report.items.flatMap((item) =>
      item.text.length > longestFixText ? [`Finding ${item.findingId}: text is one phrase of at most ${longestFixText} characters.`] : [],
    ),
    ...(untold.length
      ? [`before and after tell a person what the original package did and what the copy does now, such as «за прошлый месяц» and «за весь год»: two different phrases of at most ${longestFixWords} characters. ${untold.join("; ")}.`]
      : []),
    ...(uncounted.length ? [`${uncounted.join("; ")}.`] : []),
  ]
}

/** The report without the words and the numbers that are wrong. One wrong number takes all: the rest could say «не изменились» over it. */
export function withoutWrongDetails({ totals, totalsMissing, ...report }: PackageFixReport, read: NumbersRead): PackageFixReport {
  const numbers = [{ ...(totals && { totals }) }, { ...(totalsMissing && { totalsMissing }) }]
  return {
    ...report,
    items: report.items.map((item) => {
      const { before: _before, after: _after, ...bare } = item
      const told = untoldChanges([item]).length ? bare : item
      return told.text.length > longestFixText ? { ...told, text: `${told.text.slice(0, longestFixText - 1)}…` } : told
    }),
    ...numbers.find((one) => !wrongTotals({ ...report, ...one }, read).length),
  }
}

export const refusedRead = "or, when Loginom refuses that, give totalsMissing instead of totals and say in it which of the numbers were not read, before or after"
const plain = (words = "") => words.trim().toLowerCase()
/** The findings that changed what the copy calculates. A name and a block change nothing there. */
export const changedFindings = (items: PackageFixReport["items"]) =>
  items.filter((item) => item.status !== "failed" && !isOffer(item.findingId))

function wrongTotals({ items, totals = [], totalsMissing = "" }: PackageFixReport, read: NumbersRead) {
  const missing = totalsMissing.trim()
  if (totals.length && missing) return ["give totals or totalsMissing, not both"]
  if (missing.length > longestFixText) return [`totalsMissing is one phrase of at most ${longestFixText} characters`]
  if (!totals.length)
    return missing || !changedFindings(items).length
      ? []
      : [`totals is missing: the main numbers of the result, at most ${mostTotals}, as the original and the finished copy give them. If they were not calculated, give totalsMissing instead, one phrase that says why`]
  const names = totals.map((total) => plain(total.name))
  const named = (found: readonly PackageFixTotal[]) => found.map((total) => `«${total.name}»`)
  const places = new Map([...new Set(totals.flatMap((total) => [total.beforeBy, total.afterBy]))].map((id) => [id, read(id)]))
  const by = (step: "beforeBy" | "afterBy", wrong: (at: ReturnType<NumbersRead>) => boolean) =>
    totals.filter((total) => wrong(places.get(total[step]))).map((total) => `«${total.name}» (${total[step]})`)
  return problems([
    [`totals has more than ${mostTotals} numbers, leave out`, named(totals.slice(mostTotals))],
    ["totals has the same name twice", named(totals.filter((_, index) => names.indexOf(names[index]!) !== index))],
    ["totals without name, before or after", named(totals.filter(({ name, before, after }) => ![name, before, after].every((value) => plain(value))))],
    [
      "beforeBy is no successful step of this fix, and one before the review does not count, so if the copy is edited already give totalsMissing instead of totals",
      by("beforeBy", (at) => !at),
    ],
    [
      "beforeBy is not before the first change of the calculation, and the copy no longer has the numbers of the original, so run nothing for them, name the step that read them earlier or give totalsMissing instead of totals",
      by("beforeBy", (at) => at?.original === false),
    ],
    [`afterBy is no successful step of this fix, read these numbers now, ${refusedRead}`, by("afterBy", (at) => !at)],
    [
      "afterBy read a change that is not in the file yet, save the copy, run nothing for the numbers and send the same totals, or, when Loginom refuses the save, give totalsMissing instead of totals",
      by("afterBy", (at) => at?.unsaved === true),
    ],
    [
      `afterBy is not after the last change of the calculation in this turn, read these numbers again now with a new operation_id, ${refusedRead}`,
      by("afterBy", (at) => at?.current === false && !at.unsaved && !at.behind),
    ],
    [
      `afterBy is before a change that a finding calls done and the file does not have yet, save the copy and, if its comparison shows that change, read these numbers again after it with a new operation_id, ${refusedRead}`,
      by("afterBy", (at) => at?.behind === true),
    ],
  ])
}

function untoldChanges(items: PackageFixReport["items"]) {
  const changes = changedFindings(items)
  const told = changes.filter((item) => plain(item.before) && plain(item.after))
  const ids = (found: PackageFixReport["items"]) => found.map((item) => item.findingId)
  return problems([
    ["without before or after", ids(changes.filter((item) => !told.includes(item)))],
    ["before and after say the same", ids(told.filter((item) => plain(item.before) === plain(item.after)))],
    [
      `before or after longer than ${longestFixWords} characters`,
      ids(items.filter((item) => [item.before, item.after].some((words = "") => words.length > longestFixWords))),
    ],
  ])
}

const decodeReport = Schema.decodeUnknownOption(PackageReviewReport, { onExcessProperty: "error" })
const decodePlan = Schema.decodeUnknownOption(PackageReviewPlan, { onExcessProperty: "error" })

export function readPackageReviewReport(input: unknown) {
  return Option.getOrUndefined(decodeReport(input))
}

export function readPackageReviewPlan(input: unknown) {
  return Option.getOrUndefined(decodePlan(input))
}

/** `defaults`: the nodes with captions of Loginom's own, by GUID in lower case, when the inspection is at hand. */
export function validateReviewFindings(report: PackageReviewReport, defaults?: ReadonlySet<string>): string | undefined {
  if (report.findings.length > 40) return "The review report can contain at most 40 findings."

  if (report.impact && !report.findings.some((finding) => finding.confirmed))
    return "impact requires a finding confirmed by a calculation on a copy; omit impact when nothing was calculated."

  const findingIDs = new Set<string>()
  for (const finding of report.findings) {
    const blocks = finding.id === groupBlocksFindingId
    if (/^group.?blocks/i.test(finding.id) && (!blocks || findingIDs.has(finding.id)))
      return `Finding ${finding.id}: the package has one offer to gather nodes into blocks; put all its blocks into the one finding ${groupBlocksFindingId}.`
    const offer = !blocks && (/^tidy/i.test(finding.id) || /^навести порядок в схеме/i.test(finding.title))
    if (offer && (finding.id !== tidySchemeFindingId || findingIDs.has(finding.id)))
      return `Finding ${finding.id}: the package has one offer to tidy the diagram; put all its nodes into the one finding ${tidySchemeFindingId}.`
    if (findingIDs.has(finding.id)) return `Duplicate finding ID: ${finding.id}.`
    findingIDs.add(finding.id)

    if (finding.id === tidySchemeFindingId && !isTidyOffer(finding))
      return `Finding ${finding.id} is the offer to tidy the diagram: kind "note", category "readability", group "reading", at least one node and exactly one approach, without keep.`
    const wrong = offer ? wrongNames(finding, defaults) : []
    if (wrong.length)
      return `Finding ${finding.id}: evidence has one line «caption → new name» for each node, and nodes hold only default captions. ${wrong.join("; ")}. Repair all of this and send the whole report again.`
    const astray = blocks ? wrongBlocks(finding) : []
    if (astray.length)
      return `Finding ${finding.id}: nodes go block after block, and evidence has one line «block name ← caption 1, caption 2» for each block, in the same order. ${astray.join("; ")}. Repair all of this and send the whole report again.`

    if (finding.confirmed && finding.category !== "error")
      return `Finding ${finding.id}: only category error can be confirmed.`

    if (finding.kind === "decision" && finding.approaches.length < 2)
      return `Decision ${finding.id} requires at least two answers.`
    if (!finding.approaches.length)
      return `Finding ${finding.id} requires at least one approach.`
    if (new Set(finding.approaches.map((approach) => approach.id)).size !== finding.approaches.length)
      return `Finding ${finding.id} requires unique approach IDs.`
  }
}

function isTidyOffer(finding: typeof PackageReviewFinding.Type) {
  return (
    finding.kind === "note" &&
    finding.category === "readability" &&
    finding.group === "reading" &&
    finding.nodes.length > 0 &&
    finding.approaches.length === 1 &&
    !finding.approaches[0]?.keep
  )
}

type NodeRef = typeof PackageReviewNodeRef.Type
const nodeKey = (node: NodeRef) => node.guid?.toLowerCase()
const nodeName = (node: NodeRef) => `«${node.label}»${node.guid ? ` (${node.guid})` : ""}`
const repeated = (nodes: readonly NodeRef[]) =>
  nodes.filter((node, index) => node.guid && nodes.findIndex((other) => nodeKey(other) === nodeKey(node)) !== index)
const linesOf = (evidence: string) => evidence.split("\n").map((line) => line.trim()).filter(Boolean)
const forbiddenSign = /[;|<>"'\\]/
const problems = (all: readonly (readonly [problem: string, found: readonly string[]])[]) =>
  all.flatMap(([problem, found]) => (found.length ? [`${problem}: ${found.join(", ")}`] : []))

/** Everything wrong with the nodes and names of the offer at once, so that one repair is enough. */
function wrongNames({ nodes, evidence }: typeof PackageReviewFinding.Type, defaults?: ReadonlySet<string>) {
  const lines = linesOf(evidence)
  const unnamed = nodes.filter((node) => {
    const at = lines.findIndex((line) => line.startsWith(`${node.label.trim()} → `))
    if (at < 0) return true
    lines.splice(at, 1)
    return false
  })
  const forbidden = evidence.split("\n").flatMap((line) => {
    const name = line.split(" → ").slice(1).join(" → ").trim()
    return forbiddenSign.test(name) ? [`«${name}»`] : []
  })
  return problems([
    ["without guid", nodes.filter((node) => !node.guid).map(nodeName)],
    ["twice", repeated(nodes).map(nodeName)],
    [
      "not in stats.genericNamedNodeGuids of the inspection, take them out",
      nodes.filter((node) => defaults && node.guid && !defaults.has(nodeKey(node)!)).map(nodeName),
    ],
    ["no line in evidence", unnamed.map(nodeName)],
    ["line of no node", lines.map((line) => `«${line}»`)],
    [`forbidden sign ; | < > " ' \\ in the new name, write comparisons in words`, forbidden],
  ])
}

/** The blocks of the offer with their nodes. A line that matches no nodes does not hide what is wrong with the lines after it. */
export function offeredBlocks({ nodes, evidence }: typeof PackageReviewFinding.Type) {
  let next = 0
  return linesOf(evidence).map((line) => {
    // The spaces keep the arrow whole in a line without a name or without captions.
    const [name, ...rest] = ` ${line} `.split(" ← ")
    const captions = rest.join(" ← ").trim()
    const start = nodes.findIndex((_, index) => index >= next && leading(nodes.slice(index), captions) > 0)
    const own = start < 0 ? [] : nodes.slice(start, start + leading(nodes.slice(start), captions))
    if (own.length) next = start + own.length
    return { line: `«${line}»`, parted: rest.length > 0, name: name.trim(), own, modules: [...new Set(own.flatMap((node) => node.module ?? []))] }
  })
}

/** The same for the blocks. */
function wrongBlocks(finding: typeof PackageReviewFinding.Type) {
  const { nodes, approaches } = finding
  const blocks = offeredBlocks(finding)
  const parted = blocks.filter((block) => block.parted)
  const named = parted.filter((block) => block.name)
  const inLine = new Set(blocks.flatMap((block) => block.own))
  // A name is unique in its scenario, so two modules may have the same one.
  const names = named.map((block) => JSON.stringify([block.name.toLowerCase(), block.modules]))
  const fits =
    finding.kind === "note" &&
    finding.category === "structure" &&
    finding.group === "reading" &&
    nodes.length > 0 &&
    approaches.length === 1 &&
    !approaches[0]?.keep
  return [
    ...(fits ? [] : ['it needs kind "note", category "structure", group "reading", at least one block and exactly one approach, without keep']),
    ...problems([
      ["node without guid", nodes.filter((node) => !node.guid).map(nodeName)],
      ["node twice, it belongs to one block only", repeated(nodes).map(nodeName)],
      ["line without « ← » between the block name and the captions", blocks.filter((block) => !block.parted).map((block) => block.line)],
      [
        "line that does not match nodes, it needs their present captions in the order of nodes, parted by «, »",
        parted.filter((block) => !block.own.length).map((block) => block.line),
      ],
      ["node in no line, name it in the line of its block or take it out of nodes", nodes.filter((node) => !inLine.has(node)).map(nodeName)],
      ["block of one node, take it out", parted.filter((block) => block.own.length === 1).map((block) => block.line)],
      [
        "block with nodes of different modules, a block stays inside one",
        parted.filter((block) => block.modules.length > 1).map((block) => `«${block.name}» (${block.modules.join(", ")})`),
      ],
      ["no block name before « ← »", parted.filter((block) => !block.name).map((block) => block.line)],
      [
        `forbidden sign ; | < > " ' \\ in the block name, write comparisons in words`,
        named.filter((block) => forbiddenSign.test(block.name)).map((block) => `«${block.name}»`),
      ],
      [
        "list mark, number or quotes around the block name, the submodel gets this name as it is",
        named.filter((block) => /^([-–—•*]|\d+[.)])\s|^«[^»]*»$/.test(block.name)).map((block) => block.line),
      ],
      ["block name longer than 200 characters", named.filter((block) => block.name.length > 200).map((block) => `«${block.name.slice(0, 60)}…»`)],
      ["block of more than 50 nodes, divide it", named.filter((block) => block.own.length > 50).map((block) => `«${block.name}»`)],
      ["the same name for two blocks", named.filter((_, index) => names.indexOf(names[index]!) !== index).map((block) => `«${block.name}»`)],
    ]),
  ]
}

/** How many nodes from the first on the captions name to their end, or 0. A caption can hold the comma that parts them. */
function leading(nodes: readonly NodeRef[], captions: string): number {
  const label = nodes[0]?.label.trim()
  if (!label) return 0
  if (captions === label) return 1
  const rest = captions.startsWith(`${label}, `) ? leading(nodes.slice(1), captions.slice(label.length + 2)) : 0
  return rest && rest + 1
}

export type Inspecting = {
  readonly type: string
  readonly content?: readonly {
    readonly type: string
    readonly name?: string
    readonly state?: {
      readonly status: string
      readonly input?: unknown
      readonly error?: { readonly message: string }
      readonly content?: readonly { readonly type: string; readonly text?: string }[]
    }
  }[]
}
const decodeInspection = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ path: Schema.String, stats: Schema.Struct({ genericNamedNodeGuids: Schema.Array(Schema.String) }) })),
)

/** The nodes that the latest review in the conversation names for each finding, by GUID; none when it is no longer there. */
export function reviewedNodes(messages: readonly Inspecting[]): (findingId: string) => readonly string[] {
  const nodes = new Map<string, string[]>()
  for (const { type, content } of messages)
    for (const part of (type === "assistant" && content) || []) {
      if (part.type !== "tool" || part.name !== packageReviewReportTool || part.state?.status !== "completed") continue
      const report = readPackageReviewReport(part.state.input)
      for (const finding of report?.findings ?? [])
        nodes.set(finding.id, finding.nodes.flatMap((node) => node.guid ?? []))
    }
  return (findingId) => nodes.get(findingId) ?? []
}

/** The nodes that the latest inspection of this package in the conversation says to have captions of Loginom's own. */
export function inspectedDefaults(messages: readonly Inspecting[], packagePath: string): ReadonlySet<string> | undefined {
  for (const message of messages.toReversed())
    for (const part of (message.type === "assistant" && message.content ? message.content : []).toReversed()) {
      if (part.type !== "tool" || part.name !== packageInspectTool || part.state?.status !== "completed") continue
      const found = Option.getOrUndefined(decodeInspection(part.state.content?.find((item) => item.type === "text")?.text))
      if (found?.path === packagePath) return new Set(found.stats.genericNamedNodeGuids.map((guid) => guid.toLowerCase()))
    }
}
