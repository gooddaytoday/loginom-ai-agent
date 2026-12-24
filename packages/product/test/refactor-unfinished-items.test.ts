import { expect, test } from "bun:test"

// 23.12.2026: the agent dropped an item after a released step although the tool named the next operation, and left a
// finished change uncounted because the borders the item asked about were never read.
test("an unfinished item is continued, checked on its own case and returned to before the summary", async () => {
  const skill = await Bun.file(new URL("../skills/workflow-refactor/SKILL.md", import.meta.url)).text()
  expect(skill).toMatch(/Сорвавшийся шаг — ещё не отказ от пункта[^\n]*`next_step`/)
  expect(skill).not.toContain("операция снята")
  expect(skill).toMatch(/частный случай[^\n]*прочитай строки у границы/)
  expect(skill).toContain("Перед сохранением вернись к каждому незачтённому пункту один раз")
  expect(skill).toContain("не прекращай весь список из-за одного пункта")
})
