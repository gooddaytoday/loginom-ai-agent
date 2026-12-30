import { expect, test } from "bun:test"

const read = (path: string) => Bun.file(new URL(`../skills/${path}`, import.meta.url)).text()

// The owner, 26.12.2026: «порог не нужен, нужно просто выносить в подмодели логические блоки». A skill cannot open the files of
// another one, so the rule stands in three places and has to stay one rule.
test("building, reviewing and fixing share one rule of a logical block, without a number of nodes", async () => {
  const texts = await Promise.all(
    ["loginom-automation/references/blocks.md", "package-review/SKILL.md", "workflow-refactor/SKILL.md"].map(read),
  )
  const rules = texts.map((text) => /\*\*Логический блок\*\* — .*?остаются на схеме\./.exec(text)?.[0])
  expect(rules[0]).toContain("Размер схемы не важен")
  expect(new Set(rules).size).toBe(1)
  for (const text of texts) expect(text).not.toMatch(/от \d+ узлов/)
})

test("a scenario built from scratch ends with blocks before exports and Save, a step-by-step one does not", async () => {
  const skill = await read("loginom-automation/SKILL.md")
  expect(skill).toMatch(/до выгрузок и Save, собери схему любого размера в \[логические блоки\]\(references\/blocks\.md\)[^\n]*в пошаговой сборке — по просьбе/)
  const blocks = await read("loginom-automation/references/blocks.md")
  expect(Buffer.byteLength(blocks)).toBeLessThanOrEqual(3_500)
  expect(blocks.indexOf("Подписи узлам дай раньше")).toBeGreaterThan(0)
  expect(blocks).toMatch(/При `allowed:false` или просьбе считать один раз не выполняй/)
  // Two runs of 27.12.2026 left 57 elements outside after «4 подмодели»: what a long scheme should come to is said here.
  expect(blocks).toMatch(/крупны[^\n]*по смыслу работы[^\n]*десять–пятнадцать элементов[^\n]*слева направо/)
  expect(blocks).toMatch(/сначала итог[^\n]*в конце[^\n]*остались снаружи — сколько их и почему/)
  expect(blocks).toMatch(/при правке готового сценария — по просьбе или напоминанию приложения/)
  // An export below a block sends the requests of that block again, so with them the export comes first.
  expect(blocks).toMatch(/запрос, база или программа — сначала выгрузи, потом собери блоки и не пересчитывай/)
})

test("finished nodes are moved into a submodel, never promised to be rebuilt", async () => {
  for (const path of ["package-review/SKILL.md", "workflow-refactor/SKILL.md", "workflow-refactor/references/patterns.md"])
    expect(await read(path)).not.toMatch(/соберёт внутри неё заново|не перенесёт/)
  // «Вынеси узлы из подмодели» once met the answer that only the collapse exists, and deleting takes the nodes along.
  for (const file of ["loginom-automation/SKILL.md", "loginom-automation/references/blocks.md", "loginom-automation/references/nodes/control.supernode.md", "workflow-refactor/SKILL.md"])
    expect(await read(file)).toContain("`loginom_dock_node_ungroup`")
  expect(await read("loginom-automation/references/nodes/control.supernode.md")).not.toContain("разворачивание")
  expect(await read("workflow-refactor/references/patterns.md")).toContain("`loginom_dock_node_group`")
  expect(await read("loginom-automation/references/nodes/control.supernode.md")).toMatch(/^# Подмодель\n\nГотовые узлы собирает `loginom_dock_node_group`/)
})

test("the refactor skill names nodes first, collapses blocks last and calculates at most once", async () => {
  const skill = await read("workflow-refactor/SKILL.md")
  const names = skill.indexOf("Пункт `tidy-scheme`"), blocks = skill.indexOf("Пункт `group-blocks`")
  expect(names).toBeGreaterThan(0)
  expect(blocks).toBeGreaterThan(names)
  expect(skill.indexOf("loginom_package_fix_report", blocks)).toBeGreaterThan(blocks)
  expect(skill.slice(blocks)).toMatch(/После последнего блока один раз выполни узлы из `recalculation\.results`/)
  // «The same result» is said only when there was something to compare with.
  expect(skill.slice(blocks)).toMatch(/итог тот же: 8 строк\.» — только если те же строки прочитаны до сборки/)
  expect(skill).toMatch(/общая \(«сделай понятнее», «приведи в порядок»\)[^\n]*узкая \(«поменяй порог»[^\n]*ровно названное/)
})
