import { expect, test } from "bun:test"
import { dockToolResult } from "../src/dock"
import { manualEditNotice } from "../src/manual-edits"

const rename = { kind: "node_renamed" as const, guid: "import", from: "Импорт", to: "Продажи" }
const manualEdits = { edits: [rename], omitted: 0 }
const verificationStale = true
const notice = "Учёл ваши правки в Loginom: переименовали «Импорт» → «Продажи»."
const content = [{ type: "text", text: "Результат Loginom" }]

test("manual edits keep the model notice concise", () => {
  const removeLink = {
    kind: "link_removed" as const,
    link: { source: "import", output: "out", target: "group", input: "in" },
    sourceLabel: "Импорт",
    targetLabel: "Группировка",
  }
  const changes = { edits: [rename, removeLink], omitted: 0 }
  expect(manualEditNotice(changes)).toBe(
    "Учёл ваши правки в Loginom: переименовали «Импорт» → «Продажи», удалили связь «Импорт» → «Группировка».",
  )
  const edits = Array.from({ length: 20 }, () => ({ ...rename, to: "a\nb".repeat(30) }))
  const bounded = manualEditNotice({ edits, omitted: 10 })
  expect(bounded?.length).toBeLessThan(320)
  expect(bounded).not.toContain("\n")
  expect(bounded).toEndWith("ещё 27.")
  expect(manualEditNotice({ edits: [], omitted: 0 })).toBeUndefined()
})

test("Dock merges manual edits with the runtime operation and keeps projected artifact files", async () => {
  const loginom = {
    v: 1, operationId: "real-operation", state: "settled",
    node: { guid: "import", type: "imports.text", label: "Продажи" },
  }
  const outputFiles = [{ name: "report.csv" }]
  const result = await dockToolResult({ content, _meta: { loginom, outputFiles } }, 4, {
    toolCallId: "not-an-operation", host: { manualEdits, verificationStale },
  })
  expect(result).toEqual({
    content: notice + "\n\nРезультат Loginom",
    metadata: { generation: 4, loginom: { ...loginom, manualEdits, verificationStale }, outputFiles },
  })
})

test.each(["structured", "text-only"])(
  "Dock uses the real %s receipt identity without a runtime feed",
  async (delivery) => {
    const receipt = { operation_id: "real-operation", status: "SUCCEEDED" }
    const reply = delivery === "structured"
      ? { content, structuredContent: receipt }
      : { content: [{ type: "text", text: JSON.stringify(receipt) }] }
    const result = await dockToolResult(reply, 4, {
      toolCallId: "not-an-operation", host: { manualEdits, verificationStale },
    })
    expect(result).toEqual({
      content: notice + "\n\n" + reply.content[0].text,
      metadata: {
        generation: 4, loginom: { v: 1, operationId: "real-operation", state: "settled", manualEdits, verificationStale },
      },
    })
  },
)

test("without an operation ID, Dock gives the model notice but does not attach edits to a tool call ID", async () => {
  const host = { manualEdits, verificationStale }
  const agentCopy = { originalPath: "/original.lgp", path: "/copy.lgp" }
  const result = await dockToolResult({ content }, 4, { toolCallId: "tool-call", host, agent: { agentCopy } })
  expect(result).toEqual({
    content: notice + "\n\nРезультат Loginom",
    metadata: { generation: 4, loginom: { v: 1, operationId: "tool-call", state: "settled", agentCopy } },
  })
  const alone = await dockToolResult({ content }, 4, { toolCallId: "tool-call", host })
  expect(alone.metadata).toEqual({ generation: 4 })
})
