// What the start screen shows about an attached data file. Every number comes from the file analyser.
import { Rpc } from "@opencode/schema/rpc"
import { Schema } from "effect"

export const FileSummary = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("table"),
    // Absent when the analyser did not read the whole file.
    rows: Schema.optional(Schema.Int),
    columns: Schema.Array(
      Schema.Struct({ name: Schema.String, kind: Schema.Literals(["date", "number", "text"]) }),
    ),
    // Calendar days, `YYYY-MM-DD`, of the first date column of a wholly read file.
    period: Schema.optional(Schema.Struct({ from: Schema.String, to: Schema.String })),
  }),
  Schema.Struct({ status: Schema.Literal("unreadable") }),
])
export type FileSummary = typeof FileSummary.Type

export const fileSummaryRpc = Rpc.define({
  id: "loginom.file-summary",
  methods: {
    read: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ path: Schema.NonEmptyString })),
      output: Schema.toStandardSchemaV1(FileSummary),
    },
  },
  events: {},
})
