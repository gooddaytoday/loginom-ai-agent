import { Option, Schema } from "effect"

export const packageInspectTool = "loginom_package_inspect"
export const packageReviewReportTool = "loginom_package_review_report"
export const packageReviewMarker = "loginomPackageReview"
export const packageReviewPlanMarker = "loginomPackageReviewPlan"
export const packageFixReportTool = "loginom_package_fix_report"
export const packageFixMarker = "loginomPackageFix"

// The offer to give nodes clear names. The card shows it apart from the findings. In the report it is an ordinary note: a
// report with a field, kind or category that an earlier version of the application does not know has no card there.
export const tidySchemeFindingId = "tidy-scheme"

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
// failed: the copy has no such change.
export const PackageFixStatus = Schema.Literals(["fixed", "unchecked", "failed"])

export const PackageFixItem = Schema.Struct({
  findingId: Schema.NonEmptyString,
  status: PackageFixStatus,
  // One phrase for a person who did not build the package: what was checked, what was not, or why it failed.
  text: Schema.NonEmptyString,
  // The operation_id of the step that showed the result.
  checkedBy: Schema.optionalKey(Schema.NonEmptyString),
})

export const PackageFixReport = Schema.Struct({ version: Schema.Literal(1), items: Schema.Array(PackageFixItem) })
export type PackageFixReport = typeof PackageFixReport.Type

/** An accepted report as the conversation keeps it. */
export const PackageFixRecord = Schema.Struct({
  version: Schema.Literal(1),
  reviewTurnID: Schema.NonEmptyString,
  packagePath: Schema.NonEmptyString,
  items: Schema.Array(PackageFixItem),
})
export type PackageFixRecord = typeof PackageFixRecord.Type

const longestFixText = 240
const decodeFix = Schema.decodeUnknownOption(PackageFixRecord)

export function readPackageFixRecord(input: unknown) {
  return Option.getOrUndefined(decodeFix(input))
}

/** `shown` tells whether a step of this turn with that operation_id succeeded. */
export function validateFixReport(
  report: PackageFixReport,
  plan: PackageReviewPlan,
  shown: (operationId: string) => boolean,
): string | undefined {
  const sent = plan.selected.map((item) => item.findingId)
  const told = report.items.map((item) => item.findingId)
  const missing = sent.filter((id) => !told.includes(id))
  if (missing.length) return `The fix report has no item for: ${missing.join(", ")}.`
  const unknown = told.filter((id, index) => !sent.includes(id) || told.indexOf(id) !== index)
  if (unknown.length) return `Report each finding of the plan once. Not in the plan or repeated: ${unknown.join(", ")}.`
  for (const item of report.items) {
    if (item.text.length > longestFixText)
      return `Finding ${item.findingId}: text is one phrase of at most ${longestFixText} characters.`
    if (item.status === "fixed" && (!item.checkedBy || !shown(item.checkedBy)))
      return `Finding ${item.findingId}: "fixed" needs checkedBy, the operation_id of a successful step of this turn that showed the result. If no step showed it, the status is "unchecked".`
  }
}

const decodeReport = Schema.decodeUnknownOption(PackageReviewReport, { onExcessProperty: "error" })
const decodePlan = Schema.decodeUnknownOption(PackageReviewPlan, { onExcessProperty: "error" })

export function readPackageReviewReport(input: unknown) {
  return Option.getOrUndefined(decodeReport(input))
}

export function readPackageReviewPlan(input: unknown) {
  return Option.getOrUndefined(decodePlan(input))
}

export function validateReviewFindings(report: PackageReviewReport): string | undefined {
  if (report.findings.length > 40) return "The review report can contain at most 40 findings."

  if (report.impact && !report.findings.some((finding) => finding.confirmed))
    return "impact requires a finding confirmed by a calculation on a copy; omit impact when nothing was calculated."

  const findingIDs = new Set<string>()
  for (const finding of report.findings) {
    if (/^tidy/i.test(finding.id) && (finding.id !== tidySchemeFindingId || findingIDs.has(finding.id)))
      return `Finding ${finding.id}: the package has one offer to tidy the diagram; put all its nodes into the one finding ${tidySchemeFindingId}.`
    if (findingIDs.has(finding.id)) return `Duplicate finding ID: ${finding.id}.`
    findingIDs.add(finding.id)

    if (finding.id === tidySchemeFindingId && !isTidyOffer(finding))
      return `Finding ${finding.id} is the offer to tidy the diagram: kind "note", category "readability", group "reading", at least one node and exactly one approach, without keep.`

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
