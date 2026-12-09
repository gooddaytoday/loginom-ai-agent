import { Option, Schema } from "effect"

export const packageInspectTool = "loginom_package_inspect"
export const packageReviewReportTool = "loginom_package_review_report"
export const packageReviewMarker = "loginomPackageReview"
export const packageReviewPlanMarker = "loginomPackageReviewPlan"

export const PackageReviewCategory = Schema.Literals(["error", "structure", "readability"])
export const PackageReviewSeverity = Schema.Literals(["high", "medium", "low"])
// Owner decision base-skills-set: a fix the agent makes, a decision the analyst answers, or a note. Without a kind, a fix.
export const PackageReviewKind = Schema.Literals(["fix", "decision", "note"])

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
})

export const PackageReviewFinding = Schema.Struct({
  id: Schema.NonEmptyString,
  category: PackageReviewCategory,
  kind: Schema.optionalKey(PackageReviewKind),
  severity: PackageReviewSeverity,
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

  const findingIDs = new Set<string>()
  for (const finding of report.findings) {
    if (findingIDs.has(finding.id)) return `Duplicate finding ID: ${finding.id}.`
    findingIDs.add(finding.id)

    if (finding.kind === "decision" && finding.approaches.length < 2)
      return `Decision ${finding.id} requires at least two answers.`
    if (finding.kind !== "note" && !finding.approaches.length)
      return `Finding ${finding.id} requires at least one approach.`
    if (new Set(finding.approaches.map((approach) => approach.id)).size !== finding.approaches.length)
      return `Finding ${finding.id} requires unique approach IDs.`
  }
}
