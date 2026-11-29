import type { SessionMessageAssistantTool } from "@opencode/client/promise"
import type { ToolRendererProps } from "@opencode/plugin/gui/builtin"
import { LoginomMetadata } from "@loginom-ai-agent/loginom-agent/loginom-metadata"
import { NonNegativeInt } from "@opencode/schema/schema"
import { getFilename } from "@opencode/util/path"
import { Option, Schema } from "effect"

const text = Schema.NonEmptyString

// #1510 adds this projection to the v1 block. The turn RPC still uses the producer's wire records.
const receipt = Schema.Struct({
  artifactId: text,
  destination: text,
  bytes: NonNegativeInt,
  name: text,
  node: Schema.Struct({ nodeId: text }),
})

const { v, operationId, state, status } = LoginomMetadata.fields

const decodeReceipt = Schema.decodeUnknownOption(Schema.Struct({ v, operationId, state, status, export: receipt }))

const decodeOutputFiles = Schema.decodeUnknownOption(
  Schema.Array(
    Schema.Struct({
      artifact_id: text,
      path: Schema.String.check(Schema.isPattern(/^(?:\/(?!\/)|[A-Za-z]:[/\\])/u)),
      name: text,
    }),
  ),
)

const decodeExportRequest = Schema.decodeUnknownOption(
  Schema.Struct({
    finish: Schema.Literal("execute"),
    target: Schema.Struct({ type: Schema.Literals(["exports.text", "exports.excel", "exports.lgd"]) }),
  }),
)

export type ExportReceipt = typeof receipt.Type

type ToolMetadata = ToolRendererProps["metadata"]

export function confirmedExport(tool: string, status: string | undefined, metadata?: ToolMetadata) {
  if (status !== "completed" || metadata?.isError === true || metadata?.loginomPending === true) return

  if (tool !== "loginom_dock_node_apply" && tool !== "loginom_dock_node_wait" && tool !== "loginom_dock_node_status")
    return

  const facts = Option.getOrUndefined(decodeReceipt(metadata?.loginom))

  if (facts?.state === "settled" && facts.status === "SUCCEEDED") return facts.export
}

export function localExportPath(receipt: ExportReceipt, metadata: ToolMetadata) {
  const files = Option.getOrUndefined(decodeOutputFiles(metadata.outputFiles))

  // The runtime has already looked up these private paths in this session's output store.
  return files?.find(
    (file) =>
      file.artifact_id === receipt.artifactId && file.name === receipt.name && getFilename(file.path) === file.name,
  )?.path
}

export function isExportRequest(call: SessionMessageAssistantTool) {
  return (
    (call.name === "loginom_dock_node_apply" || call.name === "loginom_dock_node_resume") &&
    Option.isSome(decodeExportRequest(call.state.input))
  )
}
