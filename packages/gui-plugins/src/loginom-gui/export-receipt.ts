import type { SessionMessageAssistant, SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"
import type { ToolRendererProps } from "@opencode/plugin/gui/builtin"
import { NonNegativeInt } from "@opencode/schema/schema"
import { getFilename } from "@opencode/util/path"
import { Option, Schema } from "effect"
import type { LoginomMetadata } from "../../../loginom-agent/src/loginom-metadata"
import { decodeFacts } from "./step-phrase"

const text = Schema.NonEmptyString

type ProducerReceipt = NonNullable<LoginomMetadata["export"]>

const receipt = Schema.Struct({
  artifactId: text,
  destination: text,
  bytes: NonNegativeInt,
  name: text,
  node: Schema.Struct({ nodeId: text }),
}) satisfies Schema.Decoder<
  Pick<ProducerReceipt, "artifactId" | "destination" | "bytes" | "name"> & { node: Pick<ProducerReceipt["node"], "nodeId"> }
>

const destinationOmitted = Schema.is(Schema.Struct({ "export.destination": NonNegativeInt }))
const decodeReceipt = Schema.decodeUnknownOption(
  Schema.Struct({ export: receipt, omitted: Schema.optionalKey(Schema.Unknown) }),
)
const decodeDestination = Schema.decodeUnknownOption(text)

const decodeOutputFiles = Schema.decodeUnknownOption(
  Schema.Array(
    Schema.Struct({
      artifact_id: text,
      path: Schema.String.check(
        Schema.isPattern(/^(?:\/(?![/\\])|[A-Za-z]:[/\\]|(?:\\\\|\/\/)(?![?.][/\\])[^/\\?]+[/\\][^/\\]+[/\\])/u),
      ),
      name: text,
    }),
  ),
)

const exportNode = Schema.Literals(["exports.text", "exports.excel", "exports.lgd"])

const isExportNode = Schema.is(exportNode)

const decodeExportRequest = Schema.decodeUnknownOption(
  Schema.Struct({
    operation_id: Schema.optionalKey(text),
    finish: Schema.Literal("execute"),
    target: Schema.Struct({ type: exportNode }),
  }),
)

const decodeOperation = Schema.decodeUnknownOption(Schema.Struct({ operation_id: text }), { onExcessProperty: "error" })

const isExportTool = Schema.is(
  Schema.Literals([
    "loginom_dock_node_apply",
    "loginom_dock_node_wait",
    "loginom_dock_node_status",
    "loginom_dock_node_resume",
    "loginom_dock_node_stop",
    "loginom_dock_node_cancel",
  ]),
)

export type ExportReceipt = typeof receipt.Type

type ToolMetadata = ToolRendererProps["metadata"]

export function confirmedExport(tool: string, status: string | undefined, metadata?: ToolMetadata) {
  if (status !== "completed" || metadata?.isError === true || metadata?.loginomPending === true) return

  if (!isExportTool(tool)) return

  const facts = Option.getOrUndefined(decodeFacts(metadata?.loginom))

  if (facts?.state !== "settled" || facts.status !== "SUCCEEDED") return

  const decoded = Option.getOrUndefined(decodeReceipt(metadata?.loginom))
  if (!decoded) return

  const destination = destinationOmitted(decoded.omitted)
    ? Option.getOrUndefined(decodeDestination(metadata?.loginomExportDestination))
    : undefined
  return destination ? { ...decoded.export, destination } : decoded.export
}

export function localExportPath(receipt: ExportReceipt, metadata: ToolMetadata) {
  const files = Option.getOrUndefined(decodeOutputFiles(metadata.outputFiles))

  // The runtime has already looked up these private paths in this session's output store.
  return files?.find(
    (file) =>
      file.artifact_id === receipt.artifactId && file.name === receipt.name && getFilename(file.path) === file.name,
  )?.path
}

export function isExportRequest(
  call: SessionMessageAssistantTool,
  message: SessionMessageAssistant,
  history: () => readonly SessionMessageInfo[],
) {
  if (call.name !== "loginom_dock_node_apply" && call.name !== "loginom_dock_node_resume") return false

  if (Option.isSome(decodeExportRequest(call.state.input))) return true

  if (call.name !== "loginom_dock_node_resume") return false

  const operation = Option.getOrUndefined(decodeOperation(call.state.input))

  if (!operation) return false

  const metadata = call.state.status === "streaming" ? undefined : call.state.metadata
  const facts = Option.getOrUndefined(decodeFacts(metadata?.loginom))

  if (facts?.kind === "export" || isExportNode(facts?.node?.type)) return true

  const applied = (part: SessionMessageAssistant["content"][number]) =>
    part.type === "tool" &&
    part.name === "loginom_dock_node_apply" &&
    Option.getOrUndefined(decodeExportRequest(part.state.input))?.operation_id === operation.operation_id

  const callIndex = message.content.findIndex((part) => part.type === "tool" && part.id === call.id)

  if (callIndex > 0 && message.content.slice(0, callIndex).some(applied)) return true

  const transcript = history()
  const messageIndex = transcript.findIndex((item) => item.id === message.id)

  return (
    messageIndex > 0 &&
    transcript.slice(0, messageIndex).some((item) => item.type === "assistant" && item.content.some(applied))
  )
}
