import { Schema } from "effect"

const port = Schema.Struct({
  guid: Schema.NullOr(Schema.String),
  name: Schema.String,
  direction: Schema.Literals(["input", "output"]),
  index: Schema.Number,
  kind: Schema.String,
})

const node = Schema.Struct({
  guid: Schema.NullOr(Schema.String),
  label: Schema.String,
  type: Schema.String,
  position: Schema.NullOr(Schema.Struct({ x: Schema.Finite, y: Schema.Finite })),
  ports: Schema.Array(port),
  boundary_role: Schema.optionalKey(Schema.Literals(["input", "output"])),
  hidden_filter_changed: Schema.optionalKey(Schema.Boolean),
  filter_conditions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        field: Schema.String,
        field_kind: Schema.optionalKey(Schema.Literals(["input_field", "row_number", "unknown"])),
        relation: Schema.String,
        join: Schema.NullOr(Schema.String),
        value: Schema.NullOr(Schema.String),
        lower_bound: Schema.optionalKey(Schema.NullOr(Schema.String)),
        upper_bound: Schema.optionalKey(Schema.NullOr(Schema.String)),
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
  sorting_keys: Schema.optionalKey(Schema.Array(Schema.Struct({
    field: Schema.String,
    direction: Schema.Literals(["ascending", "descending", "unknown"]),
  }))),
  calculated_fields: Schema.optionalKey(Schema.Array(Schema.Struct({
    field: Schema.String, operation: Schema.Literals(["row_number", "expression"]),
  }))),
  review_expressions: Schema.optionalKey(Schema.Array(Schema.Struct({ field: Schema.String, structure: Schema.String, truncated: Schema.Boolean }))),
  duplicate_columns: Schema.optionalKey(Schema.Array(Schema.Struct({ field: Schema.String, usage: Schema.String }))),
  calculator_null_tests: Schema.optionalKey(Schema.Array(Schema.Struct({
    output: Schema.String,
    fields: Schema.Array(Schema.String),
  }))),
  text_import: Schema.optionalKey(
    Schema.Struct({
      file_or_url: Schema.optionalKey(Schema.String),
      column_separator: Schema.optionalKey(Schema.String),
      hidden_source_changed: Schema.optionalKey(Schema.Boolean),
    }),
  ),
})

const endpoint = Schema.Struct({
  node_guid: Schema.NullOr(Schema.String),
  port_guid: Schema.NullOr(Schema.String),
  kind: Schema.optionalKey(Schema.String),
  index: Schema.optionalKey(Schema.Number),
})

export const graph = Schema.Struct({
  nodes: Schema.Array(node),
  links: Schema.Array(
    Schema.Struct({
      source: endpoint,
      target: endpoint,
      last_execution_row_count: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
      last_execution_started_at: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 8.64e15 }))),
    }),
  ),
})

export type Graph = typeof graph.Type

export type Node = typeof node.Type

export type Port = typeof port.Type

export type Workflow = Graph & {
  readonly key: readonly string[]
  readonly label: string
  readonly variable_source_guid?: string
  readonly has_notes?: boolean
  readonly submodels: readonly Workflow[]
}

const saved: Schema.Codec<Workflow> = Schema.Struct({
  ...graph.fields,
  key: Schema.Array(Schema.String),
  label: Schema.String,
  variable_source_guid: Schema.optionalKey(Schema.String),
  has_notes: Schema.optionalKey(Schema.Boolean),
  submodels: Schema.Array(Schema.suspend((): Schema.Codec<Workflow> => saved)),
})

export const SavedPackageSnapshot = Schema.Struct({
  source: Schema.Literal("saved"),
  scope: Schema.Literal("package"),
  complete: Schema.Literal(true),
  observed_at: Schema.String,
  package: Schema.Struct({ name: Schema.String, guid: Schema.NullOr(Schema.String) }),
  workflows: Schema.Array(saved),
  target: Schema.optionalKey(Schema.Struct({ document_id: Schema.NonEmptyString, workflow_id: Schema.NonEmptyString })),
})

export type SavedPackageSnapshot = typeof SavedPackageSnapshot.Type
