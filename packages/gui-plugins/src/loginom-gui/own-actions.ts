import { Format } from "@loginom-ai-agent/loginom-host/runner-rpc"
import { Schema } from "effect"

export const nameLimit = 60

export const summaryLimit = 160

export const instructionsLimit = 2_000

export const OwnAction = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString.check(Schema.isMaxLength(nameLimit)),
  summary: Schema.String.check(Schema.isMaxLength(summaryLimit)),
  formats: Schema.Array(Format).check(Schema.isMinLength(1), Schema.isMaxLength(3)),
  instructions: Schema.String.check(Schema.isMaxLength(instructionsLimit)),
})

export type OwnAction = typeof OwnAction.Type
