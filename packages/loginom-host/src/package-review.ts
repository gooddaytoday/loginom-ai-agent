import { Schema } from "effect"
import { PackagePath } from "./package-access"
import { CopyRevision } from "./package-copy"

const position = Schema.Struct({ x: Schema.Finite, y: Schema.Finite })
const node = Schema.Struct({ guid: Schema.NonEmptyString, label: Schema.String })
const link = Schema.Struct({
  source: node.fields.guid,
  target: node.fields.guid,
  output: Schema.NonEmptyString,
  input: Schema.NonEmptyString,
})
const edit = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(["node_added", "node_removed"]), node }),
  Schema.Struct({
    kind: Schema.Literal("node_renamed"),
    guid: node.fields.guid,
    from: Schema.String,
    to: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("node_moved"),
    guid: node.fields.guid,
    label: node.fields.label,
    from: position,
    to: position,
  }),
  Schema.Struct({ kind: Schema.Literal("node_configured"), guid: node.fields.guid, label: node.fields.label }),
  Schema.Struct({
    kind: Schema.Literals(["link_added", "link_removed"]),
    link,
    sourceLabel: node.fields.label,
    targetLabel: node.fields.label,
  }),
])

export const PackageRun = Schema.Struct({
  run: Schema.Struct({
    kind: Schema.Literal("executed"),
    executionId: Schema.NonEmptyString,
    scope: Schema.Literal("workspace"),
  }),
  table: Schema.Struct({
    kind: Schema.Literal("tableRead"),
    executionId: Schema.NonEmptyString,
    rowCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
})

export const PackageReview = Schema.Struct({
  packageName: Schema.NonEmptyString,
  copyPath: PackagePath,
  originalPath: PackagePath,
  revision: CopyRevision,
  schemaUrl: Schema.optionalKey(Schema.String),
  edits: Schema.Array(edit).check(Schema.isMaxLength(1600)),
  comparison: Schema.optionalKey(Schema.Struct({ original: PackageRun, copy: PackageRun })),
})
