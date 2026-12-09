import { expect, test } from "bun:test"
import { readdirSync } from "node:fs"
import { bundledItems, catalogItems } from "./catalog"
import en from "./i18n/en"
import ru from "./i18n/ru"

const source = new URL("../../../product/skills/", import.meta.url)

test("the installed catalog lists every shipped skill-backed entry", () => {
  const skillNames = readdirSync(source, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)

  expect(bundledItems.map((item) => item.id)).toEqual(["loginom-automation", "loginom-dashboard"])
  expect(skillNames.sort()).toEqual(bundledItems.map((item) => item.id).sort())
})

test("the catalog keeps the standalone improvement action and the upcoming entries", () => {
  expect(catalogItems.filter((item) => !item.installed).map((item) => [item.id, item.readiness])).toEqual([
    ["package-improve", "ready"],
    ["regression-studio", "soon"],
    ["scenario-tournament", "soon"],
    ["migration-bridge", "soon"],
    ["data-enrichment", "soon"],
  ])
})

const permissions = {
  "loginom-automation": ["Файлы задания ищи только", "Не обходи отказ рантайма"],
  "loginom-dashboard": ["2. Вызови `dashboard_draft`", "4. Публикуй только", "- Вызывай `dashboard_delete` только"],
} satisfies Record<(typeof bundledItems)[number]["id"], string[]>

// Review source and display together when a skill's capabilities, limits or requirements change.
for (const { id } of bundledItems) {
  test(`${id}: catalog permissions and compatibility against the shipped skill`, async () => {
    const markdown = await Bun.file(new URL(`${id}/SKILL.md`, source)).text()
    const [, frontmatter, ...body] = markdown.split(/^---$/m)

    expect(frontmatter).toContain("compatibility")

    const lines = body.join("---").split("\n")
    const rules = permissions[id].map((prefix) => lines.find((line) => line.startsWith(prefix)))
    expect(rules).not.toContain(undefined)

    const copy = (locale: typeof en | typeof ru) => ({
      can: locale[`catalog.item.${id}.can`],
      cannot: locale[`catalog.item.${id}.cannot`],
      compatibility: locale[`catalog.item.${id}.compatibility`],
    })

    expect({ frontmatter: frontmatter.trim().split("\n"), rules, en: copy(en), ru: copy(ru) }).toMatchSnapshot()
  })
}
