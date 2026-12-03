import { Card, itemID, itemRole, itemVersion } from "@loginom-ai-agent/loginom-hub-schema"
import { Rpc } from "@opencode/plugin/rpc"
import { Schema } from "effect"

export type HubCard = typeof Card.Type

const CatalogResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("ready"),
    cards: Schema.Array(Card),
    updates: Schema.optionalKey(Schema.Array(Card)),
  }),
  Schema.Struct({ status: Schema.Literals(["disabled", "unconfigured", "unavailable", "invalid"]) }),
])
export type CatalogResult = typeof CatalogResult.Type

const Selection = Schema.Struct({ tier: itemRole, id: itemID, version: itemVersion })
const noData = Schema.toStandardSchemaV1(Schema.Undefined)
const Ticket = Schema.String.check(Schema.isUUID())
const Revision = Schema.Union([Ticket, Schema.Literal("legacy")])
const File = Schema.Struct({ path: Schema.String, text: Schema.String })
const FileChange = Schema.Struct({
  path: Schema.String,
  kind: Schema.Literals(["added", "changed", "removed"]),
  before: Schema.optionalKey(Schema.String),
})
const Preview = Schema.Struct({
  ticket: Ticket,
  card: Card,
  tree: Schema.String,
  files: Schema.Array(File),
  update: Schema.optionalKey(Schema.Struct({ before: Card, files: Schema.Array(FileChange) })),
})
export type HubPreview = typeof Preview.Type

const Installed = Schema.Struct({
  card: Card,
  skillID: Schema.String,
  revision: Revision,
  status: Schema.Literals(["ready", "blocked", "damaged"]),
})
export type HubInstallation = typeof Installed.Type

export const HubHistoryEntry = Schema.Struct({
  id: Ticket,
  date: Schema.String,
  kind: Schema.Literals(["install", "update", "remove", "revert"]),
  before: Schema.optionalKey(Card),
  after: Schema.optionalKey(Card),
  canRevert: Schema.Boolean,
})
export type HubHistoryEntry = typeof HubHistoryEntry.Type

const mutationErrors = { stale: noData, invalid: noData }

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
    history: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ localOnly: Schema.optionalKey(Schema.Literal(true)) })),
      output: Schema.toStandardSchemaV1(Schema.Struct({ events: Schema.Array(HubHistoryEntry) })),
    },
    remove: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ ...Selection.fields, revision: Revision })),
      output: Schema.toStandardSchemaV1(Schema.Struct({})),
      errors: mutationErrors,
    },
    revert: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ id: itemID, event: Ticket })),
      output: Schema.toStandardSchemaV1(Schema.Struct({})),
      errors: mutationErrors,
    },
    preview: {
      input: Schema.toStandardSchemaV1(
        Schema.Struct({ ...Selection.fields, update: Schema.optionalKey(Schema.Literal(true)) }),
      ),
      output: Schema.toStandardSchemaV1(Preview),
      errors: { invalid: noData },
    },
    install: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ ticket: Ticket, accepted: Schema.Boolean })),
      output: Schema.toStandardSchemaV1(Installed),
      errors: {
        blocked: noData,
        preview: noData,
        consent: noData,
        installed: noData,
        invalid: noData,
        revoked: noData,
      },
    },
  },
  events: {},
})
