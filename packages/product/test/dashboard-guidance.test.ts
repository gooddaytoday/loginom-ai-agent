import { expect, test } from "bun:test"

const skill = await Bun.file(new URL("../skills/loginom-dashboard/SKILL.md", import.meta.url)).text()
const section = (title: string) => {
  const start = skill.indexOf(`## ${title}\n`)
  expect(start).toBeGreaterThan(0)
  return skill.slice(start, skill.indexOf("\n## ", start + 1))
}

test("an ordinary chat gets a page from the tool, by a request that is already complete", () => {
  const rule = section("Обычный чат")
  // The page comes from the tool; its result node and its rows come from Loginom.
  for (const part of [
    "`dashboard_page`",
    "`finalNodes`",
    "`loginom-automation`",
    "`sample_complete: true`",
    "`variables.from_table`",
  ])
    expect(rule).toContain(part)
  expect(rule).toContain("выбери сам")
  // Hand-written pages asked for a permission each time and showed numbers the model typed.
  expect(rule).not.toMatch(/SVG|впиши|Запиши в рабочий каталог/)
})

test("a package is calculated on a copy that is not saved, and the answer says the original is unchanged", () => {
  const rule = section("Обычный чат")
  expect(rule).toContain("`copy_for_edit: true`")
  expect(rule).toContain('`finish: "execute"`')
  expect(rule).toContain("Копию не сохраняй")
  expect(rule).toContain("Исходный пакет не изменён")
})

test("Loginom Studio is only for the dashboard folder", () => {
  expect(section("Обычный чат")).not.toContain("Studio")
  const description = skill.slice(0, skill.indexOf("\n---", 4))
  expect(description).not.toContain("Studio")
  for (const request of ["построй дашборд", "по этому результату", "графиками"]) expect(description).toContain(request)
  expect(skill.indexOf("## Обычный чат")).toBeLessThan(skill.indexOf("## Данные"))
  expect(section("Работа")).toContain("`dashboard_draft`")
})

test("the final node is found by its guid and output, and the copy is named and used again", () => {
  const rule = section("Обычный чат")
  for (const part of ["`guid`", "`port`", "`module`", "`submodel`", "`agent_copy.path`", "«Проверка: …»"])
    expect(rule).toContain(part)
  // One conversation needs one copy of a package.
  expect(rule).toContain("Копия этого пакета в разговоре уже есть")
  // Rows of a node that ran again are old.
  expect(rule).toContain("пока узел не посчитан заново")
})

test("the person reads one word for a dashboard", () => {
  const quotes = skill.split("\n").filter((line) => line.trimStart().startsWith(">"))
  expect(quotes.join("\n")).not.toMatch(/dashboard/i)
})
