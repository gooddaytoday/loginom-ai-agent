import { Schema } from "effect"

export const LegacyMigrationFailureCode = "LEGACY_MIGRATION_FAILED"

// The service writes this as a single JSON line on stderr before exiting.
export const LegacyMigrationFailure = Schema.Struct({
  code: Schema.Literal(LegacyMigrationFailureCode),
  source: Schema.NonEmptyString,
  state: Schema.Literals(["preserved", "uncertain", "unreadable"]),
  files: Schema.Array(Schema.NonEmptyString),
})
