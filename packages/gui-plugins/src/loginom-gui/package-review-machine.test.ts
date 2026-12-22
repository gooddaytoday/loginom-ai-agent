import { expect, test } from "bun:test"
import {
  packageReviewPlanMarker,
  readPackageReviewPlan,
  type PackageReviewReport,
} from "@loginom-ai-agent/loginom-agent/package-review"
import {
  addCustomItem,
  buildReviewSubmission,
  canSubmitSelection,
  clearAllSelections,
  findSubmittedPlan,
  formatReviewSubmission,
  getFindingSelection,
  initialReviewSelectionState,
  isCustomFindingSelection,
  removeCustomItem,
  reviewHeadline,
  selectAllFindings,
  selectErrorFindings,
  selectedCount,
  setExecutionMode,
  setFindingApproach,
  setFindingNote,
  toggleFinding,
  updateCustomItem,
} from "./package-review-machine"

const error = {
  id: "input",
  category: "error",
  severity: "high",
  title: "Не проверяется наличие файла",
  evidence: "Импорт напрямую читает sales.csv.",
  nodes: [{ label: "Продажи", module: "Импорт" }],
  approaches: [
    { id: "skip", label: "Пропустить отсутствующий файл", description: "Пропустить импорт и вывести предупреждение." },
    { id: "check", label: "Проверить файл", description: "Добавить проверку перед импортом.", recommended: true },
  ],
} satisfies PackageReviewReport["findings"][number]

const structure = {
  id: "filters",
  category: "structure",
  severity: "medium",
  title: "Фильтры дублируются",
  evidence: "Две ветки повторяют одно условие.",
  nodes: [],
  approaches: [{ id: "merge", label: "Объединить фильтры", description: "Перенести фильтр до разветвления." }],
} satisfies PackageReviewReport["findings"][number]

const readability = {
  id: "name",
  category: "readability",
  severity: "low",
  title: "Узел14 не описывает результат",
  evidence: "Имя состоит из общего названия и номера.",
  nodes: [{ label: "Узел14" }],
  approaches: [{ id: "rename", label: "Переименовать узел", description: "Указать, что рассчитывает узел." }],
} satisfies PackageReviewReport["findings"][number]

const report = {
  version: 1,
  packagePath: "/user/Отчёты/Продажи.lgp",
  packageName: "Продажи.lgp",
  summary: "Проверены источники и ветки обработки продаж.",
  inspectedIn: "headless-browser",
  exportsPresent: [{ label: "Выгрузка в хранилище" }],
  findings: [error, structure, readability],
} satisfies PackageReviewReport

// Owner decision base-skills-set: «Исправить» is one button. Fixes and decisions start with their recommended
// approach, notes are never selectable, and all selected items run in a row.
const decision = {
  id: "period",
  category: "error",
  kind: "decision",
  severity: "high",
  title: "Граница периода",
  evidence: "Фильтр отбирает даты до 31.10 включительно без времени.",
  nodes: [{ label: "Фильтр по дате" }],
  approaches: [
    { id: "days", label: "Полные дни", description: "Включить 31.10 целиком.", recommended: true },
    { id: "keep", label: "Оставить как есть", description: "Не менять фильтр." },
  ],
} satisfies PackageReviewReport["findings"][number]

const note = {
  id: "source",
  category: "error",
  kind: "note",
  severity: "medium",
  title: "Источник лежит в чужой папке",
  evidence: "Импорт читает /agent4/продажи.csv.",
  nodes: [{ label: "CSV продаж" }],
  approaches: [],
} satisfies PackageReviewReport["findings"][number]

const kinds = { ...report, findings: [error, decision, note] } satisfies PackageReviewReport

test("a new report selects its fixes and decisions with recommended approaches, never notes, and runs in a row", () => {
  const state = initialReviewSelectionState(kinds)

  expect(state.selected).toEqual({ [error.id]: { approachId: "check", note: "" }, [decision.id]: { approachId: "days", note: "" } })
  expect(state.mode).toBe("batch")
  expect(canSubmitSelection(state)).toBe(true)
  expect(toggleFinding(state, note)).toEqual(state)
  expect(Object.keys(selectAllFindings(clearAllSelections(state), kinds).selected)).toEqual([error.id, decision.id])
  expect(initialReviewSelectionState()).toEqual({ selected: {}, customItems: [], mode: "batch", submission: { kind: "idle" } })
})

test("the plan states the analyst's decisions and that the card choices are consent", () => {
  const { prompt } = buildReviewSubmission(kinds, "msg_review", setFindingApproach(initialReviewSelectionState(kinds), decision.id, "keep"))

  expect(prompt).toContain("Режим «Все выбранные подряд»")
  expect(prompt).toContain("Подход: Проверить файл")
  expect(prompt).toContain("Решение аналитика: Оставить как есть")
  expect(prompt).toContain("не переспрашивай")
  expect(prompt).not.toContain(note.title)
})

test("toggle uses a recommended approach, then the first approach, then custom", () => {
  const initial = initialReviewSelectionState()
  const pickedError = toggleFinding(initial, error)
  const pickedStructure = toggleFinding(pickedError, structure)
  const pickedCustom = toggleFinding(pickedStructure, { ...readability, approaches: [] })

  expect(pickedCustom.selected).toEqual({
    input: { approachId: "check", note: "" },
    filters: { approachId: "merge", note: "" },
    name: { approachId: "custom", note: "" },
  })
  expect(toggleFinding(pickedStructure, error).selected).toEqual({ filters: { approachId: "merge", note: "" } })
  expect(pickedError.selected).toEqual({ input: { approachId: "check", note: "" } })
  expect(initial.selected).toEqual({})
})

test("finding IDs are looked up as own keys", () => {
  const finding = { ...error, id: "__proto__" }
  const initial = initialReviewSelectionState()
  const state = selectAllFindings(initial, { ...report, findings: [finding] })

  expect(getFindingSelection(initial, finding.id)).toBeUndefined()
  expect(getFindingSelection(state, finding.id)).toEqual({ approachId: "check", note: "" })
  expect(getFindingSelection(toggleFinding(state, finding), finding.id)).toBeUndefined()
})

test("approach and note edits apply only to selected findings and retain each other", () => {
  const initial = initialReviewSelectionState()
  expect(setFindingApproach(initial, error.id, "skip")).toBe(initial)
  expect(setFindingNote(initial, error.id, "сохранить предупреждение")).toBe(initial)

  const selected = toggleFinding(initial, error)
  const annotated = setFindingNote(selected, error.id, "сохранить предупреждение")
  const custom = setFindingApproach(annotated, error.id, "custom")

  expect(custom.selected.input).toEqual({ approachId: "custom", note: "сохранить предупреждение" })
  expect(selected.selected.input).toEqual({ approachId: "check", note: "" })
})

test("quick selections add findings and preserve existing approaches and notes", () => {
  expect(Object.keys(selectErrorFindings(initialReviewSelectionState(), report).selected)).toEqual([error.id])

  const secondError = { ...error, id: "path" }
  const expandedReport = { ...report, findings: [...report.findings, secondError] }
  const selected = toggleFinding(toggleFinding(initialReviewSelectionState(), error), structure)
  const changed = setFindingApproach(selected, error.id, "skip")
  const annotated = setFindingNote(changed, error.id, "записать в журнал")
  const errors = selectErrorFindings(annotated, expandedReport)
  const all = selectAllFindings(errors, expandedReport)

  expect(errors.selected).toEqual({
    input: { approachId: "skip", note: "записать в журнал" },
    path: { approachId: "check", note: "" },
    filters: { approachId: "merge", note: "" },
  })
  expect(all.selected).toEqual({ ...errors.selected, name: { approachId: "rename", note: "" } })
})

test("custom improvements can be added, edited and removed by ID", () => {
  const first = addCustomItem(initialReviewSelectionState(), "first")
  const rows = addCustomItem(first, "second")
  const edited = updateCustomItem(rows, "second", "  Добавить описание пакета  ")

  expect(first.customItems).toEqual([{ id: "first", text: "" }])
  expect(edited.customItems).toEqual([{ id: "first", text: "" }, { id: "second", text: "  Добавить описание пакета  " }])
  expect(removeCustomItem(edited, "first").customItems).toEqual([{ id: "second", text: "  Добавить описание пакета  " }])
  expect(updateCustomItem(edited, "missing", "Уточнение").customItems).toEqual(edited.customItems)
  expect(removeCustomItem(edited, "missing").customItems).toEqual(edited.customItems)
})

test("clearing findings retains custom improvements and execution mode", () => {
  const selected = selectAllFindings(initialReviewSelectionState(), report)
  const custom = addCustomItem(selected, "own")
  const batch = setExecutionMode(custom, "batch")
  const cleared = clearAllSelections(batch)

  expect(cleared.selected).toEqual({})
  expect(cleared.customItems).toEqual([{ id: "own", text: "" }])
  expect(cleared.mode).toBe("batch")
  expect(setExecutionMode(cleared, "stepwise").mode).toBe("stepwise")
  expect(selectedCount(batch)).toBe(3)
})

test("custom-only plans can be submitted with a non-blank item", () => {
  const empty = addCustomItem(initialReviewSelectionState(), "own")
  const blank = updateCustomItem(empty, "own", " \n\t ")
  const filled = updateCustomItem(blank, "own", "Добавить описание пакета")

  expect(selectedCount(blank)).toBe(0)
  expect(canSubmitSelection(blank)).toBe(false)
  expect(selectedCount(filled)).toBe(1)
  expect(canSubmitSelection(filled)).toBe(true)
  expect(canSubmitSelection(removeCustomItem(filled, "own"))).toBe(false)

  const cleanReport = { ...report, findings: [], exportsPresent: [] }
  const result = buildReviewSubmission(cleanReport, "msg_review", filled)

  expect(result.plan.selected).toEqual([])
  expect(result.plan.customItems).toEqual(["Добавить описание пакета"])
  expect(result.prompt).toContain("Свои улучшения пользователя:\n1. Добавить описание пакета")
  expect(result.prompt).not.toContain("Выбранные замечания из проверки")
  expect(result.prompt).not.toContain("Узлы выгрузки")
})

test("every selected custom approach requires a non-blank note", () => {
  const selected = selectAllFindings(initialReviewSelectionState(), report)
  expect(canSubmitSelection(selected)).toBe(true)

  const custom = setFindingApproach(setFindingApproach(selected, error.id, "custom"), readability.id, "custom")
  const oneNote = setFindingNote(custom, error.id, "Проверить источник средствами Loginom")
  const blank = setFindingNote(oneNote, readability.id, " \t ")
  const filled = setFindingNote(blank, readability.id, "Назвать узел «Подготовка продаж»")

  expect(selectedCount(blank)).toBe(3)
  expect(canSubmitSelection(custom)).toBe(false)
  expect(canSubmitSelection(oneNote)).toBe(false)
  expect(canSubmitSelection(blank)).toBe(false)
  expect(canSubmitSelection(filled)).toBe(true)
  expect(canSubmitSelection(setFindingApproach(blank, readability.id, "rename"))).toBe(true)
})

test("a suggested approach with ID 'custom' is distinct from the analyst's own approach", () => {
  const suggestion = { id: "custom", label: "Совместить проверки", description: "Проверить файл и его формат.", recommended: true }
  const finding = { ...error, approaches: [suggestion, ...error.approaches] }
  const collisionReport = { ...report, findings: [finding] }
  const suggested = toggleFinding(initialReviewSelectionState(), finding)

  expect(isCustomFindingSelection(getFindingSelection(suggested, finding.id))).toBe(false)
  expect(canSubmitSelection(suggested)).toBe(true)
  expect(buildReviewSubmission(collisionReport, "msg_review", suggested).plan.selected).toEqual([
    { findingId: finding.id, title: finding.title, approachId: "custom", approachLabel: suggestion.label },
  ])

  const own = setFindingApproach(suggested, finding.id, "custom")
  expect(isCustomFindingSelection(getFindingSelection(own, finding.id))).toBe(true)
  expect(canSubmitSelection(own)).toBe(false)

  const annotated = setFindingNote(own, finding.id, "Учесть кодировку")
  const back = setFindingApproach(annotated, finding.id, suggestion.id, false)
  expect(isCustomFindingSelection(getFindingSelection(back, finding.id))).toBe(false)
  expect(buildReviewSubmission(collisionReport, "msg_review", back).plan.selected[0]?.note).toBe("Учесть кодировку")
  expect(getFindingSelection(setFindingApproach(back, finding.id, "check", false), finding.id)).toEqual({
    approachId: "check",
    note: "Учесть кодировку",
  })
})

test("submission follows report order and carries the chosen approach, override and own improvement", () => {
  const selected = toggleFinding(toggleFinding(setExecutionMode(initialReviewSelectionState(), "stepwise"), readability), error)
  const changed = setFindingApproach(setFindingApproach(selected, readability.id, "custom"), error.id, "skip")
  const override = setFindingNote(changed, error.id, "  Записать предупреждение в журнал  ")
  const annotated = setFindingNote(override, readability.id, "  Назвать узел «Подготовка продаж»  ")
  const rows = addCustomItem(addCustomItem(annotated, "blank"), "own")
  const drafted = updateCustomItem(updateCustomItem(rows, "blank", " \n "), "own", "  Добавить описание пакета  ")
  const result = buildReviewSubmission(report, "msg_review", drafted)

  expect(readPackageReviewPlan(result.plan)).toEqual({
    version: 1,
    reviewTurnID: "msg_review",
    packagePath: "/user/Отчёты/Продажи.lgp",
    packageName: "Продажи.lgp",
    mode: "stepwise",
    selected: [
      { findingId: "input", title: error.title, approachId: "skip", approachLabel: "Пропустить отсутствующий файл", note: "Записать предупреждение в журнал" },
      { findingId: "name", title: readability.title, customMode: true, note: "Назвать узел «Подготовка продаж»" },
    ],
    customItems: ["Добавить описание пакета"],
  })
  expect(selectedCount(drafted)).toBe(3)
  expect(result.displayText).toBe("Внести выбранные улучшения (3): Продажи.lgp")
  expect(result.prompt).toContain("по пути «/user/Отчёты/Продажи.lgp»")
  expect(result.prompt).toContain("Активируй навык workflow-refactor и работай на рабочей копии")
  expect(result.prompt).toContain("Режим «Пошагово»: выполни и проверь только следующий пункт")
  expect(result.prompt).toContain("дождись команды «Дальше»")
  expect(result.prompt).toContain("Узлы выгрузки: Выгрузка в хранилище. Перед их запуском запроси отдельное разрешение.")
  expect(result.prompt).toContain("Узлы: Импорт → Продажи.")
  expect(result.prompt).toContain("Подход: Пропустить отсутствующий файл — Пропустить импорт и вывести предупреждение.")
  expect(result.prompt).toContain("Уточнение пользователя (имеет приоритет над выбранным подходом): Записать предупреждение в журнал")
  expect(result.prompt).toContain("Свой вариант пользователя (имеет приоритет над подходами из отчёта): Назвать узел «Подготовка продаж»")
  expect(result.prompt).toContain("Свои улучшения пользователя:\n3. Добавить описание пакета")
  expect(result.prompt).not.toContain(structure.title)
  expect(result.prompt).not.toContain("Подход: Переименовать узел")
})

test("batch submission verifies each item and retry reconstructs the saved request exactly", () => {
  const selected = toggleFinding(initialReviewSelectionState(), structure)
  const result = buildReviewSubmission(report, "msg_review", setExecutionMode(selected, "batch"))

  expect(result.plan.mode).toBe("batch")
  expect(result.plan.selected).toEqual([
    { findingId: "filters", title: structure.title, approachId: "merge", approachLabel: "Объединить фильтры" },
  ])
  expect(result.prompt).toContain("Режим «Все выбранные подряд»: выполни все пункты последовательно за один ход и проверь результат каждого.")
  expect(result.prompt).not.toContain("дождись команды «Дальше»")
  expect(formatReviewSubmission(report, result.plan)).toEqual(result)
})

test("a persisted user message restores the plan after the matching review assistant message", () => {
  const { plan } = buildReviewSubmission(report, "msg_review", toggleFinding(initialReviewSelectionState(), error))
  const messages: Parameters<typeof findSubmittedPlan>[0] = [
    { id: "msg_review", type: "assistant" },
    { id: "msg_done", type: "idle" },
    { id: "msg_plan", type: "user", metadata: { [packageReviewPlanMarker]: plan, displayText: "Внести улучшения" } },
  ]

  expect(findSubmittedPlan(messages, "msg_review")).toEqual(plan)
  expect(findSubmittedPlan(messages, "msg_other_review")).toBeUndefined()
  expect(findSubmittedPlan(messages.slice(0, 2), "msg_review")).toBeUndefined()
})

test("history lookup skips pre-review, non-user, invalid and unrelated submissions", () => {
  const { plan } = buildReviewSubmission(report, "msg_review", toggleFinding(initialReviewSelectionState(), error))
  const messages: Parameters<typeof findSubmittedPlan>[0] = [
    { id: "msg_before", type: "user", metadata: { [packageReviewPlanMarker]: plan } },
    { id: "msg_review", type: "assistant" },
    { id: "msg_plain", type: "user" },
    { id: "msg_tool", type: "assistant", metadata: { [packageReviewPlanMarker]: plan } },
    { id: "msg_bad_version", type: "user", metadata: { [packageReviewPlanMarker]: { ...plan, version: 2 } } },
    { id: "msg_unknown_field", type: "user", metadata: { [packageReviewPlanMarker]: { ...plan, unexpected: true } } },
    { id: "msg_other", type: "user", metadata: { [packageReviewPlanMarker]: { ...plan, reviewTurnID: "msg_other_review" } } },
  ]

  expect(findSubmittedPlan(messages, "msg_review")).toBeUndefined()
  expect(findSubmittedPlan([
    ...messages,
    { id: "msg_plan", type: "user", metadata: { [packageReviewPlanMarker]: plan } },
  ], "msg_review")).toEqual(plan)
  expect(findSubmittedPlan([
    { id: "msg_review", type: "user" },
    { id: "msg_plan", type: "user", metadata: { [packageReviewPlanMarker]: plan } },
  ], "msg_review")).toBeUndefined()
})

const many = (count: number, finding: PackageReviewReport["findings"][number]) =>
  Array.from({ length: count }, (_, index) => ({ ...finding, id: `${finding.id}-${index}` }))

test("the top line states a number only from a calculation, and says so when there is none", () => {
  const impact = "Отчёт завышает выручку на 96 500 ₽"
  const confirmed = { ...error, confirmed: true }

  expect(reviewHeadline({ ...report, findings: [] })).toEqual({ kind: "clean", priced: true })
  expect(reviewHeadline({ ...report, impact, findings: [confirmed] })).toEqual({ kind: "impact", text: impact, priced: true })
  // A number without a calculated finding is not shown.
  expect(reviewHeadline({ ...report, impact })).toEqual({ kind: "findings", count: 3, priced: false })
  // A report saved before these fields: no number and nothing is called an error.
  expect(reviewHeadline({ ...report, findings: many(12, error) })).toEqual({ kind: "findings", count: 12, priced: false })
  expect(reviewHeadline({ ...report, findings: [confirmed, structure] })).toEqual({ kind: "errors", count: 1, priced: false })
  // Nothing that changes a number: no remark about numbers.
  expect(reviewHeadline({ ...report, findings: [readability] })).toEqual({ kind: "findings", count: 1, priced: true })
})
