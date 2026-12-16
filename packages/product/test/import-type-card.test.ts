import { expect, test } from "bun:test"

const nodes = new URL("../skills/loginom-automation/references/nodes/", import.meta.url)
const read = (name: string) => Bun.file(new URL(name, nodes)).text()
const bytes = (text: string) => new TextEncoder().encode(text).length

// Series 07 B05 №7: the import type of a field was changed after nodes below already used it, and each of them was then
// refused (the saved field lost its source) and replaced one by one. The cards ask for the type before those nodes.
test("the text import card asks to type a used field before the nodes below, or replace them", async () => {
  const card = await read("imports.text.md")
  expect(card).toContain("Rename/type: SAME Import's `settings.columns`, no Reform; type before nodes below use a field, else replace them.")
  expect(bytes(card)).toBeLessThanOrEqual(6000)
})

test("the linear regression card sets a Real response in the import before the nodes below", async () => {
  const card = await read("datamining.lin_regression.md")
  expect(card).toContain("Real — дробные поля и Y: целому Y Loginom не даёт роль «Выходное»")
  expect(card).toContain("тип Y задай в импорте до узлов ниже")
  expect(card).toContain("`read.variable_ports:[0]` (физический порт 2)")
  expect(bytes(card)).toBeLessThanOrEqual(6000)
})
