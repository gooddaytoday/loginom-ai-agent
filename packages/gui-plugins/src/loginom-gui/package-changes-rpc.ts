import { Option, Schema } from "effect"

const target = { sessionID: Schema.NonEmptyString }
const revision = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))
const reviewed = { ...target, revision }
const saved = Schema.Struct({
  path: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  fingerprint: Schema.optionalKey(revision),
})
const replaced = Schema.Struct({ path: Schema.NonEmptyString, backupPath: Schema.NonEmptyString })
const restored = Schema.Struct({ path: Schema.NonEmptyString })
const empty = Schema.Struct({})
const json = (schema: Schema.Constraint) =>
  Schema.toJsonSchemaDocument(schema, { referencePolicy: () => undefined }).schema

export const packageCopy = {
  id: "loginom.package-copy",
  methods: {
    "save-version": { input: json(Schema.Struct(reviewed)), output: json(saved) },
    open: { input: json(Schema.Struct({ ...target, path: saved.fields.path })), output: json(restored) },
    "undo-save": { input: json(Schema.Struct({ ...target, path: saved.fields.path })), output: json(empty) },
    "replace-original": {
      input: json(
        Schema.Struct({
          ...target,
          sourcePath: saved.fields.path,
          fingerprint: revision,
          confirmed: Schema.Literal(true),
        }),
      ),
      output: json(replaced),
    },
    "restore-previous": {
      input: json(Schema.Struct({ ...target, backupPath: replaced.fields.backupPath })),
      output: json(restored),
    },
    discard: { input: json(Schema.Struct(reviewed)), output: json(empty) },
  },
  events: {},
}

export const decodeSaved = Schema.decodeUnknownSync(saved)
export const decodeReplaced = Schema.decodeUnknownSync(replaced)
export const decodeRestored = Schema.decodeUnknownSync(restored)
export const decodeEmpty = Schema.decodeUnknownSync(empty, { onExcessProperty: "error" })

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
    case "copy_changed":
      return "stale"
    case "copy_missing":
      return "noCopy"
    default:
      return "unconfirmed"
  }
}
