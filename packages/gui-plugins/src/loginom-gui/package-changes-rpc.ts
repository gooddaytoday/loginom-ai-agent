import { PackagePath } from "@loginom-ai-agent/loginom-host/package-access"
import { Option, Schema } from "effect"
import {
  CopyAccessDenied,
  CopyBusy,
  CopyCompareRequest,
  CopyComparison,
  CopySaveCheckRequest,
  CopyEmpty,
  CopyReplacement,
  CopyRestore,
  CopyRestoreTarget,
  CopyReviewSelection,
  CopySaveCheck,
  CopyStatus,
  CopyStatusRequest,
  CopyUndoTarget,
  ReviewedReplacementSelection,
  ReviewedCopyVersion,
} from "@loginom-ai-agent/loginom-host/package-copy"
import type { Action } from "./package-changes-machine"

const target = { sessionID: Schema.NonEmptyString }

const reviewed = { ...target, ...CopyReviewSelection }

const json = (schema: Schema.Constraint) =>
  Schema.toJsonSchemaDocument(schema, { referencePolicy: () => undefined }).schema

export const packageCopy = {
  id: "loginom.package-copy",
  methods: {
    status: { input: json(CopyStatusRequest), output: json(CopyStatus) },
    compare: { input: json(CopyCompareRequest), output: json(CopyComparison) },
    "check-save": { input: json(CopySaveCheckRequest), output: json(CopySaveCheck) },
    "save-version": { input: json(Schema.Struct(reviewed)), output: json(ReviewedCopyVersion) },
    open: { input: json(Schema.Struct({ ...target, path: PackagePath })), output: json(CopyRestore) },
    "undo-save": { input: json(Schema.Struct({ ...target, ...CopyUndoTarget })), output: json(CopyEmpty) },
    "replace-original": {
      input: json(Schema.Struct({ ...target, ...ReviewedReplacementSelection, confirmed: Schema.Literal(true) })),
      output: json(CopyReplacement),
    },
    "restore-previous": {
      input: json(Schema.Struct({ ...target, ...CopyRestoreTarget })),
      output: json(CopyRestore),
    },
    discard: { input: json(Schema.Struct(reviewed)), output: json(CopyEmpty) },
  },
  events: {},
}

export const decodeSaved = Schema.decodeUnknownSync(ReviewedCopyVersion)

export const decodeSaveCheck = Schema.decodeUnknownSync(CopySaveCheck)

export const decodeStatus = Schema.decodeUnknownSync(CopyStatus)

export const decodeComparison = Schema.decodeUnknownSync(CopyComparison)

export const decodeReplaced = Schema.decodeUnknownSync(CopyReplacement)

export const decodeRestored = Schema.decodeUnknownSync(CopyRestore)

export const decodeEmpty = Schema.decodeUnknownSync(CopyEmpty, { onExcessProperty: "error" })

const RpcError = Schema.Struct({ type: Schema.String, data: Schema.optionalKey(Schema.Unknown) })

const decodeAccessDenied = Schema.decodeUnknownOption(CopyAccessDenied)

const decodeBusy = Schema.decodeUnknownOption(CopyBusy)

export const decodeRpcError = Schema.decodeUnknownOption(RpcError)

export function rpcFailure(failure: typeof RpcError.Type | undefined, action?: Action) {
  switch (failure?.type) {
    case "package_busy": {
      const busy = Option.getOrUndefined(decodeBusy(failure.data))

      return busy?.kind !== "other_conversation" && busy?.next_step === "close_original_and_retry" ? "originalBusy" : "busy"
    }

    case "path_exists":
      return "exists"
    case "access_denied":
      return action === "save" && Option.getOrUndefined(decodeAccessDenied(failure.data))?.path
        ? "saveForbidden"
        : "forbidden"
    case "copy_missing":
      return "noCopy"
    case "copy_changed":
      return "stale"
    case "package_identity_mismatch":
      return "identityMismatch"
    case "original_recovered":
      return "originalRecovered"
    case "not_applied":
      return "notApplied"
    case "package_too_large":
      return "tooLarge"
    default:
      return "unconfirmed"
  }
}
