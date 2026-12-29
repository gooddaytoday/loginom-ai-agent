import { Rpc } from "@opencode/schema/rpc"
import { PreparePackageQuit } from "@loginom-ai-agent/loginom-host/package-quit"
import { WindowIdentity } from "@loginom-ai-agent/loginom-host/window-identity"
import { Schema } from "effect"

export const PackageCopyPath = Schema.Struct({
  document_id: Schema.NonEmptyString,
  workflow_id: Schema.NonEmptyString,
  workflow_ids: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  path: Schema.String.check(Schema.isPattern(/^\/[^\r\n]+\.lgp$/i)),
  lastSave: Schema.Boolean,
})

const sessionID = { type: "string", minLength: 1 } as const
const path = { type: ["string", "null"] } as const
const targetId = { type: "string", minLength: 1, maxLength: 512 } as const
const workspaceID = { type: "string", minLength: 1 } as const
const uuid = { type: "string", format: "uuid" } as const
const quitRequest = {
  type: "object",
  properties: { attempt: uuid },
  required: ["attempt"],
  additionalProperties: false,
} as const
const inventoryState = {
  type: "object",
  properties: {
    open: { type: "boolean" },
    path,
    modified: { type: ["boolean", "null"] },
    targetId: { type: ["string", "null"] },
  },
  required: ["open", "path", "modified", "targetId"],
  additionalProperties: false,
} as const
const statuses = [
  "blocked",
  "clean",
  "saved",
  "closed",
  "cancelled",
  "not_attempted",
  "unknown",
  "needs_destination",
] as const
const action = {
  errors: { invalid_session: { type: "object", additionalProperties: false } },
  output: {
    type: "object",
    properties: {
      status: { enum: statuses },
      lastSave: {
        type: "object",
        properties: { path: { type: "string" }, confirmedAt: { type: "integer" } },
        required: ["path", "confirmedAt"],
        additionalProperties: false,
      },
      metadata: {
        type: "object",
        properties: { loginom: { type: "object" } },
        required: ["loginom"],
        additionalProperties: false,
      },
    },
    required: ["status"],
    additionalProperties: false,
  },
} as const

export const PackageCloseRecord = Schema.Union([
  Schema.Struct({ sessionID: Schema.NonEmptyString, decision: Schema.Literal("save"), path: Schema.String }),
  Schema.Struct({ sessionID: Schema.NonEmptyString, decision: Schema.Literal("discard") }),
])

export const PackageActionReply = Schema.Struct({
  status: Schema.Literals(statuses),
  lastSave: Schema.optional(Schema.Struct({ path: Schema.String, confirmedAt: Schema.Int })),
  _meta: Schema.optional(Schema.Struct({ loginom: Schema.Unknown })),
})

/**
 * Read-only snapshot for an existing conversation. Null means unavailable
 * for open/modified, and no known path for a draft. Timestamps are Unix
 * milliseconds for detection and confirmation, respectively.
 * A non-null staleForSeconds gives the age of a cached package observation.
 */
export const PackageSnapshot = Schema.Struct({
  open: Schema.NullOr(Schema.Boolean),
  path: Schema.NullOr(Schema.String),
  modified: Schema.NullOr(Schema.Boolean),
  modifiedDetectedAt: Schema.NullOr(Schema.Int),
  lastSave: Schema.NullOr(Schema.Struct({ path: Schema.String, confirmedAt: Schema.Int })),
  copy: Schema.optionalKey(Schema.NullOr(PackageCopyPath)),
  staleForSeconds: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  targetId: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)))),
  /** A step is running or nobody settled it: the window can only be closed without saving. */
  unfinished: Schema.optionalKey(Schema.Boolean),
})

const strict = { parseOptions: { onExcessProperty: "error" } } as const

const closeFields = {
  sessionID: Schema.NonEmptyString,
  path: Schema.NullOr(Schema.String),
  workspaceID: Schema.optionalKey(Schema.NonEmptyString),
  identity: Schema.optionalKey(WindowIdentity),
}
const closeTarget = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512))

// Saving names its window. A «discard» without one closes only a window with an unfinished step: the Host decides.
export const ClosePackageInput = Schema.Struct({
  ...closeFields,
  decision: Schema.Literals(["clean", "cancel", "save", "discard"]),
  targetId: Schema.optionalKey(closeTarget),
}).check(Schema.makeFilter((input) => input.decision !== "save" || input.targetId !== undefined))

export const packageStateRpc = Rpc.define({
  id: "loginom.package-state",
  methods: {
    snapshot: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ sessionID: Schema.NonEmptyString }), strict),
      errors: { invalid_session: Schema.toStandardSchemaV1(Schema.Struct({}), strict) },
      output: Schema.toStandardSchemaV1(PackageSnapshot, strict),
    },
    active: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "array",
        items: {
          type: "object",
          properties: {
            sessionID,
            directory: path,
            workspaceID: { type: ["string", "null"] },
            title: { type: ["string", "null"] },
            state: { anyOf: [inventoryState, { type: "null" }] },
          },
          required: ["sessionID", "directory", "workspaceID", "title", "state"],
          additionalProperties: false,
        },
      },
    },
    prepareQuit: { input: Schema.toStandardSchemaV1(PreparePackageQuit, strict), output: { type: "boolean" } },
    releaseQuit: { input: quitRequest, output: { type: "boolean" } },
    save: {
      ...action,
      input: {
        type: "object",
        properties: { sessionID, path, targetId, workspaceID },
        required: ["sessionID", "path", "targetId"],
        additionalProperties: false,
      },
    },
    prepareDiscard: {
      errors: action.errors,
      input: {
        type: "object",
        properties: { sessionID, path, targetId, workspaceID, decision: { enum: ["clean", "discard"] } },
        required: ["sessionID", "path"],
        additionalProperties: false,
      },
      output: uuid,
    },
    discardRemoved: {
      ...action,
      input: { type: "object", properties: { ticket: uuid }, required: ["ticket"], additionalProperties: false },
    },
    close: {
      ...action,
      input: Schema.toStandardSchemaV1(ClosePackageInput, strict),
    },
  },
  events: {},
})
