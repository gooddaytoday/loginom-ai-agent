import { LegacyMigrationFailure } from "@opencode/schema/legacy-migration-failure"
import { Option, Schema } from "effect"

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(LegacyMigrationFailure))

export class LegacyMigrationStartupError extends Error {
  constructor(
    readonly failure: typeof LegacyMigrationFailure.Type,
    cause: Error,
  ) {
    super(cause.message, { cause })
  }
}

export function legacyMigrationStartupError(error: Error) {
  const record = Option.getOrUndefined(decode(error.message.trimEnd().split("\n").at(-1)))

  return record ? new LegacyMigrationStartupError(record, error) : error
}
