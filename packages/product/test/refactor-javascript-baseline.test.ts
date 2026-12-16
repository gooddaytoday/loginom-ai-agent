import { expect, test } from "bun:test"

// Series 08 B17 №5: in a freshly opened working copy the context of an existing JavaScript node was read before any run
// and refused (its ports were not yet materialized); the agent then ran it unchanged. The refactor skill makes that
// unchanged run the node's baseline before the read.
test("the refactor skill runs an existing JavaScript node unchanged before reading its context", async () => {
  const skill = await Bun.file(new URL("../skills/workflow-refactor/SKILL.md", import.meta.url)).text()
  expect(skill).toContain("Для ветви без выгрузок сразу сними базовый результат. Существующий JavaScript-узел в только что открытой рабочей копии сначала выполни без изменений")
  expect(skill).toContain("это его базовый результат и условие чтения `kind:\"context\"`")
  expect(new TextEncoder().encode(skill).length).toBeLessThanOrEqual(40000)
})
