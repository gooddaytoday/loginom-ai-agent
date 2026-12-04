import { SessionID } from "@opencode/schema/session-id"
import { Schema } from "effect"
import { PackagePath } from "./package-access"

export const CopyRevision = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))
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
export const CopyStatusRequest = Schema.Struct({ sessionID: SessionID, ...CopyCard.fields })

// Generate one UUID per save request and reuse it for every retry of that request.
export const CopyOperationId = Schema.String.check(Schema.isUUID())
const byOperation = { operationId: CopyOperationId }
const byReview = { revision: CopyRevision }
export const CopySaveRequest = Schema.Union([
  Schema.Struct({ sessionID: SessionID, ...byOperation }),
  Schema.Struct({ sessionID: SessionID, ...byReview }),
])
export const CopyRequest = Schema.Union([
  Schema.Struct({ action: Schema.Literal("save-version"), ...byOperation }),
  Schema.Struct({ action: Schema.Literals(["save-version", "discard"]), ...byReview }),
  Schema.Struct({ action: Schema.Literal("check-save"), ...CopyCard.fields }),
  Schema.Struct({ action: Schema.Literal("open"), path: PackagePath }),
  Schema.Struct({ action: Schema.Literal("undo-save"), ...CopyUndoTarget }),
  Schema.Struct({ action: Schema.Literal("replace-original"), confirmed: Schema.Literal(true), ...ReplacementSelection }),
  Schema.Struct({ action: Schema.Literal("restore-previous"), ...RestoreSelection }),
])
export type CopyRequest = typeof CopyRequest.Type

export const CopyBusy = Schema.Union([
  Schema.Struct({ packagePath: PackagePath, kind: Schema.Literal("other_conversation"), sessionID: SessionID }),
  Schema.Struct({ packagePath: PackagePath, kind: Schema.Literal("other_loginom_session") }),
  Schema.Struct({
    packagePath: PackagePath,
    kind: Schema.Literal("read_only"),
    lockMarker: Schema.Literals(["not_observed", "unknown"]),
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
  Schema.Struct({ code: Schema.Literals(["copy_missing", "copy_changed", "not_applied", "package_too_large", "state_check_required"]), data: CopyEmpty }),
])
export const CopyReply = Schema.Union([
  Schema.Struct({ output: Schema.Unknown }),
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
export const CopyStatus = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(["draft", "discarded", "stale", "unavailable"]) }),
  Schema.Struct({ kind: Schema.Literal("pending"), action: Schema.Literals(["discard", "save-version"]) }),
  Schema.Struct({ kind: Schema.Literal("pending"), action: Schema.Literal("undo-save"), ...CopyUndoTarget }),
  Schema.Struct({ kind: Schema.Literal("pending"), action: Schema.Literal("replace-original"), ...ReviewedReplacementSelection }),
  Schema.Struct({ kind: Schema.Literal("pending"), action: Schema.Literal("restore-previous"), ...CopyRestoreTarget }),
  SavedVersion,
  Schema.Struct({ kind: Schema.Literal("replaced"), ...CopyReplacement.fields }),
  Schema.Struct({ kind: Schema.Literal("restored"), ...CopyRestore.fields }),
])
