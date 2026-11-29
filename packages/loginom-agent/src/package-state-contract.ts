import { Schema } from "effect"

const sessionID = { type: "string", minLength: 1 } as const
const path = { type: ["string", "null"] } as const
const lastSave = {
  type: "object",
  properties: { path: { type: "string" }, confirmedAt: { type: "integer" } },
  required: ["path", "confirmedAt"],
  additionalProperties: false,
} as const
const stateProperties = {
  open: { type: ["boolean", "null"] },
  path,
  modified: { type: ["boolean", "null"] },
  modifiedDetectedAt: { type: ["integer", "null"] },
  lastSave: { anyOf: [lastSave, { type: "null" }] },
} as const
const state = {
  type: "object",
  properties: stateProperties,
  required: Object.keys(stateProperties),
  additionalProperties: false,
} as const
const errors = { invalid_session: { type: "object", additionalProperties: false } } as const
const statuses = ["blocked", "clean", "saved", "closed", "cancelled", "not_attempted", "unknown", "needs_destination"] as const
const actionOutput = {
  type: "object",
  properties: {
    status: { enum: statuses },
    lastSave,
    metadata: {
      type: "object",
      properties: { loginom: { type: "object" } },
      required: ["loginom"],
      additionalProperties: false,
    },
  },
  required: ["status"],
  additionalProperties: false,
} as const

export const PackageActionReply = Schema.Struct({
  status: Schema.Literals(statuses),
  lastSave: Schema.optional(Schema.Struct({ path: Schema.String, confirmedAt: Schema.Int })),
  operationId: Schema.optional(Schema.String),
  _meta: Schema.optional(Schema.Struct({ loginomFields: Schema.Unknown })),
})

export const packageStateRpc = {
  id: "loginom.package-state",
  methods: {
    snapshot: {
      input: {
        type: "object",
        properties: { sessionID },
        required: ["sessionID"],
        additionalProperties: false,
      },
      errors,
      output: state,
    },
    active: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "array",
        items: {
          type: "object",
          properties: { sessionID, directory: path, state: { anyOf: [state, { type: "null" }] } },
          required: ["sessionID", "directory", "state"],
          additionalProperties: false,
        },
      },
    },
    save: {
      input: {
        type: "object",
        properties: { sessionID, path },
        required: ["sessionID", "path"],
        additionalProperties: false,
      },
      errors,
      output: actionOutput,
    },
    close: {
      input: {
        type: "object",
        properties: { sessionID, path, decision: { enum: ["clean", "save", "discard", "cancel"] } },
        required: ["sessionID", "path", "decision"],
        additionalProperties: false,
      },
      errors,
      output: actionOutput,
    },
  },
  events: {},
} as const
