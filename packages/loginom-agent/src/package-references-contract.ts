import { ReferenceRequest, ReferenceResult } from "@loginom-ai-agent/loginom-host/package-references-contract"
import { Rpc } from "@opencode/schema/rpc"
import { Schema } from "effect"

export const Definition = Rpc.define({
  id: "loginom.package-references",
  methods: {
    references: {
      input: Schema.toStandardSchemaV1(ReferenceRequest),
      output: Schema.toStandardSchemaV1(ReferenceResult),
      errors: {},
    },
  },
  events: {},
})
