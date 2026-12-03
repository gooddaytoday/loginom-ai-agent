import { Schema } from "effect"

export const ReadExports = Schema.Array(Schema.Struct({
  guid: Schema.NonEmptyString,
  label: Schema.String,
  type: Schema.String.check(Schema.isStartingWith("exports.")),
}))
