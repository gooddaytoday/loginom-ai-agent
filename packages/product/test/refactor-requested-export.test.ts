import { expect, test } from "bun:test"

// Series 09 A19 №5: the analyst asked «Выполни «Отчёт»» into a new file in the same message; the agent stopped to ask a
// separate text permission, so the export, the save under the requested name and the reopen never ran. A run the analyst
// requested is that permission.
test("the refactor skill runs an export the analyst asked to run in the current request without a second question", async () => {
  const skill = await Bun.file(new URL("../skills/workflow-refactor/SKILL.md", import.meta.url)).text()
  expect(skill).toContain("Выгрузку, которую аналитик прямо попросил выполнить в текущей просьбе, выполни без отдельного вопроса: эта просьба и есть разрешение; назови файл.")
  expect(new TextEncoder().encode(skill).length).toBeLessThanOrEqual(40000)
})

// The application asks once about each export before the run that sets it off, so a question in the chat is a second one.
test("the refactor skill leaves the question about exports to the application and keeps to a refusal", async () => {
  const read = (path: string) => Bun.file(new URL(`../skills/workflow-refactor/${path}`, import.meta.url)).text()
  const skill = await read("SKILL.md")
  expect(skill).toMatch(/О выгрузках в чате не спрашивай[^\n]*приложение само спросит/)
  // An export node run as a step of its own is covered by the setting, which may ask nothing.
  expect(skill).toContain("а вместо узла выгрузки — узел перед ним")
  expect(skill).toMatch(/Отказ не обходи: [^\n]*проверить не удалось/)
  expect(skill + (await read("references/patterns.md"))).not.toMatch(/В-26|получи отдельное разрешение|запроси отдельное разрешение/)
  // A source that has not run shows a part of its fields, and a step that would not run it is refused.
  expect(skill).toMatch(/только что открытой копии[^\n]*`finish: "execute"`/)
})
