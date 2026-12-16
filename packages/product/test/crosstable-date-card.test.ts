import { expect, test } from "bun:test"

// Series 07 A04: the CrossTable column was a month from transform.date_time (integer, «Непрерывный»), so the request was
// refused with the reform_columns route. The card names that step before the call.
test("the CrossTable card makes a date part from transform.date_time discrete before it becomes a column", async () => {
  const card = await Bun.file(new URL("../skills/loginom-automation/references/nodes/transform.cross_table.md", import.meta.url)).text()
  expect(card).toContain("Колонки — дискретные")
  const text = card.replace(/\s+/g, " ")
  expect(text).toContain("Колонки — дискретные (часть даты из transform.date_time — через transform.reform_columns, data_kind:\"Дискретный\")")
  expect(new TextEncoder().encode(card).length).toBeLessThanOrEqual(6000)
})
