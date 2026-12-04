import { Package, ReadFolder } from "@loginom-ai-agent/loginom-host/package-folder"
import { PackageName, UploadRpc } from "@loginom-ai-agent/loginom-host/package-upload"
import { Card, hubBundleUploadLimit, itemID, itemRole, itemVersion } from "@loginom-ai-agent/loginom-hub-schema"
import { Rpc } from "@opencode/plugin/rpc"
import { Schema } from "effect"

export { hubBundleUploadLimit }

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

const BundleEntry = Schema.Struct({
  card: Card,
  status: Schema.Literals(["new", "update", "installed", "blocked"]),
  reason: Schema.optionalKey(Schema.Literals(["catalog", "policy", "admin", "internet", "agent", "kind", "version"])),
  files: Schema.optionalKey(Preview.fields.files),
})
const BundlePreview = Schema.Struct({
  ticket: Schema.optionalKey(Ticket),
  name: Schema.String,
  expires: Schema.Number,
  currentExpires: Schema.Number,
  older: Schema.Boolean,
  items: Schema.Array(BundleEntry),
})
export type HubBundlePreview = typeof BundlePreview.Type
export type HubBundleEntry = typeof BundleEntry.Type

const confirmation = Schema.Struct({ ticket: Ticket, accepted: Schema.Boolean })
const strictConfirmation = Schema.toStandardSchemaV1(confirmation, { parseOptions: { onExcessProperty: "error" } })
const installErrors = { blocked: noData, preview: noData, consent: noData, installed: noData, invalid: noData, revoked: noData }

export const HubCatalogBaseRpc = Rpc.define({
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
      input: Schema.toStandardSchemaV1(confirmation),
      output: Schema.toStandardSchemaV1(Installed),
      errors: installErrors,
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
      errors: {
        ...previewErrors,
        ...UploadRpc.methods.upload.errors,
        incompatible: Schema.toStandardSchemaV1(Schema.UndefinedOr(Schema.Literal("agent"))),
      },
    },
  },
  events: {},
})

export const HubCatalogRpc = Rpc.define({
  ...HubCatalogBaseRpc,
  methods: {
    ...HubCatalogBaseRpc.methods,
    offlineInfo: {
      input: Schema.toStandardSchemaV1(Schema.Struct({})),
      output: Schema.toStandardSchemaV1(Schema.Struct({
        configured: Schema.Boolean,
        expires: Schema.optionalKey(Schema.Number),
      })),
    },
    previewBundle: {
      input: Schema.toStandardSchemaV1(Schema.Struct({
        archive: Schema.String.check(
          Schema.isMaxLength(Math.ceil(hubBundleUploadLimit / 3) * 4),
          Schema.isMinLength(4),
        ),
      })),
      output: Schema.toStandardSchemaV1(BundlePreview),
      errors: { invalid: noData, expired: noData },
    },
    installBundle: {
      // Keep the Standard Schema validator here so the RPC dispatcher applies its strict parse options.
      input: { "~standard": strictConfirmation["~standard"] },
      output: Schema.toStandardSchemaV1(Schema.Array(Installed)),
      errors: { ...installErrors, expired: noData },
    },
  },
  events: {},
})
