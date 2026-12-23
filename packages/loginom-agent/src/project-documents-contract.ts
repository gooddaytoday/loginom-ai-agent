// The documents of a project. Its page lists them, and each request to the model names them.
import { Rpc } from "@opencode/schema/rpc"
import { Schema } from "effect"

/** The person's documents, in the project's folder. */
export const documentsFolder = "Документы"

/** Their plain-text copies, inside `documentsFolder`. Not hidden: the agent's `glob` skips dot folders. */
export const documentTextFolder = "Текст для агента"

export const ProjectDocument = Schema.Struct({
  name: Schema.String,
  size: Schema.Int,
  text: Schema.Union([
    // "preparing" until the copy matches the document's current size and time.
    Schema.Struct({ status: Schema.Literals(["ready", "preparing"]) }),
    Schema.Struct({
      status: Schema.Literal("none"),
      reason: Schema.Literals(["scan", "unsupported", "damaged", "encrypted", "tooLarge"]),
    }),
  ]),
})
export type ProjectDocument = typeof ProjectDocument.Type

/** Called with the project's folder as the location. */
export const projectDocumentsRpc = Rpc.define({
  id: "loginom.project-documents",
  methods: {
    list: {
      input: Schema.toStandardSchemaV1(Schema.Struct({})),
      output: Schema.toStandardSchemaV1(Schema.Array(ProjectDocument)),
    },
  },
  events: {},
})
