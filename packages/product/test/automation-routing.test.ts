import { expect, test } from "bun:test"
import { readdir } from "node:fs/promises"
import { fileURLToPath } from "node:url"

const root = new URL("../skills/loginom-automation/", import.meta.url)
const skill = await Bun.file(new URL("SKILL.md", root)).text()

test("automation entry stays within 39 KB as the node catalog grows", () => {
  expect(Buffer.byteLength(skill)).toBeLessThanOrEqual(39_000)
  const fileScope = "Файлы задания ищи только в рабочем каталоге и по точным путям из задания."
  expect(skill).toContain(fileScope)
  expect(skill).toContain("В CLI `glob`, `read`, `list` вне рабочего каталога отклоняются и обрывают прогон.")
  expect(skill.indexOf(fileScope)).toBeLessThan(skill.indexOf("Если пользователь явно просит сначала загрузить"))
})

test("row filter routing names its only registered mode without growing its row", () => {
  const row = skill.split("\n").find((line) => line.includes("`transform.filter_data`"))
  // Row-number limits are conditions operands; there is no separate row_number mode to describe (r06 №1).
  expect(row).toContain("conditions")
  expect(row).not.toContain("row_number")
  expect(Buffer.byteLength(row!)).toBeLessThanOrEqual(
    Buffer.byteLength("| Фильтр строк, включая условия из переменных | `transform.filter_data` / conditions | [читать](references/nodes/transform.filter_data.md) |"),
  )
})

test("every installed node handler has one routing row and one bounded reference", async () => {
  // Ask the production registration function, without launching a browser.
  const inventory = Bun.spawnSync([
    process.execPath,
    "--eval",
    `import { createCandidateNodeSupport } from ${JSON.stringify(new URL("../../loginom-runtime/client/lib/node-support.mjs", import.meta.url).href)};
     import { NODE_TYPES } from ${JSON.stringify(new URL("../../loginom-runtime/client/lib/node-contracts.mjs", import.meta.url).href)};
     console.log(JSON.stringify({registered:Object.keys(NODE_TYPES),handlers:[...createCandidateNodeSupport({targetOrigin:"https://app.loginom.ai",targetBuild:"7.4.2"}).nodeApplyHandlers.keys()]}));`,
  ])
  expect(inventory.exitCode, inventory.stderr.toString()).toBe(0)
  const { handlers, registered }: { handlers: string[]; registered: string[] } = JSON.parse(inventory.stdout.toString())
  const references = [...skill.matchAll(/^\|.*\[([^\]]+)\]\((references\/nodes\/([\w.-]+)\.md)\).*\|$/gm)]
  // A recipe uses existing handlers; it does not add a node type or handler.
  const rows = references.filter((row) => row[1] !== "рецепт")
  expect(rows.map((row) => row[3]).toSorted()).toEqual(handlers.toSorted())
  expect((await readdir(new URL("references/nodes/", root))).filter(name => name !== "README.md").toSorted()).toEqual(
    references.map((row) => `${row[3]}.md`).toSorted(),
  )
  for (const row of rows) {
    expect(registered).toContain(row[3])
    expect(row[0]).toContain(`\`${row[3]}\``)
  }
  for (const row of references) {
    const node = Bun.file(new URL(row[2], root))
    expect(await node.exists(), fileURLToPath(new URL(row[2], root))).toBe(true)
    expect(node.size, row[3]).toBeLessThanOrEqual(6_000)
    expect((await node.text()).trim().length).toBeGreaterThan(0)
  }
})

test("node paths are usable beyond the sampled SkillTool resource list", () => {
  expect(skill).toContain("Base directory for this skill")
  expect(skill).toContain("Список ресурсов")
  expect(skill).toContain("буквально")
  expect(skill).toContain("references/nodes/")
})

test('node selection preserves the standard-node restriction', () => {
  expect(skill).toContain('Для операций ниже используй указанные штатные узлы и режимы, без замены Калькулятором или JavaScript')
})

test("final message reports the saved path and requires confirmation of cleanup", () => {
  const finish = skill.slice(skill.indexOf("## Завершение"))
  expect(finish).toContain("После подтверждённого Save сообщи")
  expect(finish).toContain("Пакет «<имя>» сохранён")
  expect(finish).toContain("деньги — с единицей из данных")
  expect(finish).toContain("В Desktop пакет не закрывается и выход из Loginom не выполняется")
  expect(finish).toContain("Инструментов закрытия и выхода нет")
  expect(finish).not.toContain("закрытие и выход выполнит приложение")
  // Export results carry artifact_id/destination, not a download URL.
  expect(finish).toContain("называй по имени, без серверного пути и кода")
})

test("the final report uses results collected before saving", () => {
  const finish = skill.slice(skill.indexOf("## Завершение"))
  expect(finish).toContain("Сопоставь каждый требуемый результат с выполненным узлом и прочитанным выходом")
  expect(finish).toContain("Сообщи результаты и ограничения")
  expect(finish).toContain("Собери значения для отчёта до Save")
  expect(finish).toContain("После Save используй проверенные квитанции и выгрузки")
})

test("node operations run serially in one browser session", () => {
  expect(skill).toMatch(/Дождись итогового статуса\s+через `loginom_dock_node_wait`/)
  expect(skill).toContain("даже если узлы независимы")
})

test("skill markdown links resolve inside the skill, as the bundled manifest requires", async () => {
  // Same link pattern as verifyBundledSkills: an example like [x](/path) escapes the skill.
  for (const name of ["SKILL.md", ...(await readdir(new URL("references/", root), { recursive: true }))
    .filter((file) => file.endsWith(".md")).map((file) => "references/" + file)]) {
    const text = await Bun.file(new URL(name, root)).text()
    for (const link of text.matchAll(/\[[^\]]*\]\((?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\)/g)) {
      const target = link[1] ?? link[2]
      if (/^(?:https?:|viking:|mailto:|#)/i.test(target)) continue
      expect(target.startsWith("/"), name + ": " + target).toBe(false)
    }
  }
})
