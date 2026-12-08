import { Schema } from "effect"
import { StoredPackage } from "./package-folder"
import { MAX_PACKAGE_BYTES, UploadInput } from "./package-upload"

export { MAX_PACKAGE_BYTES as maxCheckFileBytes }

export const CheckGoal = Schema.Literals(["structure", "repetition", "names"])
export type CheckGoal = typeof CheckGoal.Type

export const CheckRun = Schema.Struct({
  sessionID: Schema.NonEmptyString,
  goal: CheckGoal,
  trial: Schema.optionalKey(Schema.Literal(true)),
  locale: Schema.Literals(["ru", "en"]),
  source: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("loginom"), ...StoredPackage.fields }),
    Schema.Struct({
      kind: Schema.Literal("file"),
      name: Schema.String.check(Schema.isPattern(/^[^/\\\x00-\x1f]{1,255}\.lgp$(?![\s\S])/iu)),
      content: UploadInput.fields.content,
    }),
  ]),
})
export type CheckRun = typeof CheckRun.Type

const shortText = Schema.NonEmptyString.check(Schema.isMaxLength(400))
const nodeGuid = Schema.String.check(Schema.isPattern(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/))
const caption = Schema.String.check(Schema.isMaxLength(200), Schema.isPattern(/^(?!\s*$)[^;|<>"'\\\x00-\x1f]+$(?![\s\S])/))
const rename = { mode: Schema.Literal("rename_only"), label: caption }
const settings = {
  mode: Schema.Literals(["conditions", "keys"]),
  parameters: Schema.Record(Schema.String, Schema.Json),
}
const ProposedEdit = Schema.Union([Schema.Struct(rename), Schema.Struct(settings)])
const target = { nodeGuid, nodeType: Schema.NonEmptyString, before: Schema.String }
export const CheckedEdit = Schema.Union([
  Schema.Struct({ ...rename, ...target }),
  Schema.Struct({ ...settings, ...target, description: shortText }),
])
export type CheckedEdit = typeof CheckedEdit.Type

export const CheckFindingInput = Schema.Struct({
  observation: shortText,
  suggestion: shortText,
  edit: Schema.optionalKey(ProposedEdit),
  question: Schema.optionalKey(shortText),
  workflow: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(1024))),
  nodeGuids: Schema.Array(nodeGuid).check(
    Schema.isMaxLength(16),
  ),
})
const CheckFinding = Schema.Struct({
  edit: Schema.optionalKey(CheckedEdit),
  question: Schema.optionalKey(shortText),
  observation: shortText,
  suggestion: shortText,
  nodeGuids: CheckFindingInput.fields.nodeGuids,
  where: Schema.NonEmptyString,
})

export const improveCheckMarker = "loginom.improveCheck"

const sha256 = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$(?![\s\S])/))
export const CheckedCopy = Schema.Struct({ path: StoredPackage.fields.path, sha256, trialNode: Schema.optionalKey(nodeGuid) })
export type CheckedCopy = typeof CheckedCopy.Type

export const CheckedSource = Schema.Struct({
  path: StoredPackage.fields.path, sha256,
  generation: StoredPackage.fields.generation,
  connection: sha256,
})

export const CheckedPlan = Schema.Struct({
  ...CheckedSource.fields,
  edits: Schema.Array(CheckedEdit).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
})

export const TrialReceipt = Schema.Union([
  Schema.Struct({ status: Schema.Literal("completed"), nodeGuid, nodeLabel: Schema.optionalKey(Schema.String), copyPath: StoredPackage.fields.path,
    executionID: Schema.NonEmptyString, rowCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    columns: Schema.Array(Schema.Struct({ name: Schema.String, type: Schema.String })) }),
  Schema.Struct({ status: Schema.Literal("unconfirmed"), nodeGuid, nodeLabel: Schema.optionalKey(Schema.String), copyPath: Schema.optionalKey(StoredPackage.fields.path), reason: Schema.String }),
])
export type TrialReceipt = typeof TrialReceipt.Type

export const CheckReport = Schema.Struct({
  name: Schema.String,
  source: Schema.Literals(["file", "loginom"]),
  sourcePath: Schema.optionalKey(StoredPackage.fields.path),
  planID: Schema.optionalKey(sha256),
  sourceVerified: Schema.optionalKey(Schema.Literal(true)),
  nodeCount: Schema.Number,
  packageGuid: Schema.NullOr(Schema.String),
  findings: Schema.Array(CheckFinding),
  trials: Schema.optionalKey(Schema.Array(TrialReceipt)),
})
export type CheckReport = typeof CheckReport.Type

export const checkToolName = "package_check"
