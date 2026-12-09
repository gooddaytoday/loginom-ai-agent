import { Rpc } from "@opencode/schema/rpc"
import { Schema } from "effect"

const standard = Schema.toStandardSchemaV1

export const Runner = Rpc.define({
  id: "loginom.runner",
  methods: {
    start: {
      input: standard(
        Schema.Struct({
          sessionID: Schema.String,
          profile: Schema.Literal("loginom-automation"),
          text: Schema.String,
        }),
      ),
      output: standard(Schema.Struct({ granted: Schema.Boolean })),
    },
  },
  events: {},
})
