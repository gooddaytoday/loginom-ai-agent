import { expect, test } from "bun:test"

const read = (path: string) => Bun.file(new URL(`../skills/loginom-automation/${path}`, import.meta.url)).text()
const skill = await read("SKILL.md")
const workflow = await read("references/workflow.md")
const excel = await read("references/nodes/imports.excel.md")
const boundaries = workflow.split("\n## Границы действий\n")[1] ?? ""

// Bughunt bh-a11/bh-a05/bh-a09, #1251: after refusals the agent read product logs and sources,
// computed totals in local Python, converted data without consent, and created a doomed 70-column Import.
test("entry keeps the action boundaries visible before any reference is read", () => {
  const entry = skill.split("\n## ")[0]
  expect(entry).toContain("Считай и сверяй итоги в Loginom")
  expect(entry).toContain("`loginom_file_profile` проверяет допуск файла к загрузке")
  // Owner decision 25.12.2026: a refusal is no reason to stop; only what would harm the package or send data outside is.
  expect(entry).toContain("его `next_step`/recovery, затем другой штатный способ и остальные пункты; блокер — в итоге")
  expect(entry).toContain("Не читай\nжурналы, diagnostics и исходники продукта")
  expect(entry).toMatch(
    /Если запрошенному импорту нужна\s+штатная выборка `loginom_file_sample`, создай и доставь её без отдельного вопроса\s+в чате/,
  )
  expect(entry).toMatch(/Соблюдай разрешения инструментов и ограничения запроса/)
  expect(entry).toMatch(/Прочие\s+производные файлы и конвертация — с согласия/)
  expect(entry).toContain("[границы](references/workflow.md#границы-действий)")
  // The 39 000 B internal limit leaves headroom under the owner's 40 000 B budget.
  expect(Buffer.byteLength(skill)).toBeLessThanOrEqual(39_000)
})

test("workflow reference defines Loginom-only results, standard recovery and consent", () => {
  expect(boundaries).not.toBe("")
  expect(boundaries).toContain("Результаты считает Loginom")
  expect(boundaries).toContain("Не считай и не сверяй итоги локальным Python/bash/awk")
  expect(boundaries).toContain("не через\nopenpyxl/pandas/csv")
  expect(boundaries).toMatch(/USER_RESPONSE_BUDGET[\s\S]*?только штатно[\s\S]*?next_step[\s\S]*?recovery_options/)
  expect(boundaries).toContain("сделай остальное, что от этого шага не зависит, а в итоге назови блокер")
  for (const internal of ["журналы", "`diagnostics/`", "`events.jsonl`", "исходники или бинарник установленного CLI"])
    expect(boundaries).toContain(internal)
  expect(boundaries).toContain("Читать можно только\nсправку этого skill")
  expect(boundaries).toContain("не из журналов")
  expect(boundaries).toMatch(
    /Если запрошенному импорту нужна штатная выборка, создай её через\s+`loginom_file_sample`, зарегистрируй и доставь без отдельного вопроса в чате/,
  )
  expect(boundaries).toMatch(/соблюдая разрешения инструментов и ограничения запроса/)
  expect(boundaries).toMatch(/Конвертацию \(XLSX→CSV, SQLite, разбиение листа\s+или файла, свой конвертер\)/)
  expect(boundaries).toMatch(/другие копии данных и загрузку других производных\s+файлов в Loginom/)
  expect(boundaries).toContain("только с явного согласия\nпользователя")
  expect(boundaries).toMatch(/64 столбца[\s\S]*?до `loginom_dock_node_apply`[\s\S]*?Не\nсоздавай пустой или неполный импорт/)
})

test("Excel card reports the 64-column limit before creating the Import", () => {
  expect(excel).toContain("«Excel runtime supports 1–64 columns»")
  expect(excel).toContain("до `node_apply`: Import не создавай, книгу без согласия не конвертируй")
  expect(excel).toContain("запрошенный пакет сохрани без этого узла")
  expect(Buffer.byteLength(excel)).toBeLessThanOrEqual(12_000)
})

// #1290/#1291, bughunt bh-b04/bh-a10/s1 (0.4.1): the agent waited with shell `sleep` (530–705 s per run),
// unzipped an attached .lgp to read its XML and read or created files outside the working directory.
test("workflow reference allows waiting only through Loginom tools and keeps files inside the task", () => {
  expect(boundaries).toMatch(/Ожидай только `loginom_dock_node_wait`[\s\S]*?60 с[\s\S]*?тем же `operation_id`/)
  expect(boundaries).toContain("`loginom_dock_operation_inspect`")
  expect(boundaries).toContain("shell `sleep`")
  expect(boundaries).toMatch(/Приложенный `\.lgp` открывай `loginom_dock_prepare`[\s\S]*?не распаковывай/)
  expect(boundaries).toMatch(/вне рабочего каталога и вложений[\s\S]*?не читай и не создавай/)
  expect(boundaries).toContain("справку этого skill")
})

test("description asks to activate the skill for each scenario request, not for Help", () => {
  const description = skill
    .split("\n---\n")[0]
    .split(/\ndescription: >-\n/)[1]
    ?.split(/\n[a-z]+:/)[0]
    .replace(/\s+/g, " ")
  expect(description).toBeDefined()
  expect(description).toContain("Каждый запрос о сценарии или пакете Loginom начинай с активации этого skill")
  expect(description).toContain("разрешение действует только на текущий запрос")
  expect(description).toContain("Обычные справочные вопросы используют Help без этого skill")
  expect(description!.length).toBeLessThanOrEqual(1024)
  expect(skill).toContain("`existing_workflow` — только со ссылкой, выданной этим runtime, не из истории чата.")
})
