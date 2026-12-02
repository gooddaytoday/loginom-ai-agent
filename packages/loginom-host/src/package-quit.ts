import { Schema } from "effect"

export const PackageQuitAttempt = Schema.String.check(Schema.isUUID())
export const PreparePackageQuit = Schema.Struct({
  attempt: PackageQuitAttempt,
  uncheckedSessions: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
})
