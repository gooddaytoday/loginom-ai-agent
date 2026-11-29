import { expect, test } from "bun:test"
import { manualEditNotice } from "../src/manual-edits"

test("manual edits invalidate prior verification and keep the model notice concise", () => {
  const rename = { kind: "node_renamed" as const, guid: "import", from: "Импорт", to: "Продажи" }
  const removeLink = {
    kind: "link_removed" as const,
    link: { source: "import", output: "out", target: "group", input: "in" },
    sourceLabel: "Импорт",
    targetLabel: "Группировка",
  }
  expect(manualEditNotice({ manualEdits: { edits: [rename, removeLink], omitted: 0 } })).toBe(
    "Учёл ваши правки в Loginom: переименовали «Импорт» → «Продажи», удалили связь «Импорт» → «Группировка».",
  )
  const edits = Array.from({ length: 20 }, () => ({ ...rename, to: "a\nb".repeat(1000) }))
  const notice = manualEditNotice({ manualEdits: { edits, omitted: 2 } })
  expect(notice?.length).toBeLessThan(320)
  expect(notice).not.toContain("\n")
  expect(notice).toEndWith("ещё 19.")
  expect(manualEditNotice({ manualEdits: { edits: [], omitted: 0 } })).toBeUndefined()
})
