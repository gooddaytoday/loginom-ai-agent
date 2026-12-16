import { expect, test } from "bun:test"

// Series 09 A19 №5: the analyst asked «Выполни «Отчёт»» into a new file in the same message; the agent stopped to ask a
// separate text permission, so the export, the save under the requested name and the reopen never ran. The refactor
// skill's В-26 rule guards verification reruns of existing exports; a run the analyst requested is that permission.
test("the refactor skill runs an export the analyst asked to run in the current request without a second question", async () => {
  const skill = await Bun.file(new URL("../skills/workflow-refactor/SKILL.md", import.meta.url)).text()
  expect(skill).toContain("Выгрузку, которую аналитик прямо попросил выполнить в текущей просьбе, выполни без отдельного вопроса: эта просьба и есть разрешение; назови файл.")
  expect(skill).toContain("Не запускай выгрузку молча и не обходи запрос разрешения.")
  expect(new TextEncoder().encode(skill).length).toBeLessThanOrEqual(40000)
})
