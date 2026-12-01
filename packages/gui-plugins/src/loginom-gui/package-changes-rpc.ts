import { Option, Schema } from "effect"
import { PackagePath } from "@loginom-ai-agent/loginom-host/package-access"
import {
  CopyEmpty,
  CopyReplacement,
  CopyRestore,
  CopyRevision,
  CopySaveCheck,
  CopyStatus,
  CopyStatusRequest,
  ReplacementSelection,
  CopyVersion,
} from "@loginom-ai-agent/loginom-host/package-copy"

const target = { sessionID: Schema.NonEmptyString }
const reviewed = { ...target, revision: CopyRevision }
const json = (schema: Schema.Constraint) =>
  Schema.toJsonSchemaDocument(schema, { referencePolicy: () => undefined }).schema

export const packageCopy = {
  id: "loginom.package-copy",
  methods: {
    status: { input: json(CopyStatusRequest), output: json(CopyStatus) },
    "check-save": { input: json(CopyStatusRequest), output: json(CopySaveCheck) },
    "save-version": { input: json(Schema.Struct(reviewed)), output: json(CopyVersion) },
    open: { input: json(Schema.Struct({ ...target, path: PackagePath })), output: json(CopyRestore) },
    "undo-save": { input: json(Schema.Struct({ ...target, path: PackagePath })), output: json(CopyEmpty) },
    "replace-original": {
      input: json(Schema.Struct({ ...target, ...ReplacementSelection, confirmed: Schema.Literal(true) })),
      output: json(CopyReplacement),
    },
    "restore-previous": {
      input: json(Schema.Struct({ ...target, backupPath: PackagePath })),
      output: json(CopyRestore),
    },
    discard: { input: json(Schema.Struct(reviewed)), output: json(CopyEmpty) },
  },
  events: {},
}

export const decodeSaved = Schema.decodeUnknownSync(CopyVersion)
export const decodeSaveCheck = Schema.decodeUnknownSync(CopySaveCheck)
export const decodeStatus = Schema.decodeUnknownSync(CopyStatus)
export const decodeReplaced = Schema.decodeUnknownSync(CopyReplacement)
export const decodeRestored = Schema.decodeUnknownSync(CopyRestore)
export const decodeEmpty = Schema.decodeUnknownSync(CopyEmpty, { onExcessProperty: "error" })

const error = Schema.decodeUnknownOption(Schema.Struct({ type: Schema.String }))

export function rpcFailure(value: unknown) {
  const failure = Option.getOrUndefined(error(value))
  switch (failure?.type) {
    case "package_busy":
      return "busy"
    case "path_exists":
      return "exists"
    case "access_denied":
      return "forbidden"
    case "copy_missing":
      return "noCopy"
    case "copy_changed":
      return "stale"
    case "not_applied":
      return "notApplied"
    case "package_too_large":
      return "tooLarge"
    default:
      return "unconfirmed"
  }
}
