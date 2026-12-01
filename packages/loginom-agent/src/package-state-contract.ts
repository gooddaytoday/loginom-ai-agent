import { Schema } from "effect"

const sessionID = { type: "string", minLength: 1 } as const
const path = { type: ["string", "null"] } as const
const targetId = { type: "string", minLength: 1, maxLength: 512 } as const
const workspaceID = { type: "string", minLength: 1 } as const
const closeInput = {
  type: "object",
  required: ["sessionID", "path", "decision"],
  additionalProperties: false,
} as const
const quitRequest = {
  type: "object",
  properties: { attempt: { type: "string", format: "uuid" } },
  required: ["attempt"],
  additionalProperties: false,
} as const
const inventoryState = {
  type: "object",
  properties: { open: { type: "boolean" }, path, modified: { type: ["boolean", "null"] }, targetId: { type: ["string", "null"] } },
  required: ["open", "path", "modified", "targetId"],
  additionalProperties: false,
} as const
const statuses = ["blocked", "clean", "saved", "closed", "cancelled", "not_attempted", "unknown", "needs_destination"] as const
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
  Schema.Struct({ decision: Schema.Literal("save"), path: Schema.String }),
  Schema.Struct({ decision: Schema.Literal("discard") }),
])

const SaveReceipt = Schema.Struct({ path: Schema.String, confirmedAt: Schema.Int })

export const PackageSnapshot = Schema.Struct({
  open: Schema.NullOr(Schema.Boolean),
  path: Schema.NullOr(Schema.String),
  modified: Schema.NullOr(Schema.Boolean),
  modifiedDetectedAt: Schema.NullOr(Schema.Int),
  lastSave: Schema.NullOr(SaveReceipt),
  staleForSeconds: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  targetId: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)))),
})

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
export const packageStateRpc = {
  id: "loginom.package-state",
  methods: {
    snapshot: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string", minLength: 1 } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      errors: { invalid_session: { type: "object", additionalProperties: false } },
      output: {
        type: "object",
        properties: {
          open: { type: ["boolean", "null"] },
          path: { type: ["string", "null"] },
          modified: { type: ["boolean", "null"] },
          modifiedDetectedAt: { type: ["integer", "null"] },
          targetId: { type: ["string", "null"], minLength: 1, maxLength: 512 },
          staleForSeconds: { type: ["integer", "null"], minimum: 0 },
          lastSave: {
            type: ["object", "null"],
            properties: { path: { type: "string" }, confirmedAt: { type: "integer" } },
            required: ["path", "confirmedAt"],
            additionalProperties: false,
          },
        },
        required: ["open", "path", "modified", "modifiedDetectedAt", "lastSave", "staleForSeconds"],
        additionalProperties: false,
      },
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
    prepareQuit: { input: quitRequest, output: { type: "boolean" } },
    releaseQuit: { input: quitRequest, output: { type: "boolean" } },
    save: {
      ...action,
      input: { type: "object", properties: { sessionID, path, targetId, workspaceID }, required: ["sessionID", "path", "targetId"], additionalProperties: false },
    },
    close: {
      ...action,
      input: {
        anyOf: [
          {
            ...closeInput,
            properties: { sessionID, path, targetId, workspaceID, decision: { enum: ["clean", "cancel"] } },
          },
          {
            ...closeInput,
            properties: { sessionID, path, targetId, workspaceID, decision: { enum: ["save", "discard"] } },
            required: [...closeInput.required, "targetId"],
          },
        ],
      },
    },
  },
  events: {},
} as const
