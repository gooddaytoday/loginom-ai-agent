import { documentsFolder, documentTextFolder } from "@loginom-ai-agent/loginom-agent/project-documents"
import { getFilename } from "@opencode/util/path"
import { Option, Schema } from "effect"
import type { dict } from "./i18n/en"
import { confirmedExport } from "./export-receipt"
import { hasGraphNotices } from "./graph-notices"
import { readableName } from "./import-source-label"
import { decodeNodeOutput } from "./node-output"
import { completedUpload, decodeFacts, loginomSummaryPhrase } from "./step-phrase"

type Copy = { t: (key: keyof typeof dict, params?: Record<string, string | number>) => string }

const text = Schema.optionalKey(Schema.String)

// Only the fields that name what a call works on. Anything else in a tool's input is for the model.
const Input = Schema.Struct({
  action_key: text,
  path: text,
  source_path: text,
  file_name: text,
  target: Schema.optionalKey(Schema.Struct({ type: text, label: text })),
  parameters: Schema.optionalKey(
    Schema.Struct({
      settings: Schema.optionalKey(
        Schema.Struct({ source: Schema.optionalKey(Schema.Struct({ source_path: text })) }),
      ),
    }),
  ),
})

const decodeInput = Schema.decodeUnknownOption(Input)

type Named = "load" | "file" | "upload"

type Kind =
  | Named
  | "open" | "join" | "union" | "group" | "calculate" | "filter" | "sort" | "configure" | "add" | "link" | "save"
  | "result" | "wait" | "remove" | "stop" | "look" | "check" | "deliver" | "other"

const nodeTypes: Readonly<Record<string, Kind>> = {
  "transform.join_data": "join",
  "transform.union_data": "union",
  "transform.col_union_data": "union",
  "transform.group_data": "group",
  "transform.calculator": "calculate",
  "transform.filter_data": "filter",
  "transform.sorting": "sort",
}

const tools: Readonly<Record<string, Kind>> = {
  "dock_prepare": "open",
  "dock_node_read": "result",
  "dock_node_wait": "wait",
  "dock_node_status": "wait",
  "dock_node_delete": "remove",
  "dock_node_stop": "stop",
  "dock_node_cancel": "stop",
  "dock_workspace_observe": "look",
  "dock_action_describe": "look",
  "dock_operation_inspect": "check",
  "dock_operation_recover": "check",
  "dock_browser_recovery": "check",
  "dock_diagnostics": "check",
  "dock_artifact_upload": "upload",
  // Delivery sends the person's file to Loginom, whatever its name suggests.
  "dock_artifact_deliver": "upload",
  "dock_artifact_delivery_resume": "upload",
  "dock_artifact_delivery_status": "wait",
  "dock_artifact_delivery_cancel": "stop",
  "file_admit": "file",
  "file_profile": "file",
  "file_scan": "file",
  "file_sample": "file",
}

const minor: readonly Kind[] = ["open", "look", "wait", "check", "result", "other"]

const documentPath = new RegExp(
  `[\\\\/]${documentsFolder}[\\\\/](?:${documentTextFolder}[\\\\/]([^\\\\/]+)\\.md|([^\\\\/]+\\.[^\\\\/]+))$`,
)

/** The name of the project's document at `path`: the document itself or the text the agent reads instead of it. */
export function documentName(path: unknown) {
  const match = typeof path === "string" ? documentPath.exec(path) : null

  return match?.[1] ?? match?.[2]
}

// Whether a finished call's row would have nothing but "a step was done" on it.
function nothingToShow(tool: string, metadata: Readonly<Record<string, unknown>>) {
  if (metadata.isError === true || metadata.loginomWindowRestarted === true || metadata.loginomHostError !== undefined)
    return false

  const facts = Option.getOrUndefined(decodeFacts(metadata.loginom))
  const output = decodeNodeOutput(metadata.loginom)

  return (
    (facts?.status === undefined || facts.status === "SUCCEEDED") &&
    !completedUpload(facts) &&
    !output?.ports.length &&
    !output?.reads.length &&
    !confirmedExport(tool, "completed", metadata) &&
    !hasGraphNotices(metadata.loginom)
  )
}

/**
 * What a Loginom call does, in the words of a person who uses Loginom: "Соединяю таблицы". `minor` marks looking
 * around and waiting, which names a stretch of work only when nothing else does.
 */
export function stepActivity(
  copy: Copy,
  call: {
    tool: string
    input: Readonly<Record<string, unknown>>
    metadata: Readonly<Record<string, unknown>>
    running: boolean
  },
): { text: string; minor?: true; quiet?: true } | undefined {
  if (call.tool === "read") {
    const name = documentName(call.input.path)

    return name ? { text: copy.t(`activity.${call.running ? "now" : "done"}.document`, { name }) } : undefined
  }

  if (!call.tool.startsWith("loginom_")) return

  if (!call.running) {
    const confirmed = loginomSummaryPhrase(copy, decodeFacts(call.metadata.loginom))

    if (confirmed) return { text: confirmed.replace(/^\p{Ll}/u, (first) => first.toUpperCase()) }
  }

  const input = Option.getOrUndefined(decodeInput(call.input))
  const name = call.tool.slice("loginom_".length)
  const type = input?.target?.type
  const file = readableName(
    getFilename(
      input?.parameters?.settings?.source?.source_path ?? input?.source_path ?? input?.file_name ?? input?.path,
    ),
  )

  const kind = ((): Kind => {
    if (name === "dock_node_apply") {
      if (type?.startsWith("imports.")) return "load"

      if (type?.startsWith("exports.")) return "deliver"

      return type && Object.hasOwn(nodeTypes, type) ? nodeTypes[type]! : "configure"
    }

    if (name === "dock_action_run") {
      if (input?.action_key === "link.create") return "link"

      if (input?.action_key === "node.add") return "add"

      if (input?.action_key?.startsWith("package.save")) return "save"

      return "other"
    }

    if (name.startsWith("dock_storage_download")) return "deliver"

    return Object.hasOwn(tools, name) ? tools[name]! : "other"
  })()

  const tense = call.running ? "now" : "done"
  const named = Boolean(file) && (kind === "load" || kind === "file" || kind === "upload")

  const phrase =
    file && (kind === "load" || kind === "file" || kind === "upload")
      ? copy.t(`activity.${tense}.${kind}.named`, { name: file })
      : copy.t(`activity.${tense}.${kind}`)

  const label = readableName(input?.target?.label)
  // Without a name these say only that work went on.
  const vague = minor.includes(kind) || (!label && (kind === "configure" || kind === "add")) || (!file && kind === "file")
  // An answer that is only interim tells nothing whatever it was for.
  const silent =
    !call.running &&
    (vague || call.metadata.loginomPending === true) &&
    nothingToShow(call.tool, call.metadata)

  return {
    text: label && !named && name === "dock_node_apply" ? copy.t("activity.named", { phrase, name: label }) : phrase,
    ...(vague ? { minor: true as const } : {}),
    ...(silent ? { quiet: true as const } : {}),
  }
}
