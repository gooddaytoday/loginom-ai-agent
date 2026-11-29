import { expect, test } from "bun:test"
import { dockToolResult } from "../src/dock"
import { manualEditNotice } from "../src/manual-edits"

test("manual edits invalidate prior verification and keep the model notice concise", async () => {
  const rename = { kind: "node_renamed" as const, guid: "import", from: "Импорт", to: "Продажи" }
  const removeLink = {
    kind: "link_removed" as const,
    link: { source: "import", output: "out", target: "group", input: "in" },
    sourceLabel: "Импорт",
    targetLabel: "Группировка",
  }
  const manualEdits = { edits: [rename, removeLink], omitted: 0 }
  const host = { manualEdits, verificationStale: true }
  expect(
    await dockToolResult({ content: [{ type: "text", text: "Запуск завершён." }] }, 4, { toolCallId: "call", host }),
  ).toEqual({
    content:
      "Учёл ваши правки в Loginom: переименовали «Импорт» → «Продажи», удалили связь «Импорт» → «Группировка».\n\nЗапуск завершён.",
    metadata: { generation: 4, loginom: { v: 1, operationId: "call", state: "settled", ...host } },
  })
  const edits = Array.from({ length: 20 }, () => ({ ...rename, to: "a\nb".repeat(1000) }))
  const notice = manualEditNotice(edits)
  expect(notice?.length).toBeLessThan(320)
  expect(notice).not.toContain("\n")
  expect(notice).toEndWith("ещё 17.")
  expect(manualEditNotice([])).toBeUndefined()
})
