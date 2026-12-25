import { Schema } from "effect"

export const ReadExports = Schema.Array(Schema.Struct({
  guid: Schema.NonEmptyString,
  label: Schema.String,
  type: Schema.String.check(Schema.isStartingWith("exports.")),
  /** The package the consent belongs to: copies and versions of one package share the ids of their nodes. */
  package: Schema.optional(Schema.String),
  /** Consent for this run only: every submodel gives its own input the same id. */
  once: Schema.optional(Schema.Literal(true)),
}))

/** Whether the call runs a node with all that stands before it, exports included. */
export const runsChain = (name: unknown, args: unknown) =>
  !!args && typeof args === "object" &&
  (name === "dock_node_read" ? "execution" in args && args.execution === "execute"
    : name === "dock_node_apply" && "finish" in args && args.finish === "execute")
