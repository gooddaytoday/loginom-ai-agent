import { expect, test } from "bun:test"
import {
  fixNumbersSource,
  packageFixMarker,
  packageReviewPlanMarker,
  readPackageReviewPlan,
  type PackageFixItem,
  type PackageFixRecord,
  type PackageReviewReport,
} from "@loginom-ai-agent/loginom-agent/package-review"
import {
  askAgain,
  blockList,
  buildReviewSubmission,
  chooseApproach,
  findReview,
  findingGroup,
  getFindingSelection,
  initialReviewSelectionState,
  onlyOffer,
  proposedApproach,
  readableReport,
  retrySelectionState,
  reviewHeadline,
  reviewLists,
  reviewOf,
  reviewOutcome,
  reviewQuestion,
  reviewRounds,
  selectedCount,
  setFindingNote,
  splitOffer,
  unanswered,
  uncheckedEdits,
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
// approach, a note joins them when the person adds it, and all selected items run in a row.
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

const advice = {
  ...note,
  id: "priority",
  title: "Порядок скидок не описан",
  approaches: [
    { id: "table", label: "Собрать правила в таблицу", description: "Вынести порядок в таблицу." },
    { id: "describe", label: "Описать порядок", description: "Дописать подпись узла.", recommended: true },
  ],
} satisfies PackageReviewReport["findings"][number]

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
  // The fifth is not asked, and the card still says that the agent chose for the person.
  expect(unanswered(large, state)).toBe(5)

  state = chooseApproach(state, large.findings[7]!, "keep")
  expect(selectedCount(state)).toBe(11)
  expect(reviewQuestion(large, state)).toMatchObject({ finding: { id: "q2" }, index: 2, total: 4 })

  for (const index of [8, 9, 10]) state = chooseApproach(state, large.findings[index]!, "days")
  expect(reviewQuestion(large, state)).toBeUndefined()
  expect(unanswered(large, state)).toBe(1)

  // «Изменить» asks that question again, and the agent's advice holds until it is answered.
  state = askAgain(state, large.findings[7]!)
  expect(reviewQuestion(large, state)).toMatchObject({ finding: { id: "q1" }, index: 1, total: 4 })
  expect(selectedCount(state)).toBe(12)
  // A question that is not asked by itself can be opened too.
  expect(reviewQuestion(large, askAgain(state, large.findings[11]!))).toMatchObject({ finding: { id: "q5" }, index: 5, total: 5 })
})

test("every finding is in one list by what becomes of it, with who chose it", () => {
  const all = { ...report, findings: [error, decision, note, advice] } satisfies PackageReviewReport

  const named = (state: Parameters<typeof reviewLists>[1]) =>
    Object.fromEntries(Object.entries(reviewLists(all, state)).map(([list, rows]) => [
      list, rows.map((row) => [row.finding.id, row.approach?.id, row.by]),
    ]))

  const start = initialReviewSelectionState(all)
  expect(named(start)).toEqual({
    fix: [["input", "check", undefined], ["period", "days", "agent"]],
    leave: [],
    note: [["source", undefined, undefined], ["priority", "describe", undefined]],
  })

  const chosen = [
    (state: typeof start) => chooseApproach(state, error, undefined),
    (state: typeof start) => chooseApproach(state, decision, "days"),
    (state: typeof start) => chooseApproach(state, advice, proposedApproach(advice)?.id),
  ].reduce((state, step) => step(state), start)

  expect(named(chosen)).toEqual({
    fix: [["period", "days", "person"], ["priority", "describe", "added"]],
    leave: [["input", undefined, "removed"]],
    note: [["source", undefined, undefined]],
  })
  expect(named(chooseApproach(start, decision, "keep")).leave).toEqual([["period", undefined, "person"]])
  expect(proposedApproach(note)).toBeUndefined()
  expect(proposedApproach({ ...note, approaches: [{ id: "ask", label: "Спросите", description: "d", keep: true }] })).toBeUndefined()
  expect(findingGroup(note)).toBe("future")
  expect(findingGroup({ ...structure, group: "total" })).toBe("total")
})

test("«leave as is» takes a finding out of the fix and another answer brings it back with its note", () => {
  const start = setFindingNote(initialReviewSelectionState(report), error.id, "в журнал")
  const left = chooseApproach(start, error, undefined)
  expect(getFindingSelection(left, error.id)).toBeUndefined()
  expect(selectedCount(left)).toBe(2)
  expect(setFindingNote(left, error.id, "x")).toBe(left)
  expect(getFindingSelection(chooseApproach(left, error, "skip"), error.id)).toEqual({ approachId: "skip", note: "" })
  expect(getFindingSelection(chooseApproach(start, error, "skip"), error.id)).toEqual({ approachId: "skip", note: "в журнал" })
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
  expect(result.prompt).toContain("Узлы выгрузки: Выгрузка в хранилище. Перед их запуском приложение само спросит аналитика, в чате о них не спрашивай.")
  expect(result.prompt).not.toMatch(/запроси|спрашивай только/)
  expect(result.prompt).toContain("Узлы: Импорт → Продажи.")
  expect(result.prompt).toContain("Уточнение пользователя (имеет приоритет над выбранным подходом): В журнал")
  expect(result.prompt).toContain("«Исправил N из 2, ваш пакет не тронут»")
  expect(result.prompt).toContain("Итог по каждому findingId сдай через loginom_package_fix_report")
  expect(result.prompt).toContain(`1. ${error.title}\n   findingId: input`)
  // The card shows the main numbers itself; the answer's table is for a report that has more of them.
  expect(result.prompt).toContain("карточка покажет их до и после, в чате не повторяй")
  expect(result.prompt).toContain("Таблицу «Было» и «Стало» по строкам отчёта дай сразу после этой строки, только если изменившихся строк больше, чем вошло в totals.")
  expect(result.prompt).toContain("Результат отчёта прочитай на копии до первой правки и после последней")
  // One run for the numbers of the package may be needed; what the agent must not do is count them itself.
  expect(result.prompt).toContain("Сам ничего не складывай: только прочитанные значения, их же передай в totals отчёта")
  expect(result.prompt).not.toContain(readability.title)
})

test("a plan saved by an earlier version still decodes", () => {
  const { plan } = buildReviewSubmission(report, "msg_review", initialReviewSelectionState(report))
  const earlier = { ...plan, mode: "stepwise" as const, customItems: ["Своё"] }
  expect(readPackageReviewPlan(earlier)).toEqual(earlier)
})

const part = (input: Omit<PackageReviewReport, "findings"> & { findings: readonly { id: string }[] }, status = "completed") => ({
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

test("the request tells the person's answer from the agent's advice", () => {
  const start = initialReviewSelectionState(kinds)
  expect(buildReviewSubmission(kinds, "msg_review", start).prompt).toContain(
    "   Аналитик не ответил, действуй по своему совету: Полные дни — Включить 31.10 целиком.",
  )
  const answered = buildReviewSubmission(kinds, "msg_review", chooseApproach(start, decision, "days")).prompt
  expect(answered).toContain("   Решение аналитика: Полные дни — Включить 31.10 целиком.")
  expect(answered).not.toContain("не ответил")
})

const submission = buildReviewSubmission(kinds, "msg_review", initialReviewSelectionState(kinds))

const sent = (id: string, plan = submission.plan) =>
  ({ id, type: "user" as const, metadata: { [packageReviewPlanMarker]: plan } })

const numbered = (id: string, numbers: Pick<PackageFixRecord, "totals" | "totalsMissing" | "totalsRead">, ...items: (typeof PackageFixItem.Type)[]) => ({
  id,
  type: "assistant" as const,
  content: [{ type: "tool", name: "loginom_package_fix_report", state: { status: "completed", metadata: {
    [packageFixMarker]: { version: 1, reviewTurnID: "msg_review", packagePath: report.packagePath, items, ...numbers },
  } } }],
})

const result = (id: string, ...items: (typeof PackageFixItem.Type)[]) => numbered(id, {}, ...items)

const said = (id: string) => ({ id, type: "assistant" as const, content: [{ type: "text", text: "Готово" }] })

const done = { findingId: "input", status: "fixed" as const, text: "900 строк до и после", checkedBy: "op" }

const half = { findingId: "period", status: "unchecked" as const, text: "в данных нет 31.10" }

test("the outcome of a finding has the agent's words for what was and what is, when the record has them", () => {
  const words = { before: "месяц без последнего дня", after: "весь месяц" }
  const { items } = reviewOutcome(reviewRounds([said("msg_review"), sent("fix_1"), result("told", done, { ...half, ...words })], "msg_review"))
  expect(items.map(({ before, after }) => [before, after])).toEqual([[undefined, undefined], [words.before, words.after]])
})

test("the numbers go from the package as it was to the copy as it is now, over all rounds", () => {
  const total = (name: string, before: string, after: string) => ({ name, before, after, beforeBy: "first", afterBy: "last" })

  const round = (id: string, numbers: Parameters<typeof numbered>[1], item: Parameters<typeof numbered>[2] = done) =>
    [sent(id), numbered(`${id}_told`, numbers, item)]

  const told = (...messages: Parameters<typeof reviewRounds>[0]) => {
    const { totals, totalsMissing } = reviewOutcome(reviewRounds([said("msg_review"), ...messages], "msg_review"))

    return { totals, totalsMissing }
  }

  const first = round("fix_1", { totals: [total("Выручка", "100", "200"), total("Возвраты", "7", "8")] })
  expect(told(...first).totals).toEqual([total("Выручка", "100", "200"), total("Возвраты", "7", "8")])

  // The last round says which numbers there are. The first one that had such a number says what it was in the package.
  const second = round("fix_2", { totals: [total("Выручка", "200", "300"), total("Скидки", "5", "6")] })
  expect(told(...first, ...second).totals).toEqual([total("Выручка", "100", "300"), total("Скидки", "5", "6")])

  // Names alone, a change that failed and a round without a report leave the numbers as they were.
  const named = { findingId: "tidy-scheme", status: "fixed" as const, text: "2 узла получили названия", checkedBy: "op" }
  const failed = { findingId: "input", status: "failed" as const, text: "Loginom отказал" }
  expect(told(...first, ...round("fix_2", {}, named), ...round("fix_3", {}, failed), sent("fix_4"), said("again")).totals).toHaveLength(2)

  // A change whose report has no numbers, or was taken without the wrong ones, makes the earlier «after» old.
  expect(told(...first, ...round("fix_2", {}))).toEqual({ totals: undefined, totalsMissing: undefined })

  // After a change that nobody calculated the earlier «after» is not true any more.
  const unread = { totalsMissing: "Сервис не ответил" }
  expect(told(...first, ...round("fix_2", unread))).toEqual({ totals: undefined, ...unread })
  expect(told(...round("fix_1", unread), ...round("fix_2", { totals: [total("Выручка", "100", "300")] })).totalsMissing).toBeUndefined()
  expect(told(...round("fix_1", {}))).toEqual({ totals: undefined, totalsMissing: undefined })

  // What the application itself knows of the numbers goes to the card as it is.
  const totalsRead = { nodes: ["Сводка"], after: false }
  expect(reviewOutcome(reviewRounds([said("msg_review"), ...first, ...round("fix_2", { totalsRead })], "msg_review"))).toMatchObject({ totals: undefined, totalsRead })
})

test("the numbers of a report go when the agent was told that they are not of the saved copy, until it hands in others", () => {
  const total = { name: "Выручка", before: "100", after: "200", beforeBy: "first", afterBy: "last" }
  const old = { id: "old", type: "synthetic" as const, metadata: { source: fixNumbersSource } }
  const start = [said("msg_review"), sent("fix_1"), numbered("told", { totals: [total] }, done)]
  const outcome = (...messages: Parameters<typeof reviewRounds>[0]) => reviewOutcome(reviewRounds([...start, ...messages], "msg_review"))
  expect(outcome(said("on"))).toMatchObject({ totals: [total], totalsOld: false })
  expect(outcome(old, said("on"))).toMatchObject({ totals: undefined, totalsOld: true, fixed: 1, reported: true })
  expect(outcome(old, numbered("again", { totals: [{ ...total, after: "300" }] }, done))).toMatchObject({ totals: [{ ...total, after: "300" }], totalsOld: false })
  // Another reminder says nothing of the numbers, and what they were in the package stays true for a further round.
  expect(outcome({ ...old, metadata: { source: "loginom.unfinished" } })).toMatchObject({ totals: [total], totalsOld: false })
  expect(outcome(old, sent("fix_2"), numbered("next", { totals: [{ ...total, before: "150", after: "300" }] }, done)))
    .toMatchObject({ totals: [{ ...total, before: "100", after: "300" }], totalsOld: false })
})

test("rounds follow the review, keep the agent's latest report and forget what was undone", () => {
  const messages = [said("msg_review"), sent("fix_1"), said("work"), result("told", done, half), { id: "ask", type: "user" as const },
    said("reply"), sent("fix_2"), said("again")]

  const rounds = reviewRounds(messages, "msg_review")
  expect(rounds.map(({ promptID, last, begun, record }) => [promptID, last, begun, record?.items.length])).toEqual([
    ["fix_1", false, true, 2],
    ["fix_2", true, true, undefined],
  ])
  expect(reviewOf(messages, "fix_2")).toBe("msg_review")
  expect(reviewOf(messages, "ask")).toBeUndefined()
  expect(reviewRounds(messages, "msg_review", "fix_2")).toHaveLength(1)
  expect(reviewRounds(messages, "msg_review", "fix_1")).toEqual([])
  expect(reviewRounds([said("msg_review"), sent("fix_1")], "msg_review")[0]).toMatchObject({ begun: false })
  // A long conversation is loaded from its end: the review may be missing, and its rounds and their review are known.
  expect(reviewRounds(messages.slice(2), "msg_review").map((round) => round.promptID)).toEqual(["fix_2"])
  expect(reviewOf(messages.slice(2), "fix_1", [result("told", done, half)])).toBe("msg_review")
  // Another review's plan and a broken one are not its rounds.
  // SAFETY: a version that the type does not have is the point here.
  expect(reviewRounds([said("msg_review"), sent("other", { ...submission.plan, reviewTurnID: "x" }),
    sent("broken", { ...submission.plan, version: 2 as 1 })], "msg_review")).toEqual([])
})

test("a further round takes what is not fixed, tells how it went before and works in the same copy", () => {
  const first = reviewRounds([said("msg_review"), sent("fix_1"), result("told", done, half)], "msg_review")
  const outcome = reviewOutcome(first)
  expect(outcome).toMatchObject({ fixed: 1, unchecked: 1, reported: true })
  expect(outcome.items.map((entry) => [entry.item.findingId, entry.status])).toEqual([["input", "fixed"], ["period", "unchecked"]])

  const state = retrySelectionState(kinds, outcome)
  expect(Object.keys(state.selected)).toEqual(["period"])
  const again = buildReviewSubmission(kinds, "msg_review", state, outcome)
  expect(again.plan.selected.map((item) => item.findingId)).toEqual(["period"])
  expect(again.prompt).toContain("работай в той же рабочей копии и сделанное не повторяй")
  expect(again.prompt).toContain("   В прошлый раз изменено, но не проверено: в данных нет 31.10")
  // The copy is no longer the package, so its numbers before the next edit are not the package's.
  expect(again.prompt).toContain("Результат отчёта прочитай на копии после последней правки")
  // The first round went out on the agent's advice, and the second does not turn it into the person's decision.
  expect(again.prompt).toContain("   Выбранный ответ: Полные дни")
  expect(again.prompt).not.toContain("Решение аналитика:")
  expect(again.displayText).toBe("Доделать исправления (1): Продажи.lgp")

  // The latest word on a finding counts, and a round without a report says that it is not known.
  const second = [...first, { promptID: "fix_2", plan: again.plan, last: true, begun: true, numbersOld: false, names: new Map() }]
  expect(reviewOutcome(second)).toMatchObject({ fixed: 1, reported: false, items: [{ status: "fixed" }, { status: undefined }] })
})

const tidy = {
  id: "tidy-scheme",
  category: "readability",
  kind: "note",
  group: "reading",
  severity: "low",
  title: "Навести порядок в схеме",
  evidence: "Узел14 → Выручка по филиалам\nФильтр 1 → Продажи за март",
  nodes: [{ label: "Узел14", guid: "guid-14", module: "Продажи" }, { label: "Фильтр 1", guid: "guid-1" }],
  approaches: [{ id: "names", label: "Дать узлам понятные названия", description: "Формулы и связи не изменятся." }],
} satisfies PackageReviewReport["findings"][number]

const offered = { ...kinds, findings: [tidy, ...kinds.findings] } satisfies PackageReviewReport

test("the offer to tidy the diagram is apart from the findings and waits for the person", () => {
  expect(splitOffer(offered)).toEqual({ rest: kinds, offer: [tidy] })
  expect(splitOffer(kinds)).toEqual({ rest: kinds, offer: [] })
  expect(Object.keys(initialReviewSelectionState(offered).selected)).toEqual(["input", "period"])
  expect(reviewHeadline(splitOffer({ ...report, findings: [tidy] }).rest)).toEqual({ kind: "clean", priced: false })
  // A plan saved by an earlier version can hold only the person's own words, and no findings.
  expect([["tidy-scheme"], ["tidy-scheme", "input"], ["input"], []].map(onlyOffer)).toEqual([true, false, false, false])
})

test("the offer is one item of the plan, after the fixes, and outside the number of fixed findings", () => {
  const start = initialReviewSelectionState(offered)
  const { plan, prompt, displayText } = buildReviewSubmission(offered, "msg_review", chooseApproach(start, tidy, "names"))
  expect(plan.selected.map((item) => item.findingId)).toEqual(["input", "period", "tidy-scheme"])
  // The names the person saw, and nodes that can be told apart when their captions are equal.
  expect(prompt).toContain("3. Навести порядок в схеме\n   findingId: tidy-scheme\n   Узлы: Продажи → Узел14 (guid-14), Фильтр 1 (guid-1).")
  expect(prompt).toContain("   Было → станет:\n   Узел14 → Выручка по филиалам\n   Фильтр 1 → Продажи за март")
  expect(prompt).toContain("Узлы: Импорт → Продажи.")
  expect(prompt).toContain("«Исправил N из 2, ваш пакет не тронут»")
  expect(displayText).toBe("Внести выбранные улучшения (2) и навести порядок в схеме: Продажи.lgp")

  const alone = buildReviewSubmission(offered, "msg_review", chooseApproach(initialReviewSelectionState(), tidy, "names"))
  expect(alone.plan.selected.map((item) => item.findingId)).toEqual(["tidy-scheme"])
  expect(alone.prompt).not.toContain("Исправил N из")
  expect(alone.prompt).toContain("«Навёл порядок в схеме, расчёт не запускал, ваш пакет не тронут»")
  // A caption is no reason to run anything: a run takes the requests, queries and scripts before the node with it.
  expect(alone.prompt).toContain("Ради названий узлов ничего не выполняй")
  expect(alone.prompt).not.toMatch(/проверь результат каждого|Результат отчёта прочитай|Узлы выгрузки/)
  expect(prompt).toContain("Ради названий узлов ничего не выполняй")
  expect(prompt).toMatch(/проверь результат каждого[^]*Результат отчёта прочитай/)
  expect(alone.displayText).toBe("Навести порядок в схеме: Продажи.lgp")
})

test("a result counts the findings, and an unfinished offer goes on in the next round", () => {
  const { plan } = buildReviewSubmission(offered, "msg_review", chooseApproach(initialReviewSelectionState(offered), tidy, "names"))
  const names = { findingId: "tidy-scheme", status: "unchecked" as const, text: "переименовал 9 узлов из 14" }

  const outcome = reviewOutcome(reviewRounds(
    [said("msg_review"), sent("fix_1", plan), result("told", done, { ...half, status: "fixed", checkedBy: "op" }, names)], "msg_review"))

  expect(outcome).toMatchObject({ fixed: 2, total: 2, reported: true })
  expect(outcome.items.map((entry) => entry.item.findingId)).toEqual(["input", "period", "tidy-scheme"])

  const again = buildReviewSubmission(offered, "msg_review", retrySelectionState(offered, outcome), outcome)
  expect(again.plan.selected.map((item) => item.findingId)).toEqual(["tidy-scheme"])
  expect(again.prompt).toContain("   В прошлый раз сделано не всё: переименовал 9 узлов из 14")
  expect(again.displayText).toBe("Навести порядок в схеме: Продажи.lgp")
  // The copy is as good as it was: a missing name is no reason to hold it back.
  const history = [said("msg_review"), sent("fix_1", plan), result("told", half, names)]
  expect(uncheckedEdits(history, report.packagePath)).toEqual([decision.title])
})

test("names that cannot be given are not offered again after every round", () => {
  const { plan } = buildReviewSubmission(offered, "msg_review", chooseApproach(initialReviewSelectionState(offered), tidy, "names"))

  const left = (status: "failed" | "unchecked") => {
    const names = { findingId: "tidy-scheme", status, text: "узлы лежат в другом модуле" }
    const outcome = reviewOutcome(reviewRounds([said("msg_review"), sent("fix_1", plan), result("told", done, half, names)], "msg_review"))

    return Object.keys(retrySelectionState(offered, outcome).selected)
  }

  expect(left("failed")).toEqual(["period"])
  expect(left("unchecked")).toEqual(["period", "tidy-scheme"])
})

const blocks = {
  id: "group-blocks",
  category: "structure",
  kind: "note",
  group: "reading",
  severity: "low",
  title: "Собрать шаги в блоки",
  evidence: "Подготовка продаж ← Город, область, Фильтр 1\nИтоги ← Узел14, Фильтр 1, Слияние 1",
  nodes: [
    { label: "Город, область", guid: "guid-2", module: "Продажи" }, { label: "Фильтр 1", guid: "guid-1", module: "Продажи" },
    { label: "Узел14", guid: "guid-14" }, { label: "Фильтр 1", guid: "guid-3" }, { label: "Слияние 1", guid: "guid-4" },
  ],
  approaches: [{ id: "blocks", label: "Собрать шаги в блоки", description: "Каждый блок станет подмоделью с этим названием." }],
} satisfies PackageReviewReport["findings"][number]

// The report may hold them in any order and between the findings.
const both = { ...kinds, findings: [blocks, ...kinds.findings, tidy] } satisfies PackageReviewReport

const chosen = (state: ReturnType<typeof initialReviewSelectionState>) =>
  chooseApproach(chooseApproach(state, blocks, "blocks"), tidy, "names")

test("names and blocks are one offer, apart from the findings and their number", () => {
  expect(splitOffer(both)).toEqual({ rest: kinds, offer: [tidy, blocks] })
  expect(splitOffer({ ...report, findings: [blocks] })).toEqual({ rest: { ...report, findings: [] }, offer: [blocks] })
  expect(reviewHeadline(splitOffer({ ...report, findings: [blocks, tidy] }).rest)).toEqual({ kind: "clean", priced: false })
  expect(Object.keys(initialReviewSelectionState(both).selected)).toEqual(["input", "period"])
  expect([["group-blocks"], ["tidy-scheme", "group-blocks"], ["group-blocks", "input"]].map(onlyOffer)).toEqual([true, true, false])
  expect(blockList(blocks)).toEqual([
    { name: "Подготовка продаж", steps: "Город, область, Фильтр 1" },
    { name: "Итоги", steps: "Узел14, Фильтр 1, Слияние 1" },
  ])
})

test("the plan has the names and then the blocks after the fixes, and the request tells which node goes where", () => {
  const { plan, prompt, displayText } = buildReviewSubmission(both, "msg_review", chosen(initialReviewSelectionState(both)))
  expect(plan.selected.map((item) => item.findingId)).toEqual(["input", "period", "tidy-scheme", "group-blocks"])
  // An earlier version reads the same plan from the conversation.
  expect(readPackageReviewPlan(plan)).toEqual(plan)
  expect(prompt).toContain(
    "4. Собрать шаги в блоки\n   findingId: group-blocks\n   Узлы: Продажи → Город, область (guid-2), Продажи → Фильтр 1 (guid-1), Узел14 (guid-14), Фильтр 1 (guid-3), Слияние 1 (guid-4).",
  )
  expect(prompt).toContain(
    "   Блок ← его узлы, подряд из списка выше, подписи до переименования:\n   Подготовка продаж ← Город, область, Фильтр 1\n   Итоги ← Узел14, Фильтр 1, Слияние 1",
  )
  expect(prompt.match(/Было → станет/g)).toHaveLength(1)
  expect(prompt).toContain("«Исправил N из 2, ваш пакет не тронут»")
  expect(prompt).toContain("Ради названий узлов ничего не выполняй")
  expect(prompt).toContain("Блоки собери последними")
  // Gathering resets the calculation, so the rows of the report are read before it.
  expect(prompt).toContain("после последней, но раньше сборки блоков")
  expect(displayText).toBe("Внести выбранные улучшения (2) и навести порядок в схеме: Продажи.lgp")
})

test("a request with nothing but the offer counts no fixes and promises about the calculation only what holds", () => {
  const start = initialReviewSelectionState()
  const alone = buildReviewSubmission(both, "msg_review", chooseApproach(start, blocks, "blocks"))
  expect(alone.plan.selected.map((item) => item.findingId)).toEqual(["group-blocks"])
  expect(alone.displayText).toBe("Навести порядок в схеме: Продажи.lgp")

  for (const { prompt } of [alone, buildReviewSubmission(both, "msg_review", chosen(start))]) {
    expect(prompt).not.toMatch(/Исправил N из|проверь результат каждого|Результат отчёта прочитай/)
    // Gathering resets the calculation, and one harmless run at the end may be made.
    expect(prompt).not.toContain("расчёт не запускал")
    expect(prompt).toContain("«Навёл порядок в схеме, ваш пакет не тронут»")
  }

  expect(alone.prompt).not.toMatch(/Ради названий|Было → станет/)
})

test("each part of the offer has its own result and goes on by itself", () => {
  const { plan } = buildReviewSubmission(both, "msg_review", chosen(initialReviewSelectionState(both)))
  const names = { findingId: "tidy-scheme", status: "fixed" as const, text: "2 узла получили понятные названия", checkedBy: "op" }

  const after = (status: "unchecked" | "failed", text: string) =>
    reviewOutcome(reviewRounds([said("msg_review"), sent("fix_1", plan),
      result("told", done, { ...half, status: "fixed", checkedBy: "op" }, names, { findingId: "group-blocks", status, text })], "msg_review"))

  const broken = after("unchecked", "собрал 1 блок из 2, дальше связь с Loginom прервалась")
  expect(broken).toMatchObject({ fixed: 2, total: 2 })
  const again = buildReviewSubmission(both, "msg_review", retrySelectionState(both, broken), broken)
  expect(again.plan.selected.map((item) => item.findingId)).toEqual(["group-blocks"])
  expect(again.prompt).toContain("   В прошлый раз сделано не всё: собрал 1 блок из 2, дальше связь с Loginom прервалась")
  // What Loginom refused once it refuses again: it is told and does not come back.
  expect(retrySelectionState(both, after("failed", "на границе больше 4 портов")).selected).toEqual({})
  // The copy is as good as it was: a missing block is no reason to hold it back.
  const history = [said("msg_review"), sent("fix_1", plan), result("told", half, { findingId: "group-blocks", status: "unchecked", text: "собрал 1 блок из 2" })]
  expect(uncheckedEdits(history, report.packagePath)).toEqual([decision.title])
})

test("the names that nodes got are taken from the steps, over all rounds, and not from the promise", () => {
  const rename = (id: string, node: string, label: string, status = "SUCCEEDED") => ({
    type: "tool", id, name: "loginom_dock_node_apply", state: {
      status: "completed",
      input: { operation_id: id, target: { kind: "existing", label, ref: { node_id: node } } },
      metadata: { loginom: { v: 1, operationId: id, state: "settled", status } },
    },
  })

  const turn = (id: string, ...content: ReturnType<typeof rename>[]) => ({ id, type: "assistant" as const, content })
  const { plan } = buildReviewSubmission(offered, "msg_review", chooseApproach(initialReviewSelectionState(), tidy, "names"))

  const outcome = reviewOutcome(reviewRounds([
    said("msg_review"),
    sent("fix_1", plan), turn("work_1", rename("a", "GUID-14", "Выручка по городам"), rename("b", "guid-1", "Продажи", "FAILED")),
    sent("fix_2", plan), turn("work_2", rename("c", "guid-7", "Не из списка")),
  ], "msg_review"))

  expect(outcome.names.get("guid-14")).toBe("Выручка по городам")
  expect(outcome.names.has("guid-1")).toBe(false)
  expect(outcome.names.size).toBe(2)
})

test("the copy's unchecked edits are named until a later round settles them", () => {
  const history = [said("msg_review"), sent("fix_1"), result("told", done, half)]
  expect(uncheckedEdits(history, report.packagePath)).toEqual([decision.title])
  expect(uncheckedEdits(history, "/user/Другой.lgp")).toEqual([])
  // On a server with personal folders the card has the folder's own name.
  expect(uncheckedEdits(history, "/analyst/Отчёты/Продажи.lgp")).toEqual([decision.title])
  expect(uncheckedEdits(history, "/analyst/Продажи.lgp")).toEqual([])
  expect(uncheckedEdits(history, report.packagePath, "fix_1")).toEqual([])
  const settled = [...history, sent("fix_2"), result("told_2", { ...half, status: "fixed", checkedBy: "op" })]
  expect(uncheckedEdits(settled, report.packagePath)).toEqual([])
  expect(uncheckedEdits(history.slice(2), report.packagePath)).toEqual([half.text])
})

test("the top line states a number only from a calculation, and says so when there is none", () => {
  const impact = "Отчёт завышает выручку на 96 500 ₽"
  const confirmed = { ...error, confirmed: true }

  expect(reviewHeadline({ ...report, findings: [] })).toEqual({ kind: "clean", priced: false })
  expect(reviewHeadline({ ...report, impact, findings: [confirmed] })).toEqual({ kind: "impact", text: impact, priced: true })
  // A number without a calculated finding is not shown.
  expect(reviewHeadline({ ...report, impact })).toEqual({ kind: "findings", count: 3, priced: false })
  // A report saved before these fields: no number and nothing is called an error.
  expect(reviewHeadline({ ...report, findings: many(12, error) })).toEqual({ kind: "findings", count: 12, priced: false })
  expect(reviewHeadline({ ...report, findings: [confirmed, structure] })).toEqual({ kind: "errors", count: 1, priced: false })
  // Nothing that changes a number: no remark about numbers.
  expect(reviewHeadline({ ...report, findings: [readability] })).toEqual({ kind: "findings", count: 1, priced: true })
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
