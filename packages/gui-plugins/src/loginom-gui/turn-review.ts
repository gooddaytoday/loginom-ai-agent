import { ExportMetadata } from "@loginom-ai-agent/loginom-agent/loginom-metadata"
import type {
  SessionMessageAssistantTool,
  SessionMessageInfo,
  SessionMessageToolStateCompleted,
} from "@opencode/client/promise"
import type { Plugin } from "@opencode/plugin/gui"
import { sessionTodos } from "@opencode/session-ui/todos"
import { getFilename } from "@opencode/util/path"
import { Option, Predicate, Schema } from "effect"
import type definition from "./index"
import { documentationOutput } from "./documentation-run"
import { completedUpload, confirmedSavedPackagePath, decodeFacts, loginomStepPhrase, uploadPhrase } from "./step-phrase"

type Copy = Pick<Parameters<Plugin.Setup<typeof definition>>[0], "t"> & {
  toolTitle: (tool: SessionMessageAssistantTool) => string
}

const decodeExport = Schema.decodeUnknownOption(Schema.Struct({ export: ExportMetadata }))

const decodeCreatedFiles = Schema.decodeUnknownOption(Schema.Array(Schema.NonEmptyString))

const decodeSaveParameters = Schema.decodeUnknownOption(
  Schema.Struct({ conflict_policy: Schema.optionalKey(Schema.Literals(["fail", "replace"])) }),
)

type FileEntry = { name: string; path?: string }

const createdPrefix = "Created file successfully: "

const writtenPrefix = "Wrote file successfully: "

function localWrite(state: SessionMessageToolStateCompleted) {
  for (const item of state.content) {
    if (item.type !== "text") continue

    // The local write tool distinguishes the two outcomes in its persisted result.
    if (item.text.startsWith(createdPrefix)) return { path: item.text.slice(createdPrefix.length), created: true }

    if (item.text.startsWith(writtenPrefix)) return { path: item.text.slice(writtenPrefix.length), created: false }
  }
}

export function turnReview(copy: Copy, messages: readonly SessionMessageInfo[], revert?: string) {
  const boundary = revert ? messages.findIndex((message) => message.id === revert) : -1
  const visible = boundary === -1 ? messages : messages.slice(0, boundary)
  const start = visible.findLastIndex((message) => message.type === "user" || message.type === "shell")
  const turn = visible.slice(Math.max(start, 0))
  const prompt = turn[0]
  const attached: FileEntry[] = []
  const created = new Map<string, FileEntry>()
  const journal: string[] = []
  const instructions = new Set<string>()
  const uploads = new Set<string>()

  function addFile(path: string, name = getFilename(path)) {
    if (name) created.set(path, { name, path })
  }

  if (prompt?.type === "user") {
    for (const file of prompt.files ?? []) {
      const path = file.source.type === "uri" ? file.source.uri : undefined
      attached.push({ name: file.name || getFilename(path) || copy.t("turnReview.attachment"), path })
    }
  }

  for (const message of turn) {
    if (message.type === "skill") instructions.add(copy.t("turnReview.skill", { name: message.name }))

    if (message.type !== "assistant") continue

    const sources = message.metadata?.instructionSources

    if (Array.isArray(sources)) {
      for (const source of sources.filter(Predicate.isString)) {
        switch (source) {
          case "api/loginom-profile":
            instructions.add(copy.t("turnReview.profileInstructions"))
            break
          case "core/instructions":
            instructions.add(copy.t("turnReview.fileInstructions"))
            break
          default:
            instructions.add(getFilename(source))
        }
      }
    }

    for (const tool of message.content) {
      if (tool.type !== "tool" || tool.name === "todowrite") continue
      const state = tool.state

      if (state.status !== "completed" && state.status !== "error") continue

      if (tool.name.startsWith("loginom_")) {
        const receipt = decodeFacts(state.metadata?.loginom)
        const facts = Option.getOrUndefined(receipt)
        const upload = completedUpload(facts)
        const transfer = upload && `${upload.runtimeId ?? ""}:${upload.operationId}:${upload.destination}`

        if (upload && transfer && !uploads.has(transfer)) {
          uploads.add(transfer)

          journal.push(uploadPhrase(copy, upload))
        }

        if (facts?.state !== "settled" || facts.status !== "SUCCEEDED" || state.status !== "completed") continue

        if (facts.kind === "save") {
          const path = confirmedSavedPackagePath(facts)
          const action = state.input.action_key
          const parameters = Option.getOrUndefined(decodeSaveParameters(state.input.parameters))

          journal.push(path ? loginomStepPhrase(copy, receipt) : copy.t("verified.saveCompleted"))

          if (
            path &&
            (action === "package.save_as" || action === "package.save_checkpoint") &&
            parameters &&
            parameters.conflict_policy !== "replace"
          )
            addFile(path)

          continue
        }

        if (facts.kind !== "upload") journal.push(loginomStepPhrase(copy, receipt))

        const exported = Option.getOrUndefined(decodeExport(state.metadata?.loginom))?.export

        if (exported?.freshnessBasis === "native_absence_check_and_completed_execution")
          addFile(exported.destination, exported.name)

        continue
      }

      if (state.status !== "completed") continue
      const write = tool.name === "write" && !tool.executed ? localWrite(state) : undefined

      if (write?.path) {
        if (write.created) addFile(write.path)
        const key = write.created ? "turnReview.fileCreated" : "turnReview.fileWritten"
        journal.push(copy.t(key, { name: getFilename(write.path) }))

        continue
      }

      if (tool.name === "patch" && !tool.executed) {
        for (const path of Option.getOrElse(decodeCreatedFiles(state.metadata?.createdFiles), () => [])) addFile(path)
      }

      if (tool.name === "package_docs_run" && !tool.executed && state.input.operation === "emit") {
        for (const item of state.content) {
          const output = item.type === "text" ? documentationOutput(item.text) : undefined

          if (output) addFile(output)
        }
      }

      journal.push(copy.t("turnReview.tool", { name: copy.toolTitle(tool) }))
    }
  }

  return {
    plan: sessionTodos(turn),
    attached,
    created: Array.from(created.values()),
    journal,
    instructions: Array.from(instructions).filter(Boolean),
  }
}
