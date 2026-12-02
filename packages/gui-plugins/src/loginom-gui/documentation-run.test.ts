import { expect, test } from "bun:test"
import type { SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"
import { historyResult, type Run } from "./documentation-run"

const run: Run = {
  server: "local",
  sessionID: "ses_documentation",
  directory: "/work",
  filename: "input.lgp",
  formats: ["pdf", "docx"],
}

const pdf = "/work/input — описание.pdf"

const word = "/work/input — описание.docx"

function emit(format: "pdf" | "docx", output: string, executed?: boolean) {
  const tool = {
    type: "tool",
    id: format,
    name: "package_docs_run",
    time: { created: 1, ran: 1, completed: 2 },
    state: {
      status: "completed",
      input: { operation: "emit", format },
      content: [{ type: "text", text: JSON.stringify({ output }) }],
    },
  } satisfies SessionMessageAssistantTool

  return executed === undefined ? tool : { ...tool, executed }
}

function completedRun(...content: SessionMessageAssistantTool[]): SessionMessageInfo[] {
  return [
    {
      id: "msg_documentation",
      type: "assistant",
      agent: "build",
      model: { id: "test-model", providerID: "test" },
      time: { created: 1, completed: 2 },
      content,
    },
    { id: "msg_idle", type: "idle", time: { created: 2 }, outcome: "succeeded" },
  ]
}

test.each([
  { history: "current history", executed: false },
  { history: "older history without an execution flag", executed: undefined },
])("confirms both reports from local receipts in $history", ({ executed }) => {
  const result = historyResult(run, completedRun(emit("pdf", pdf, executed), emit("docx", word, executed)))

  expect(result.outcome).toBe("ready")
  expect(result.files).toEqual(new Map([["pdf", pdf], ["docx", word]]))
})

test.each([
  { reason: "a provider result", receipt: emit("docx", word, true) },
  { reason: "a different output path", receipt: emit("docx", "/other/input — описание.docx", false) },
])("leaves Word unconfirmed when the receipt shows $reason", ({ receipt }) => {
  const result = historyResult(run, completedRun(emit("pdf", pdf, false), receipt))

  expect(result.outcome).toBe("unconfirmed")
  expect(result.files).toEqual(new Map([["pdf", pdf]]))
})
