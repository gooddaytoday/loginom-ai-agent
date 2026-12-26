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

// 26.12.2026: two edits stayed «not checked» because the data had no such case, a third was given up because the approach
// named an XML node the agent has not got, and the person read «Исправил 0 из 3».
test("a case the data lacks is shown on example values, and the result counts, not the tool of the approach", async () => {
  const read = (path: string) => Bun.file(new URL(`../skills/${path}/SKILL.md`, import.meta.url)).text()
  const skill = await read("workflow-refactor")
  expect(skill).toMatch(/Такого случая в данных нет — покажи правило на примере[^\n]*`fixed`[^\n]*проверено на примере/)
  expect(skill).toMatch(/Человек выбрал результат, а не средство[^\n]*`RegExMatchedSubExp`/)
  expect(skill).toMatch(/Для `unchecked` и `failed` передай в `checkedBy` `operation_id` отказа/)
  expect(skill).toContain("«Исправил 1 из 3, ещё 1 без проверки, ваш пакет не тронут»")
  expect(await read("package-review")).toMatch(/Подход называет результат, а не средство[^\n]*Узла «Разбор XML» у агента нет/)
})
