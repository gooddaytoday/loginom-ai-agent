import { expect, test } from "bun:test"
import type {
  SessionMessageAssistant,
  SessionMessageAssistantTool,
  SessionMessageToolStateError,
} from "@opencode/client/promise"
import { dockToolResult } from "../../../loginom-agent/src/dock"
import { confirmedExport, isExportRequest } from "./export-receipt"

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

test("recovers a long destination from the producer's confirmed export metadata", async () => {
  const destination = "/server/exports/" + Array(9).fill("界".repeat(75)).join("/") + "/отчёт.csv"
  const { metadata } = await dockToolResult(
    {
      content: [{ type: "text", text: "Export confirmed" }],
      _meta: { loginom: { v: 1, operationId: "sales", state: "settled", status: "SUCCEEDED" } },
    },
    1,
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

  expect(confirmedExport("loginom_dock_node_cancel", "completed", metadata)?.destination).toBe(destination)
  expect(metadata?.loginom).toMatchObject({
    v: 1,
    operationId: "sales",
    state: "settled",
    status: "SUCCEEDED",
    export: { destination: expect.stringContaining("…") },
    omitted: { "export.destination": expect.any(Number) },
  })
})
