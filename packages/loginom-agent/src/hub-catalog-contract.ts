import { Package, ReadFolder } from "@loginom-ai-agent/loginom-host/package-folder"
import { PackageName, UploadRpc } from "@loginom-ai-agent/loginom-host/package-upload"
import { Card, itemID, itemRole, itemVersion } from "@loginom-ai-agent/loginom-hub-schema"
import { Rpc } from "@opencode/plugin/rpc"
import { Schema } from "effect"

export type HubCard = typeof Card.Type

const CatalogResult = Schema.Union([
  Schema.Struct({ status: Schema.Literal("ready"), cards: Schema.Array(Card) }),
  Schema.Struct({ status: Schema.Literals(["disabled", "unconfigured", "unavailable", "invalid"]) }),
])
export type CatalogResult = typeof CatalogResult.Type

const Selection = Schema.Struct({ tier: itemRole, id: itemID, version: itemVersion })
const noData = Schema.toStandardSchemaV1(Schema.Undefined)
const Ticket = Schema.String.check(Schema.isUUID())
const Preview = Schema.Struct({
  ticket: Ticket,
  card: Card,
  tree: Schema.String,
  files: Schema.Array(Schema.Struct({ path: Schema.String, text: Schema.String })),
})
export type HubPreview = typeof Preview.Type
const ScenarioPreview = Schema.Struct({
  ticket: Ticket,
  card: Card,
  name: PackageName,
  readme: Schema.String,
  compatibility: Schema.optionalKey(Schema.Struct({ version: Schema.String, supported: Schema.Boolean })),
})
export type HubScenarioPreview = typeof ScenarioPreview.Type
const previewErrors = { blocked: noData, preview: noData, invalid: noData, revoked: noData }

const Installed = Schema.Struct({
  card: Card,
  skillID: Schema.String,
  status: Schema.Literals(["ready", "blocked", "damaged"]),
})
export type HubInstallation = typeof Installed.Type

export const HubCatalogRpc = Rpc.define({
  id: "loginom.hub-catalog",
  methods: {
    list: {
      input: Schema.toStandardSchemaV1(Schema.Struct({})),
      output: Schema.toStandardSchemaV1(CatalogResult),
    },
    installed: {
      input: Schema.toStandardSchemaV1(Schema.Struct({})),
      output: Schema.toStandardSchemaV1(Schema.Struct({ skills: Schema.Array(Installed), damaged: Schema.Boolean })),
    },
    preview: {
      input: Schema.toStandardSchemaV1(Selection),
      output: Schema.toStandardSchemaV1(Preview),
      errors: { invalid: noData },
    },
    install: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ ticket: Ticket, accepted: Schema.Boolean })),
      output: Schema.toStandardSchemaV1(Installed),
      errors: { ...previewErrors, consent: noData, installed: noData },
    },
    previewScenario: {
      input: Schema.toStandardSchemaV1(Schema.Struct({
        id: itemID,
        version: itemVersion,
        generation: ReadFolder.fields.generation,
      })),
      output: Schema.toStandardSchemaV1(ScenarioPreview),
      errors: { invalid: noData },
    },
    openScenario: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ ticket: Ticket, folder: Schema.Literal("/user") })),
      output: Schema.toStandardSchemaV1(Package),
      errors: { ...previewErrors, ...UploadRpc.methods.upload.errors, incompatible: noData },
    },
  },
  events: {},
})
