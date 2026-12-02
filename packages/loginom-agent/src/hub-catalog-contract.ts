import { Card } from "@loginom-ai-agent/loginom-hub-schema"
import { Rpc } from "@opencode/plugin/rpc"
import { Schema } from "effect"

export type HubCard = typeof Card.Type

const CatalogResult = Schema.Union([
  Schema.Struct({ status: Schema.Literal("ready"), cards: Schema.Array(Card) }),
  Schema.Struct({ status: Schema.Literals(["disabled", "unconfigured", "unavailable", "invalid"]) }),
])
export type CatalogResult = typeof CatalogResult.Type

export const HubCatalogRpc = Rpc.define({
  id: "loginom.hub-catalog",
  methods: {
    list: {
      input: Schema.toStandardSchemaV1(Schema.Struct({})),
      output: Schema.toStandardSchemaV1(CatalogResult),
    },
  },
  events: {},
})
