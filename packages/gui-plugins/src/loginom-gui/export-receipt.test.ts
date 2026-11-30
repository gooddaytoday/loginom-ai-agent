import { expect, test } from "bun:test"
import type {
  SessionMessageAssistant,
  SessionMessageAssistantTool,
  SessionMessageToolStateError,
} from "@opencode/client/promise"
import { isExportRequest } from "./export-receipt"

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
