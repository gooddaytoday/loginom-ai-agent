import { SessionID } from "@opencode/schema/session-id"
import { Schema } from "effect"
import { PackagePath, PackageViewRequest } from "./package-access"
import { CopyReviewSkip, CopyRevision, PackageReview } from "./package-review"

export { CopyRevision } from "./package-review"
const CopyRecordID = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))
export const CopyUndoTarget = { path: PackagePath, recordID: CopyRecordID }
export const CopyRestoreTarget = { backupPath: PackagePath, recordID: CopyRecordID }
export const ReplacementSelection = {
  sourcePath: PackagePath,
  fingerprint: Schema.optionalKey(CopyRevision),
  recordID: Schema.optionalKey(CopyRecordID),
}
export const ReviewedReplacementSelection = { ...ReplacementSelection, fingerprint: CopyRevision }
export const RestoreSelection = { ...CopyRestoreTarget, recordID: Schema.optionalKey(CopyRecordID) }
export const CopyCard = Schema.Struct({ copyPath: PackagePath, revision: CopyRevision })
export const CopyCardRequest = Schema.Struct({ sessionID: SessionID, ...CopyCard.fields })
export const CopyStatusRequest = Schema.Struct({
  ...CopyCardRequest.fields, generation: Schema.optionalKey(PackageViewRequest.fields.generation),
})
export const CopyCompareRequest = Schema.Struct({ sessionID: SessionID, copyPath: PackagePath })
// Review may need a cold package-reader session for each of the two archives.
export const packageCopyReviewTimeout = 250_000

// Generate one UUID per save request and reuse it for every retry of that request.
export const CopyOperationId = Schema.String.check(Schema.isUUID())
const byOperation = { operationId: CopyOperationId }
export const CopyReviewSelection = { revision: CopyRevision, fingerprint: Schema.optionalKey(CopyRevision) }
export const CopySaveCheckRequest = Schema.Struct({ ...CopyCardRequest.fields, ...CopyReviewSelection })
export const CopySaveRequest = Schema.Union([
  Schema.Struct({ sessionID: SessionID, ...byOperation }),
  Schema.Struct({ sessionID: SessionID, ...CopyReviewSelection }),
])
export const CopyRequest = Schema.Union([
  Schema.Struct({ action: Schema.Literal("save-version"), ...byOperation }),
  Schema.Struct({ action: Schema.Literals(["save-version", "discard"]), ...CopyReviewSelection }),
  Schema.Struct({ action: Schema.Literal("check-save"), ...CopyCard.fields, ...CopyReviewSelection }),
  Schema.Struct({ action: Schema.Literal("open"), path: PackagePath }),
  Schema.Struct({ action: Schema.Literal("undo-save"), ...CopyUndoTarget }),
  Schema.Struct({ action: Schema.Literal("replace-original"), confirmed: Schema.Literal(true), ...ReplacementSelection }),
  Schema.Struct({ action: Schema.Literal("restore-previous"), ...RestoreSelection }),
])
export type CopyRequest = typeof CopyRequest.Type

const CloseOriginal = Schema.optionalKey(Schema.Literal("close_original_and_retry"))
export const CopyBusy = Schema.Union([
  Schema.Struct({ packagePath: PackagePath, kind: Schema.Literal("other_conversation"), sessionID: SessionID }),
  Schema.Struct({ packagePath: PackagePath, kind: Schema.Literal("other_loginom_session"), next_step: CloseOriginal }),
  Schema.Struct({
    packagePath: PackagePath,
    kind: Schema.Literal("read_only"),
    lockMarker: Schema.Literals(["not_observed", "unknown"]),
    next_step: CloseOriginal,
  }),
])

export const CopyExists = Schema.Struct({ path: PackagePath })
export const CopyAccessDenied = Schema.Struct({ path: Schema.optionalKey(PackagePath) })
export const CopyRollbackPath = Schema.Struct({
  path: Schema.String.check(
    Schema.isMaxLength(1100),
    Schema.isPattern(/^\/(?:[^/\\\x00-\x1f]+\/)*\.agent-copy-[a-f0-9-]{36}\.part$/),
    Schema.makeFilter((path: string) => !path.split("/").some((part) => part === "." || part === "..")),
  ),
})
export const CopyRollbackBlocked = Schema.Struct({ code: Schema.Literal("rollback_path_occupied"), data: CopyRollbackPath })
export const CopyEmpty = Schema.Struct({})
const CopyFailures = Schema.Union([
  Schema.Struct({ code: Schema.Literal("package_busy"), data: CopyBusy }),
  Schema.Struct({ code: Schema.Literal("path_exists"), data: CopyExists }),
  Schema.Struct({ code: Schema.Literal("access_denied"), data: CopyAccessDenied }),
  CopyRollbackBlocked,
  Schema.Struct({ code: Schema.Literals(["copy_missing", "copy_changed", "package_identity_mismatch", "original_recovered", "not_applied", "package_too_large", "state_check_required"]), data: CopyEmpty }),
])
export const CopyReply = Schema.Union([
  Schema.Struct({ output: Schema.Unknown, changedPath: Schema.optionalKey(PackagePath) }),
  Schema.Struct({ failure: CopyFailures }),
])

// Producer retries can still replay a receipt written before publication IDs existed.
export const CopyVersion = Schema.Struct({
  ...CopyUndoTarget, recordID: Schema.optionalKey(CopyRecordID),
  name: Schema.NonEmptyString, fingerprint: Schema.optionalKey(CopyRevision),
})
export const ReviewedCopyVersion = Schema.Struct({ ...CopyVersion.fields, ...CopyUndoTarget })
export const CopyReplacement = Schema.Struct({ path: PackagePath, ...CopyRestoreTarget })
export const CopyRestore = Schema.Struct({ path: PackagePath })
const SavedVersion = Schema.Struct({ kind: Schema.Literal("saved"), ...ReviewedCopyVersion.fields })
export const CopySaveCheck = Schema.Union([Schema.Struct({ kind: Schema.Literal("draft") }), SavedVersion])
const SavedCopyReview = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("changed"), value: PackageReview }),
  Schema.Struct({ kind: Schema.Literal("unavailable") }),
])
// `review` names the card in the runtime's record, and `value.revision` binds the files: after one more Save they differ, and
// the actions need both. `viewOnly` stands instead of it when the runtime refuses every action by this revision.
// `unsaved`: whether the conversation's window holds changes that the files do not have; absent when nobody could tell.
export const CopyComparison = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("changed"), value: PackageReview, review: Schema.optionalKey(CopyRevision),
    originalChanged: Schema.optionalKey(Schema.Literal(true)), viewOnly: Schema.optionalKey(Schema.Literal(true)),
    unsaved: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({ kind: Schema.Literal("unchanged"), unsaved: Schema.optionalKey(Schema.Literal(false)) }),
  Schema.Struct({ kind: Schema.Literal("skipped"), reason: CopyReviewSkip }),
])
const recoveryNotice = { recovered: Schema.optionalKey(CopyRestore) }
export const CopyStatus = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("draft"), review: Schema.optionalKey(SavedCopyReview), ...recoveryNotice }),
  Schema.Struct({ kind: Schema.Literals(["discarded", "stale", "unavailable"]) }),
  Schema.Struct({ kind: Schema.Literal("pending"), action: Schema.Literal("discard") }),
  Schema.Struct({ kind: Schema.Literal("pending"), action: Schema.Literal("save-version"), fingerprint: Schema.optionalKey(CopyRevision) }),
  Schema.Struct({ kind: Schema.Literal("pending"), action: Schema.Literal("undo-save"), ...CopyUndoTarget }),
  Schema.Struct({ kind: Schema.Literal("pending"), action: Schema.Literal("replace-original"), ...ReviewedReplacementSelection }),
  Schema.Struct({ kind: Schema.Literal("pending"), action: Schema.Literal("restore-previous"), ...CopyRestoreTarget }),
  Schema.Struct({ ...SavedVersion.fields, ...recoveryNotice }),
  Schema.Struct({ kind: Schema.Literal("replaced"), ...CopyReplacement.fields, ...recoveryNotice }),
  Schema.Struct({ kind: Schema.Literal("restored"), ...CopyRestore.fields }),
  Schema.Struct({ kind: Schema.Literal("recovered"), ...CopyRestore.fields }),
])
