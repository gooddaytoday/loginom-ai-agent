import { Schema } from "effect"

export const ReadExports = Schema.Array(Schema.Struct({
  guid: Schema.NonEmptyString,
  label: Schema.String,
  type: Schema.String.check(Schema.isStartingWith("exports.")),
}))

/** Whether the call runs a node with all that stands before it, exports included. */
export const runsChain = (name: unknown, args: unknown) =>
  !!args && typeof args === "object" &&
  (name === "dock_node_read" ? "execution" in args && args.execution === "execute"
    : name === "dock_node_apply" && "finish" in args && args.finish === "execute")
