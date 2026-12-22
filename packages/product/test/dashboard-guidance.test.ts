import { expect, test } from "bun:test"

const skill = await Bun.file(new URL("../skills/loginom-dashboard/SKILL.md", import.meta.url)).text()

test("an ordinary chat gets a page with charts, not a request to repeat the question in Studio", () => {
  const start = skill.indexOf("## Обычный чат")
  const rule = skill.slice(start, skill.indexOf("\n## ", start + 1))

  expect(start).toBeGreaterThan(0)
  expect(start).toBeLessThan(skill.indexOf("## Данные"))
  for (const part of ["dashboard_draft", ".html", "графики", "одной фразой", "Не отправляй в Studio вместо страницы"])
    expect(rule).toContain(part)
})
