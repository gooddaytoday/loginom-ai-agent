import { Effect, Option, Schema } from "effect"
import { PackagePath } from "./package-access"
export const CopyRevision = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))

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
    sourcePortName: Schema.optionalKey(Schema.String),
    targetPortName: Schema.optionalKey(Schema.String),
    soleInputLink: Schema.optionalKey(Schema.Boolean),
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

const reviewPort = Schema.Struct({
  guid: Schema.String,
  name: Schema.String,
  direction: Schema.Literals(["input", "output"]),
})
const reviewNode = Schema.Struct({
  guid: Schema.String,
  label: Schema.String,
  component: Schema.optionalKey(Schema.String),
  ports: Schema.Array(reviewPort),
  hidden_filter_changed: Schema.optionalKey(Schema.Boolean),
  filter_conditions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        field: Schema.String,
        relation: Schema.String,
        join: Schema.NullOr(Schema.String),
        value: Schema.NullOr(Schema.String),
        lower_bound: Schema.optionalKey(Schema.String),
        upper_bound: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
  grouping_fields: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        field: Schema.String,
        role: Schema.Literals(["group", "measure"]),
        functions: Schema.NullOr(Schema.String),
      }),
    ),
  ),
  text_import: Schema.optionalKey(
    Schema.Struct({
      file_or_url: Schema.optionalKey(Schema.String),
      column_separator: Schema.optionalKey(Schema.String),
      hidden_source_changed: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  expressions: Schema.optionalKey(Schema.Array(Schema.Struct({ name: Schema.String, expression: Schema.String }))),
  join_keys: Schema.optionalKey(Schema.Array(Schema.Struct({ left: Schema.String, right: Schema.String }))),
  sort_fields: Schema.optionalKey(Schema.Array(Schema.Struct({ field: Schema.String, descending: Schema.Boolean }))),
  field_labels: Schema.optionalKey(Schema.Array(Schema.Struct({ name: Schema.String, label: Schema.String }))),
})
const endpoint = Schema.Struct({ node_guid: Schema.String, port_guid: Schema.String })
const snapshot = Schema.Struct({
  nodes: Schema.Array(reviewNode),
  links: Schema.Array(Schema.Struct({ source: endpoint, target: endpoint })),
})
const reviewSchemas = Schema.Struct({
  scope: Schema.Literals(["changed_nodes", "changed_settings"]),
  before: snapshot,
  after: snapshot,
})

export type PackageReviewSchemas = typeof reviewSchemas.Type

// Why a confirmed Save of an agent copy shows no comparison. The runtime names all but the last three. `other_connection`:
// the Host has no record of the copy under this account. `unreadable`: the pair could not be read or compared. `failed`
// stands for a reason that this version does not know.
export const CopyReviewSkip = Schema.Literals([
  "original_changed", "original_missing", "copy_missing", "copy_unsaved", "copy_not_open", "too_large", "busy", "closed",
  "other_connection", "unreadable", "failed",
]).pipe(Schema.catchDecoding(() => Effect.succeed(Option.some("failed" as const))))

export const PackageReview = Schema.Struct({
  packageName: Schema.NonEmptyString,
  copyPath: PackagePath,
  originalPath: PackagePath,
  revision: CopyRevision,
  schemaUrl: Schema.optionalKey(Schema.String),
  edits: Schema.Array(edit),
  summary: Schema.optionalKey(Schema.Struct({
    added: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    changed: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    removed: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  })),
  schemas: Schema.optionalKey(
    Schema.UndefinedOr(reviewSchemas).pipe(Schema.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
  ),
  schemaPair: Schema.optionalKey(
    Schema.UndefinedOr(Schema.Struct({ revision: CopyRevision, before: Schema.Json, after: Schema.Json }))
      .pipe(Schema.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
  ),
  comparison: Schema.optionalKey(Schema.Struct({
    original: PackageRun,
    copy: PackageRun,
    outputName: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(160))),
  })),
})

export function nodeCounts(rows: readonly { kind: "added" | "changed" | "removed" }[]) {
  const counts = { added: 0, changed: 0, removed: 0 }
  for (const row of rows) counts[row.kind]++
  return counts
}
