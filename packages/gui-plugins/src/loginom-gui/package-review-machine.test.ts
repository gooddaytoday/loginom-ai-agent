import { expect, test } from "bun:test"
import {
  packageReviewPlanMarker,
  readPackageReviewPlan,
  type PackageReviewReport,
} from "@loginom-ai-agent/loginom-agent/package-review"
import {
  askAgain,
  buildReviewSubmission,
  chooseApproach,
  decideForMe,
  findReview,
  findSubmittedPlan,
  findingGroup,
  formatReviewSubmission,
  getFindingSelection,
  initialReviewSelectionState,
  readableReport,
  reviewGroups,
  reviewLeft,
  reviewHeadline,
  reviewQuestion,
  selectedCount,
  setFindingNote,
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

const many = (count: number, finding: PackageReviewReport["findings"][number]) =>
  Array.from({ length: count }, (_, index) => ({ ...finding, id: `${finding.id}-${index}` }))

const keep = { id: "keep", label: "Оставить как есть", description: "Не менять." }
const question = (id: string, title: string) =>
  ({ ...decision, id, title, approaches: [decision.approaches[0]!, keep] }) satisfies PackageReviewReport["findings"][number]

// «12 замечаний, 5 вопросов»: four of the questions change numbers, the fifth only names a node.
const large = {
  ...report,
  findings: [
    ...many(7, error),
    question("q1", "Считать 31 октября целиком?"),
    question("q2", "Вычитать возвраты?"),
    question("q3", "Что делать с заказами без филиала?"),
    question("q4", "Считать отменённые заказы?"),
    { ...question("q5", "Как назвать итог?"), category: "readability" as const },
  ],
} satisfies PackageReviewReport

test("a new report takes every fix and recommended answer, never notes and never «leave as is»", () => {
  const state = initialReviewSelectionState(kinds)
  expect(state.selected).toEqual({ [error.id]: { approachId: "check", note: "" }, [decision.id]: { approachId: "days", note: "" } })
  expect(selectedCount(state)).toBe(2)

  const leave = { ...decision, approaches: [{ ...keep, recommended: true }, decision.approaches[0]!] }
  const flagged = { ...error, id: "flag", approaches: [{ id: "x", label: "Не трогать", description: "d", keep: true }] }
  expect(initialReviewSelectionState({ ...report, findings: [leave, flagged] }).selected).toEqual({})
  expect(initialReviewSelectionState().selected).toEqual({})
})

test("questions come one at a time, only those that change numbers, and never block the fix", () => {
  let state = initialReviewSelectionState(large)
  expect(large.findings).toHaveLength(12)
  expect(selectedCount(state)).toBe(12)
  expect(reviewQuestion(large, state)).toMatchObject({ finding: { id: "q1" }, index: 1, total: 4 })

  state = chooseApproach(state, large.findings[7]!, "keep")
  expect(selectedCount(state)).toBe(11)
  expect(reviewQuestion(large, state)).toMatchObject({ finding: { id: "q2" }, index: 2, total: 4 })

  state = decideForMe(state, large.findings[8]!)
  state = chooseApproach(state, large.findings[9]!, "days")
  state = decideForMe(state, large.findings[10]!)
  expect(reviewQuestion(large, state)).toBeUndefined()
  expect(selectedCount(state)).toBe(11)
  expect(reviewQuestion(large, askAgain(state))).toMatchObject({ index: 1 })
  // Asking again keeps the answers.
  expect(selectedCount(askAgain(state))).toBe(11)
})

test("the three groups hold every finding once; in an older report only a fix goes under the total", () => {
  const groups = reviewGroups(large)
  expect(groups.map((group) => [group.id, group.findings.length])).toEqual([["total", 7], ["future", 4], ["reading", 1]])
  expect(reviewGroups({ ...report, findings: [] })).toEqual([])
  expect(findingGroup({ ...structure, group: "total" })).toBe("total")
  expect(findingGroup(note)).toBe("future")
  expect(reviewGroups(report).map((group) => group.id)).toEqual(["total", "future", "reading"])
})

test("«leave as is» takes a finding out of the fix and another answer brings it back with its note", () => {
  const start = setFindingNote(initialReviewSelectionState(report), error.id, "в журнал")
  const left = chooseApproach(start, error, undefined)
  expect(getFindingSelection(left, error.id)).toBeUndefined()
  expect(selectedCount(left)).toBe(2)
  expect(setFindingNote(left, error.id, "x")).toBe(left)
  expect(getFindingSelection(chooseApproach(left, error, "skip"), error.id)).toEqual({ approachId: "skip", note: "" })
  expect(getFindingSelection(chooseApproach(start, error, "skip"), error.id)).toEqual({ approachId: "skip", note: "в журнал" })
  expect(chooseApproach(start, note, "x")).toBe(start)
})

test("finding IDs are looked up as own keys", () => {
  const finding = { ...error, id: "__proto__" }
  const state = initialReviewSelectionState({ ...report, findings: [finding] })
  expect(getFindingSelection(initialReviewSelectionState(), finding.id)).toBeUndefined()
  expect(getFindingSelection(state, finding.id)).toEqual({ approachId: "check", note: "" })
  expect(getFindingSelection(chooseApproach(state, finding, undefined), finding.id)).toBeUndefined()
})

test("the fix works on a copy, keeps the original to the analyst and states how a partial result is reported", () => {
  const changed = setFindingNote(chooseApproach(initialReviewSelectionState(report), error, "skip"), error.id, "  В журнал  ")
  const result = buildReviewSubmission(report, "msg_review", chooseApproach(changed, readability, undefined))

  expect(readPackageReviewPlan(result.plan)).toEqual({
    version: 1,
    reviewTurnID: "msg_review",
    packagePath: "/user/Отчёты/Продажи.lgp",
    packageName: "Продажи.lgp",
    mode: "batch",
    selected: [
      { findingId: "input", title: error.title, approachId: "skip", approachLabel: "Пропустить отсутствующий файл", note: "В журнал" },
      { findingId: "filters", title: structure.title, approachId: "merge", approachLabel: "Объединить фильтры" },
    ],
    customItems: [],
  })
  expect(result.displayText).toBe("Внести выбранные улучшения (2): Продажи.lgp")
  expect(result.prompt).toContain("по пути «/user/Отчёты/Продажи.lgp»")
  expect(result.prompt).toContain("Активируй навык workflow-refactor и работай на рабочей копии")
  expect(result.prompt).toContain("Решение о сохранении, замене или отмене оставь аналитику.")
  expect(result.prompt).toContain("Отдельно спрашивай только о выгрузках и о замене исходного пакета.")
  expect(result.prompt).toContain("Узлы выгрузки: Выгрузка в хранилище. Перед их запуском запроси отдельное разрешение.")
  expect(result.prompt).toContain("Узлы: Импорт → Продажи.")
  expect(result.prompt).toContain("Уточнение пользователя (имеет приоритет над выбранным подходом): В журнал")
  expect(result.prompt).toContain("«Исправил N из 2, ваш пакет не тронут»")
  expect(result.prompt).toContain("таблицу «Было» и «Стало» по строкам отчёта")
  expect(result.prompt).not.toContain(readability.title)
  expect(formatReviewSubmission(report, result.plan)).toEqual(result)
})

test("a plan saved by an earlier version still decodes", () => {
  const { plan } = buildReviewSubmission(report, "msg_review", initialReviewSelectionState(report))
  const earlier = { ...plan, mode: "stepwise" as const, customItems: ["Своё"] }
  expect(readPackageReviewPlan(earlier)).toEqual(earlier)
})

const part = (input: unknown, status = "completed") => ({
  type: "tool",
  id: "call",
  name: "loginom_package_review_report",
  state: { status, metadata: { loginomPackageReview: input } },
})

test("an interrupted or broken report shows no card, and an earlier complete one stays", () => {
  const turn = (...content: ReturnType<typeof part>[]) => [{ id: "msg_review", content }]
  const clean = { ...report, findings: [] }

  expect(findReview(turn(part(report, "running")))).toBeUndefined()
  expect(findReview(turn(part(report, "error")))).toBeUndefined()
  expect(findReview(turn(part({ ...report, findings: [{ id: "cut" }] })))).toBeUndefined()
  expect(findReview(turn(part(clean), part(report, "running")))).toMatchObject({ messageID: "msg_review", report: clean })
})

test("a persisted user message restores the plan after the matching review assistant message", () => {
  const { plan } = buildReviewSubmission(report, "msg_review", initialReviewSelectionState({ ...report, findings: [error] }))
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
  const { plan } = buildReviewSubmission(report, "msg_review", initialReviewSelectionState({ ...report, findings: [error] }))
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

test("the card says how many findings stay as they are", () => {
  const state = initialReviewSelectionState(kinds)
  expect(reviewLeft(kinds, selectedCount(state))).toBe(1)
  expect(reviewLeft(kinds, 0)).toBe(3)
  expect(reviewLeft(report, 3)).toBe(0)
})

test("the card names an uploaded file without the server's upload prefix, and the request keeps the node's name", () => {
  const stored = `${"af7924d8".repeat(8)}-0-Продажи.csv`
  const uploaded = {
    ...report,
    summary: `Импорт ${stored}.`,
    exportsPresent: [{ label: stored }],
    findings: [{ ...error, title: `Файл ${stored}`, evidence: `Узел «${stored}».`, nodes: [{ label: stored }],
      approaches: [{ id: "a", label: `Заменить ${stored}`, description: `Прочитать ${stored}.` }] }],
  } satisfies PackageReviewReport
  const shown = readableReport(uploaded)

  expect(JSON.stringify(shown)).not.toContain("af7924d8")
  expect(shown.findings[0]).toMatchObject({ id: error.id, title: "Файл Продажи.csv", nodes: [{ label: "Продажи.csv" }] })
  expect(buildReviewSubmission(uploaded, "msg_review", initialReviewSelectionState(uploaded)).prompt).toContain(stored)
})
