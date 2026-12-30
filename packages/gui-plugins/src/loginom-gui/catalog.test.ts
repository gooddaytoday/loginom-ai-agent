import { expect, test } from "bun:test"
import { readdirSync } from "node:fs"
import { bundledItems, catalogItems, isReady } from "./catalog"
import en from "./i18n/en"
import ru from "./i18n/ru"

const source = new URL("../../../product/skills/", import.meta.url)

test("the installed catalog lists every shipped skill-backed entry", () => {
  const skillNames = readdirSync(source, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)

  expect(bundledItems.map((item) => item.id)).toEqual([
    "loginom-automation",
    "loginom-dashboard",
    "package-review",
    "workflow-refactor",
  ])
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

test("review, dashboard and improve are ready actions for a server package", () => {
  const actions = catalogItems.filter((item) => "packageLabel" in item).filter(isReady)

  expect(actions.map((action) => [action.id, action.packageLabel])).toEqual([
    ["loginom-dashboard", "composerDashboard"],
    ["package-review", "composerReview"],
    ["package-improve", "composerImprove"],
  ])
})

const permissions = {
  "loginom-automation": ["Файлы задания ищи только", "Не обходи отказ рантайма"],
  "loginom-dashboard": ["2. Вызови `dashboard_draft`", "4. Публикуй только", "- Вызывай `dashboard_delete` только"],
  "package-review": ["1. Инспектируй сохранённый пакет"],
  "workflow-refactor": ["2. Работай в видимом браузере", "Не сохраняй и не заменяй"],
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
