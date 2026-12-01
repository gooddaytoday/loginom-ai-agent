import { Rpc } from "@opencode/schema/rpc"
import { Schema } from "effect"

export const PackageCopyPath = Schema.Struct({
  document_id: Schema.NonEmptyString,
  workflow_id: Schema.NonEmptyString,
  workflow_ids: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  path: Schema.String.check(Schema.isPattern(/^\/[^\r\n]+\.lgp$/i)),
  lastSave: Schema.Boolean,
})

/**
 * Read-only snapshot for an existing conversation. Null means unavailable
 * for open/modified, and no known path for a draft. Timestamps are Unix
 * milliseconds for detection and confirmation, respectively.
 * A non-null staleForSeconds gives the age of a cached package observation.
 */
export const PackageSnapshot = Schema.Struct({
  open: Schema.NullOr(Schema.Boolean),
  path: Schema.NullOr(Schema.String),
  modified: Schema.NullOr(Schema.Boolean),
  modifiedDetectedAt: Schema.NullOr(Schema.Int),
  lastSave: Schema.NullOr(Schema.Struct({ path: Schema.String, confirmedAt: Schema.Int })),
  copy: Schema.optionalKey(Schema.NullOr(PackageCopyPath)),
  staleForSeconds: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
})

const strict = { parseOptions: { onExcessProperty: "error" } } as const

export const packageStateRpc = Rpc.define({
  id: "loginom.package-state",
  methods: {
    snapshot: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ sessionID: Schema.NonEmptyString }), strict),
      errors: { invalid_session: Schema.toStandardSchemaV1(Schema.Struct({}), strict) },
      output: Schema.toStandardSchemaV1(PackageSnapshot, strict),
    },
  },
  events: {},
})
