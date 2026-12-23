import { expect, test } from "bun:test"
import type {
  SessionMessageAssistant,
  SessionMessageAssistantTool,
  SessionMessageToolStateError,
} from "@opencode/client/promise"
import { decodeLoginomMetadata } from "../../../loginom-agent/src/loginom-metadata"
import { confirmedExport, isExportRequest, fileSize, turnFilesLine } from "./export-receipt"

function tool(name: string, input: SessionMessageToolStateError["input"]): SessionMessageAssistantTool {
  return {
    id: name,
    type: "tool",
    name,
    time: { created: 1, completed: 2 },
    state: { status: "error", input, error: { type: "tool.error", message: "Failed" } },
  }
}

function assistant(id: string, ...content: SessionMessageAssistantTool[]): SessionMessageAssistant {
  return {
    id,
    type: "assistant",
    time: { created: 1, completed: 2 },
    agent: "build",
    model: { id: "model", providerID: "test" },
    content,
  }
}

test("only an earlier apply classifies an otherwise unknown export resume", () => {
  const operation_id = "sales"
  const apply = tool("loginom_dock_node_apply", { operation_id, finish: "execute", target: { type: "exports.text" } })
  const resume = tool("loginom_dock_node_resume", { operation_id })
  const earlier = assistant("msg_earlier", apply)
  const current = assistant("msg_current", resume)
  const later = assistant("msg_later", apply)

  expect(isExportRequest(resume, current, () => [earlier, current])).toBe(true)
  expect(isExportRequest(resume, current, () => [current, later])).toBe(false)
  expect(isExportRequest(resume, assistant("msg_current", apply, resume), () => [])).toBe(true)
  expect(isExportRequest(resume, assistant("msg_current", resume, apply), () => [])).toBe(false)
})

test("recovers a long destination omitted from the producer's v1 export metadata", () => {
  const destination = "/server/exports/" + Array(9).fill("界".repeat(75)).join("/") + "/отчёт.csv"
  const loginom = decodeLoginomMetadata(
    { v: 1, operationId: "sales", state: "settled", status: "SUCCEEDED" },
    {
      toolCallId: "sales",
      agent: {
        export: {
          artifactId: "artifact-sales",
          verificationId: "sales:export-download",
          destination,
          name: "отчёт.csv",
          bytes: 24,
          sha256: "a".repeat(64),
          node: { documentId: "doc", workflowId: "flow", nodeId: "node-sales" },
        },
      },
    },
  )
  const metadata = { loginom, loginomExportDestination: destination }

  expect(confirmedExport("loginom_dock_node_cancel", "completed", metadata)?.destination).toBe(destination)
  expect(loginom?.export?.destination).toContain("…")
})

test("the line under an answer names only the files that have no card", () => {
  const files = [
    { artifact_id: "a", name: "ux.xlsx" },
    { artifact_id: "b", name: "other.csv" },
  ]

  expect(turnFilesLine({ files: [files[0]!], incomplete: false }, new Set(["a"]), true)).toBeUndefined()
  expect(turnFilesLine({ files, incomplete: false }, new Set(["a"]), true)).toEqual({
    key: "export.turnFiles",
    names: ["other.csv"],
  })
  expect(turnFilesLine({ files, incomplete: true }, new Set(), true)?.key).toBe("export.partialTurnFiles")
  expect(turnFilesLine({ files: [files[0]!], incomplete: true }, new Set(["a"]), true)?.key).toBe(
    "export.incompleteTurnFiles",
  )
  expect(turnFilesLine({ files: [], incomplete: false }, new Set(), true)?.key).toBe("export.noFiles")
  expect(turnFilesLine({ files: [], incomplete: false }, new Set(), false)).toBeUndefined()
  expect(turnFilesLine({ files: [], incomplete: true }, new Set(), false)).toBeUndefined()
})

test("a file size reads in the unit a person expects", () => {
  expect(fileSize(512)).toEqual({ unit: "byte", value: 512 })
  expect(fileSize(4096)).toEqual({ unit: "kilobyte", value: 4 })
  expect(fileSize(1_572_864)).toEqual({ unit: "megabyte", value: 1.5 })
})
