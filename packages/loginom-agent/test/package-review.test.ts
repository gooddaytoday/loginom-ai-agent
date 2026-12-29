import { describe, expect, test } from "bun:test"
import { next, permits } from "../src/access"
import {
  groupBlocksFindingId,
  type PackageFixItem,
  PackageFixStatus,
  packageFixReportTool,
  packageFindTool,
  packageInspectTool,
  PackageReviewFinding,
  inspectedDefaults,
  type NumbersRead,
  type PackageReviewPlan,
  type PackageReviewReport,
  packageReviewReportTool,
  readPackageFixRecord,
  readPackageReviewPlan,
  readPackageReviewReport,
  reviewedNodes,
  tidySchemeFindingId,
  totalChanged,
  validateFixReport,
  validateReviewFindings,
  withoutWrongDetails,
} from "../src/package-review-contract"
import { planningCall } from "../src/planning"
import { stepShown } from "../src/step-attempts"

const approach = {
  id: "hoist-filter",
  label: "Вынести общий фильтр",
  description: "Переместить общий фильтр до разветвления.",
  recommended: true,
}

const finding = {
  id: "duplicate-filters",
  category: "structure",
  severity: "medium",
  title: "Повторяющийся фильтр",
  evidence: "В «Фильтр 1» и «Фильтр 2» модуля «Заказы» указано одно условие «Сумма > 0».",
  nodes: [{ label: "Фильтр 1", guid: "filter-1", module: "Заказы" }, { label: "Фильтр 2" }],
  approaches: [approach],
} satisfies typeof PackageReviewFinding.Type

const report = {
  version: 1,
  packagePath: "/examples/orders.lgp",
  packageName: "Заказы",
  summary: "В двух ветках повторяется условие отбора.",
  inspectedIn: "headless-browser",
  exportsPresent: [{ label: "Выгрузка заказов", guid: "orders-export", module: "Заказы" }],
  findings: [finding],
} satisfies PackageReviewReport

const plan = {
  version: 1,
  reviewTurnID: "review-turn",
  packagePath: report.packagePath,
  packageName: report.packageName,
  mode: "stepwise",
  selected: [
    {
      findingId: finding.id,
      title: finding.title,
      approachId: approach.id,
      approachLabel: approach.label,
      customMode: true,
      note: "Сохранить порог для возвратов.",
    },
  ],
  customItems: ["Переименовать выходную таблицу."],
} satisfies PackageReviewPlan

describe("package review report and plan", () => {
  test("decodes a report with evidenced findings and exports", () => {
    expect(readPackageReviewReport(report)).toEqual(report)
    expect(readPackageReviewReport({ ...report, findings: [] })).toEqual({ ...report, findings: [] })
  })

  test.each([
    ["unsupported version", { ...report, version: 2 }],
    ["visible browser provenance", { ...report, inspectedIn: "visible-browser" }],
    ["missing evidence", { ...report, findings: [{ ...finding, evidence: "" }] }],
    ["unrecognized category", { ...report, findings: [{ ...finding, category: "suggestion" }] }],
    ["unrecognized severity", { ...report, findings: [{ ...finding, severity: "critical" }] }],
    ["unknown field inside a finding", { ...report, findings: [{ ...finding, extra: true }] }],
    ["unlabelled export", { ...report, exportsPresent: [{ guid: "orders-export" }] }],
  ])("rejects a report with %s", (_reason, input) => {
    expect(readPackageReviewReport(input)).toBeUndefined()
  })

  test("decodes stepwise and batch plans, including optional overrides", () => {
    expect(readPackageReviewPlan(plan)).toEqual(plan)
    const batch = {
      ...plan,
      mode: "batch",
      selected: [{ findingId: finding.id, title: finding.title }],
    } satisfies PackageReviewPlan
    expect(readPackageReviewPlan(batch)).toEqual(batch)
  })

  test.each([
    ["unsupported version", { ...plan, version: 2 }],
    ["unrecognized mode", { ...plan, mode: "automatic" }],
    ["empty review turn ID", { ...plan, reviewTurnID: "" }],
    ["empty custom item", { ...plan, customItems: [""] }],
    ["empty finding ID", { ...plan, selected: [{ findingId: "", title: finding.title }] }],
    ["invalid note", { ...plan, selected: [{ ...plan.selected[0], note: false }] }],
    ["unknown field", { ...plan, approved: true }],
  ])("rejects a plan with %s", (_reason, input) => {
    expect(readPackageReviewPlan(input)).toBeUndefined()
  })

  test("accepts 40 findings with unique IDs, with approach IDs scoped to each finding", () => {
    const findings = Array.from({ length: 40 }, (_, index) => ({ ...finding, id: `finding-${index}` }))
    expect(validateReviewFindings({ ...report, findings })).toBeUndefined()
    expect(validateReviewFindings({ ...report, findings: [...findings, finding] })).toContain("at most 40 findings")
  })

  // Owner decision base-skills-set: a finding is a fix the agent makes, a decision the analyst answers, or a note.
  test("accepts fix, decision and note findings and reads a report without kinds as before", () => {
    const decision = {
      ...finding,
      id: "period",
      kind: "decision",
      approaches: [approach, { id: "keep", label: "Оставить как есть", description: "Не менять фильтры." }],
    } satisfies typeof PackageReviewFinding.Type
    const person = { id: "ask", label: "Попросите администратора закрыть папку", description: "Права на папку агент не меняет.", keep: true }
    const note = { ...finding, id: "folder", kind: "note", approaches: [person] } satisfies typeof PackageReviewFinding.Type
    const kinds = { ...report, findings: [{ ...finding, kind: "fix" as const }, decision, note] }
    expect(readPackageReviewReport(kinds)).toEqual(kinds)
    expect(validateReviewFindings(kinds)).toBeUndefined()
    expect(readPackageReviewReport({ ...report, findings: [{ ...finding, kind: "question" }] })).toBeUndefined()
    expect(validateReviewFindings({ ...report, findings: [{ ...decision, approaches: [approach] }] })).toContain(
      "Decision period requires at least two answers",
    )
    for (const empty of [{ ...finding, approaches: [] }, { ...note, approaches: [] }])
      expect(validateReviewFindings({ ...report, findings: [empty] })).toContain("requires at least one approach")
  })

  test("the offer to tidy the diagram is one ordinary note, so an earlier version reads it", () => {
    const tidy = {
      id: "tidy-scheme",
      category: "readability",
      kind: "note",
      group: "reading",
      severity: "low",
      title: "Навести порядок в схеме",
      evidence: "Узел14 → Выручка по филиалам\nФильтр 1 → Продажи за март",
      nodes: [{ label: "Узел14", guid: "guid-14" }, { label: "Фильтр 1", guid: "guid-1" }],
      approaches: [{ id: "names", label: "Дать узлам понятные названия", description: "Формулы и связи не изменятся." }],
    } satisfies typeof PackageReviewFinding.Type
    const validate = (...findings: (typeof PackageReviewFinding.Type)[]) => validateReviewFindings({ ...report, findings })
    const [names] = tidy.approaches

    expect(tidySchemeFindingId).toBe("tidy-scheme")
    expect(readPackageReviewReport({ ...report, findings: [tidy] })).toEqual({ ...report, findings: [tidy] })
    expect(validate(tidy)).toBeUndefined()
    expect(validate(finding, tidy)).toBeUndefined()
    // One offer for each module or submodel would come out of the obvious repair of «duplicate».
    for (const id of ["tidy-scheme", "tidy-scheme-2", "tidy_scheme", "Tidy-Scheme", "tidyNames"])
      expect(validate(tidy, { ...tidy, id })).toContain("put all its nodes into the one finding tidy-scheme")
    expect(validate({ ...tidy, id: "tidy-scheme-2" })).toContain("put all its nodes into the one finding tidy-scheme")
    for (const wrong of [
      { ...tidy, kind: "fix" as const },
      { ...tidy, kind: undefined },
      { ...tidy, category: "structure" as const },
      { ...tidy, group: "future" as const },
      { ...tidy, group: undefined },
      { ...tidy, approaches: [names, { ...names, id: "layout" }] },
      { ...tidy, approaches: [{ ...names, keep: true }] },
      { ...tidy, nodes: [] },
    ])
      expect(validate(wrong as typeof tidy)).toStartWith("Finding tidy-scheme is the offer to tidy the diagram")
    expect(validate({ ...tidy, id: "names" })).toContain("put all its nodes into the one finding tidy-scheme")
  })

  test("the offer holds only nodes with default captions and a promised name for each, and a refusal names every wrong one", () => {
    const node = (label: string, guid?: string) => ({ label, ...(guid && { guid }) })
    const offer = (nodes: ReturnType<typeof node>[], ...lines: string[]) => ({
      ...report,
      findings: [{
        id: "tidy-scheme", category: "readability" as const, kind: "note" as const, group: "reading" as const, severity: "low" as const,
        title: "Навести порядок в схеме", evidence: lines.join("\n"), nodes,
        approaches: [{ id: "names", label: "Дать узлам понятные названия", description: "По настройкам." }],
      }],
    })
    const filter = node("Фильтр 1", "G-1"), other = node("Фильтр 1", "G-2"), person = node("Продажи 2023", "G-9")
    const inspected = new Set(["g-1", "g-2"])
    const good = offer([filter, other], "Фильтр 1 → Продажи за март", "Фильтр 1 → Продажи за апрель")
    expect(validateReviewFindings(good, inspected)).toBeUndefined()
    // Without an inspection at hand the form alone is checked.
    expect(validateReviewFindings(good)).toBeUndefined()

    const wrong = validateReviewFindings(
      offer(
        [filter, filter, person, node("Слияние"), node("Калькулятор 2", "G-2")],
        "Фильтр 1 → Сумма > 1000", "Фильтр 1 → Продажи", "Продажи 2023 → Продажи за год", "Слияние → Данные по коду", "Сортировка → По дате",
      ),
      inspected,
    )!
    expect(wrong).toMatch(/without guid: «Слияние»/)
    expect(wrong).toMatch(/twice: «Фильтр 1» \(G-1\)/)
    expect(wrong).toMatch(/not in stats\.genericNamedNodeGuids[^;]*: «Продажи 2023» \(G-9\)/)
    expect(wrong).toMatch(/no line[^;]*: «Калькулятор 2» \(G-2\)/)
    expect(wrong).toMatch(/line of no node: «Сортировка → По дате»/)
    expect(wrong).toMatch(/forbidden sign[^:]*: «Сумма > 1000»/)
    expect(wrong).not.toMatch(/not in stats[^;]*Фильтр 1/)
  })

  test("the offer to gather nodes into blocks is one ordinary note beside the names, so an earlier version reads it", () => {
    const node = (label: string, guid: string, module = "Продажи") => ({ label, guid, module })
    const blocks = {
      id: "group-blocks",
      category: "structure",
      kind: "note",
      group: "reading",
      severity: "low",
      title: "Собрать шаги в блоки",
      // A caption can hold the comma that parts the captions.
      evidence: "Подготовка продаж ← Фильтр 1, Город, область, Слияние 1\nРасчёт скидок ← Фильтр 1, Калькулятор 2",
      nodes: [
        node("Фильтр 1", "g-1"), node("Город, область", "g-2"), node("Слияние 1", "g-3"),
        node("Фильтр 1", "g-4", "Скидки"), node("Калькулятор 2", "g-5", "Скидки"),
      ],
      approaches: [{ id: "blocks", label: "Собрать шаги в блоки", description: "Каждый блок станет подмоделью с этим названием." }],
    } satisfies typeof PackageReviewFinding.Type
    const names = {
      ...blocks, id: "tidy-scheme", category: "readability" as const, title: "Навести порядок в схеме",
      evidence: "Фильтр 1 → Продажи за март", nodes: [node("Фильтр 1", "g-1")],
    }
    const validate = (...findings: (typeof PackageReviewFinding.Type)[]) => validateReviewFindings({ ...report, findings }, new Set(["g-1"]))
    const [approach] = blocks.approaches

    expect(groupBlocksFindingId).toBe("group-blocks")
    expect(readPackageReviewReport({ ...report, findings: [names, blocks] })).toEqual({ ...report, findings: [names, blocks] })
    // Nodes that a person named belong to blocks too, unlike the offer of names.
    for (const findings of [[blocks], [names, blocks], [blocks, names, finding]]) expect(validate(...findings)).toBeUndefined()
    expect(validate({ ...blocks, title: names.title })).toBeUndefined()

    for (const id of ["group-blocks", "group-blocks-2", "group_blocks", "GroupBlocks"])
      expect(validate(blocks, { ...blocks, id })).toContain("put all its blocks into the one finding group-blocks")
    for (const wrong of [
      { ...blocks, kind: "fix" as const },
      { ...blocks, kind: undefined },
      { ...blocks, category: "readability" as const },
      { ...blocks, group: undefined },
      { ...blocks, approaches: [approach, { ...approach, id: "other" }] },
      { ...blocks, approaches: [{ ...approach, keep: true }] },
      { ...blocks, nodes: [], evidence: "\n" },
    ])
      expect(validate(wrong as typeof blocks)).toMatch(
        /^Finding group-blocks: .*it needs kind "note", category "structure", group "reading", at least one block and exactly one approach, without keep/,
      )
  })

  test("a refusal of the blocks names everything wrong with them at once", () => {
    const node = (label: string, guid?: string, module?: string) => ({ label, ...(guid && { guid }), ...(module && { module }) })
    const validate = (nodes: ReturnType<typeof node>[], ...lines: string[]) =>
      validateReviewFindings({
        ...report,
        findings: [{
          id: "group-blocks", category: "structure", kind: "note", group: "reading", severity: "low",
          title: "Собрать шаги в блоки", evidence: lines.join("\n"), nodes,
          approaches: [{ id: "blocks", label: "Собрать шаги в блоки", description: "Каждый блок станет подмоделью." }],
        }],
      })
    const wrong = validate(
      [
        node("Импорт, март", "G-1"), node("Фильтр 1"),
        node("Слияние 1", "G-3"), node("Калькулятор 1", "G-4"),
        node("Импорт, март", "g-1", "Продажи"), node("Группировка 1", "G-6", "Скидки"),
        node("Сортировка 1", "G-7"),
        node("Замена 1", "G-8"), node("Замена 2", "G-9"),
        node("Дата 1", "G-10"), node("Дата 2", "G-11"),
        node("Свод 1", "G-12"), node("Свод 2", "G-13"),
      ],
      "Продажи за март ← Импорт, март, Фильтр 1",
      // The third caption is not the node's own, and the blocks after it are still read.
      "Расчёт скидок ← Слияние 1, Калькулятор 7",
      "Скидки > 10 ← Импорт, март, Группировка 1",
      "Порядок строк ← Сортировка 1",
      "← Замена 1, Замена 2",
      "продажи за март ← Дата 1, Дата 2",
      "Свод: Свод 1, Свод 2",
    )!
    expect(wrong).toMatch(/without guid: «Фильтр 1»;/)
    expect(wrong).toMatch(/twice[^:]*: «Импорт, март» \(g-1\);/)
    expect(wrong).toMatch(/does not match nodes[^:]*: «Расчёт скидок ← Слияние 1, Калькулятор 7»;/)
    expect(wrong).toMatch(/in no line[^:]*: «Слияние 1» \(G-3\), «Калькулятор 1» \(G-4\), «Свод 1» \(G-12\), «Свод 2» \(G-13\);/)
    expect(wrong).toMatch(/one node[^:]*: «Порядок строк ← Сортировка 1»;/)
    expect(wrong).toMatch(/different modules[^:]*: «Скидки > 10» \(Продажи, Скидки\);/)
    expect(wrong).toMatch(/no block name[^:]*: «← Замена 1, Замена 2»;/)
    expect(wrong).toMatch(/forbidden sign[^:]*: «Скидки > 10»;/)
    expect(wrong).toMatch(/same name[^:]*: «продажи за март»/)
    expect(wrong).toMatch(/without « ← »[^:]*: «Свод: Свод 1, Свод 2»;/)
    expect(wrong).toEndWith("Repair all of this and send the whole report again.")
    const pair = (guid: string, module?: string) => [node("Фильтр 1", `${guid}-1`, module), node("Слияние 1", `${guid}-2`, module)]
    // The submodel gets the name as it is written.
    for (const name of ["1. Подготовка", "2) Подготовка", "- Подготовка", "• Подготовка", "«Подготовка»"])
      expect(validate(pair("G"), `${name} ← Фильтр 1, Слияние 1`)).toContain("gets this name as it is")
    expect(validate(pair("G"), "Продажи 2026 — «Север» ← Фильтр 1, Слияние 1")).toBeUndefined()
    expect(validate(pair("G"), `${"я".repeat(201)} ← Фильтр 1, Слияние 1`)).toContain("longer than 200")
    const many = Array.from({ length: 51 }, (_, index) => node(`Узел ${index}`, `M-${index}`))
    expect(validate(many, `Подготовка ← ${many.map((item) => item.label).join(", ")}`)).toContain("more than 50 nodes")
    // A name is unique in its scenario only.
    const both = ["Подготовка ← Фильтр 1, Слияние 1", "Подготовка ← Фильтр 1, Слияние 1"]
    expect(validate([...pair("A", "Продажи"), ...pair("B", "Склад")], ...both)).toBeUndefined()
    expect(validate([...pair("A", "Продажи"), ...pair("B", "Продажи")], ...both)).toContain("same name")
    // One wrong thing is named alone.
    expect(validate([node("Фильтр 1", "G-1"), node("Слияние 1", "G-2")], "Продажи ← Слияние 1, Фильтр 1")).toMatch(
      /in the same order\. line that does not match nodes[^;]*; node in no line[^;]*«Слияние 1» \(G-2\)\. Repair/,
    )
  })

  test("the inspection of this package in the conversation tells which captions are default ones", () => {
    const inspect = (path: string, guids: string[], status = "completed") => ({
      type: "assistant" as const,
      content: [{ type: "tool" as const, name: packageInspectTool, state: {
        status, input: { path }, content: [{ type: "text", text: JSON.stringify({ path, stats: { genericNamedNodeGuids: guids } }) }],
      } }],
    })
    const messages = [inspect("/user/a.lgp", ["OLD"]), inspect("/user/a.lgp", ["G-1"]), inspect("/user/b.lgp", ["G-7"]), inspect("/user/a.lgp", [], "error")]
    expect(inspectedDefaults(messages, "/user/a.lgp")).toEqual(new Set(["g-1"]))
    expect(inspectedDefaults(messages, "/user/c.lgp")).toBeUndefined()
    expect(inspectedDefaults([{ type: "user" as const }], "/user/a.lgp")).toBeUndefined()
  })

  test("a fix report names every sent finding once and proves what it calls fixed", () => {
    const sent = { ...plan, selected: [{ findingId: "period", title: "a" }, { findingId: "naming", title: "b" }] }
    const words = { before: "за прошлый месяц", after: "за весь год" }
    const fixed = { findingId: "period", status: "fixed" as const, text: "4 118 строк до и после", checkedBy: "op-check", ...words }
    const failed = { findingId: "naming", status: "failed" as const, text: "Loginom не принял название" }
    const shown = (operationId: string) => operationId === "op-check"
    const validate = (...items: (typeof PackageFixItem.Type)[]) => validateFixReport({ version: 1, items, totalsMissing: "Не считал" }, sent, shown, () => undefined)

    expect(validate(fixed, failed)).toBeUndefined()
    expect(validate(fixed)).toContain("no item for: naming")
    expect(validate(fixed, failed, failed)).toContain("repeated: naming")
    expect(validate(fixed, failed, { ...failed, findingId: "other" })).toContain("other")
    expect(validate({ ...fixed, checkedBy: "op-never-ran" }, failed)).toContain('"unchecked"')
    expect(validate({ findingId: "period", status: "fixed", text: "верю" }, failed)).toContain('"unchecked"')
    expect(validate({ ...fixed, status: "unchecked", checkedBy: "op-never-ran" }, failed)).toBeUndefined()
    expect(validate({ ...fixed, text: "я".repeat(241) }, failed)).toContain("240")

    const record = { version: 1, reviewTurnID: "msg_review", packagePath: "/user/a.lgp", items: [fixed, failed] }
    expect(readPackageFixRecord(record)).toEqual(record as never)
    expect(readPackageFixRecord({ ...record, items: [{ ...fixed, status: "done" }] })).toBeUndefined()
  })

  test("a change is told in words, before and after, and one refusal names every finding without them", () => {
    const ids = ["period", "returns", "naming", tidySchemeFindingId, groupBlocksFindingId]
    const sent = { ...plan, selected: ids.map((findingId) => ({ findingId, title: findingId })) }
    const bare = [
      { findingId: "period", status: "fixed" as const, text: "12 месяцев вместо одного", checkedBy: "op" },
      { findingId: "returns", status: "unchecked" as const, text: "Возвратов в данных нет" },
      { findingId: "naming", status: "failed" as const, text: "Loginom не принял название" },
      { findingId: tidySchemeFindingId, status: "fixed" as const, text: "2 узла получили названия", checkedBy: "op" },
      { findingId: groupBlocksFindingId, status: "unchecked" as const, text: "Собран 1 блок из 2" },
    ]
    const words = { before: "за прошлый месяц", after: "за весь год" }
    const told = (period: object, returns: object = words, rest: object = {}) =>
      validateFixReport({ version: 1, items: bare.map((item, index) => ({ ...item, ...([period, returns][index] ?? rest) })), totalsMissing: "Не считал" }, sent, () => true, () => undefined)

    // A change that failed and the offers have nothing to say here.
    expect(told(words)).toBeUndefined()
    expect(told({}, {})).toMatch(/without before or after: period, returns\..*send the whole report again/)
    expect(told({ before: words.before }, { ...words, after: " " })).toContain("without before or after: period, returns.")
    expect(told({ before: "За год", after: "за год " })).toContain("before and after say the same: period.")
    expect(told({ ...words, before: "я".repeat(121) })).toContain("longer than 120 characters: period.")
    expect(told({ before: "я".repeat(120), after: "ю".repeat(120) })).toBeUndefined()
    expect(told(words, words, { before: "я".repeat(121) })).toContain(`longer than 120 characters: naming, ${tidySchemeFindingId}, ${groupBlocksFindingId}.`)
    // Different faults come back together: a refusal that names one makes the model repair only that one.
    expect(told({}, { before: "по дням", after: "по дням" })).toMatch(/without before or after: period; before and after say the same: returns\./)
  })

  describe("the main numbers of the result", () => {
    const words = { before: "за прошлый месяц", after: "за весь год" }
    const period = { findingId: "period", status: "fixed" as const, text: "12 месяцев вместо одного", ...words, checkedBy: "last" }
    const waved = { findingId: "period", status: "failed" as const, text: "Loginom не принял правку" }
    const names = { findingId: tidySchemeFindingId, status: "fixed" as const, text: "2 узла получили названия", checkedBy: "last" }
    const revenue = { name: "Выручка", before: "4 118", after: "12 640", beforeBy: "first", afterBy: "last" }
    // Where the steps of the fix stand: a read of the original, a read of the finished copy, and one between them.
    const steps: Record<string, NonNullable<ReturnType<NumbersRead>>> = {
      first: { original: true, current: false },
      ahead: { original: false, current: false, unsaved: true },
      behind: { original: false, current: false, behind: true },
      between: { original: false, current: false },
      last: { original: false, current: true },
    }
    const told = (numbers: object, ...items: (typeof PackageFixItem.Type)[]) =>
      validateFixReport(
        { version: 1, items, ...numbers },
        { ...plan, selected: items.map(({ findingId }) => ({ findingId, title: findingId })) },
        (id) => id === "last",
        (id) => steps[id],
      )
    const missing = { totalsMissing: "Сервис курсов не ответил, прежний итог не посчитан" }

    test("are told before and after, or one phrase says why they are not", () => {
      expect(told({ totals: [revenue] }, period)).toBeUndefined()
      expect(told(missing, period)).toBeUndefined()
      expect(told({}, period)).toMatch(/totals is missing.*totalsMissing.*send the whole report again/)
      expect(told({ totals: [], totalsMissing: " " }, period)).toContain("totals is missing")
      expect(told({ totals: [revenue], ...missing }, period)).toContain("not both")
      expect(told({ totalsMissing: "я".repeat(241) }, period)).toContain("240")
      expect(told({}, { ...period, status: "unchecked" })).toContain("totals is missing")
    })

    test("are not asked for when only names and blocks were given, or every change failed", () => {
      expect(told({}, names)).toBeUndefined()
      expect(told({}, waved)).toBeUndefined()
      expect(told({}, waved, names)).toBeUndefined()
    })

    test("are at most five, each with its own name and both values", () => {
      const many = ["Долг", "Просрочка", "Возвраты", "Скидки", "Остаток"].map((name) => ({ ...revenue, name }))
      expect(told({ totals: many }, period)).toBeUndefined()
      expect(told({ totals: [...many, revenue] }, period)).toContain("more than 5 numbers, leave out: «Выручка».")
      expect(told({ totals: [revenue, { ...revenue, name: " выручка" }] }, period)).toContain("the same name twice: « выручка»")
      expect(told({ totals: [{ ...revenue, after: "" }] }, period)).toContain("without name, before or after: «Выручка»")
    })

    test("come from steps that read the original before the first change and the copy after the last one", () => {
      expect(told({ totals: [{ ...revenue, beforeBy: "elsewhere" }] }, period)).toMatch(/beforeBy is no successful step of this fix[^:]*before the review[^:]*totalsMissing[^:]*: «Выручка» \(elsewhere\)/)
      expect(told({ totals: [{ ...revenue, afterBy: "elsewhere" }] }, period)).toMatch(/afterBy is no successful step of this fix[^:]*Loginom refuses[^:]*totalsMissing[^:]*: «Выручка» \(elsewhere\)/)
      // The original can no longer be read in the copy, so the way out is not another run.
      expect(told({ totals: [{ ...revenue, beforeBy: "between" }] }, period)).toMatch(/not before the first change[^:]*totalsMissing[^:]*: «Выручка» \(between\)/)
      expect(told({ totals: [{ ...revenue, afterBy: "first" }] }, period)).toMatch(/not after the last change[^:]*read[^:]*again now with a new operation_id[^:]*Loginom refuses[^:]*totalsMissing[^:]*: «Выручка» \(first\)/)
    })

    test("of a change that is not in the file yet ask for a save, not for another run", () => {
      const refused = told({ totals: [{ ...revenue, afterBy: "ahead" }] }, period)
      expect(refused).toMatch(/not in the file yet[^:]*save the copy[^:]*run nothing[^:]*: «Выручка» \(ahead\)/)
      expect(refused).not.toContain("again now")
    })

    test("from before a change that is done but not in the file ask for a save first, and for one read after it", () => {
      const refused = told({ totals: [{ ...revenue, afterBy: "behind" }] }, period)
      expect(refused).toMatch(/calls done and the file does not have yet[^:]*save the copy[^:]*if its comparison shows that change, read these numbers again[^:]*totalsMissing[^:]*: «Выручка» \(behind\)/)
      expect(refused).not.toMatch(/run nothing|again now/)
    })

    test("come back together with everything else that is wrong, so that one repair is enough", () => {
      const refused = told({ totals: [{ ...revenue, beforeBy: "last", afterBy: "first" }] }, { ...period, before: "", checkedBy: "never" })
      expect(refused).toContain('Finding period: "fixed" needs checkedBy')
      expect(refused).toContain("without before or after: period")
      expect(refused).toContain("not before the first change")
      expect(refused).toContain("not after the last change")
      expect(refused?.match(/send the whole report again/g)).toHaveLength(1)
    })

    test("are left out with the wrong words when the report is taken without them, and the results stay", () => {
      const read = (id: string) => steps[id]
      const taken = (numbers: object, ...items: (typeof PackageFixItem.Type)[]) => withoutWrongDetails({ version: 1, items, ...numbers }, read)
      const { before: _before, after: _after, ...plain } = period
      const good = { version: 1 as const, items: [period, waved, names], totals: [revenue] }
      expect(withoutWrongDetails(good, read)).toEqual(good)
      expect(taken(missing, { ...period, after: " " })).toEqual({ version: 1, items: [plain], ...missing })
      // One wrong number casts doubt on what the others say together: «не изменились» would hide it.
      expect(taken({ totals: [revenue, { ...revenue, name: "Долг", afterBy: "first" }] }, period)).toEqual({ version: 1, items: [period] })
      expect(taken({ totals: [revenue], ...missing }, period)).toEqual({ version: 1, items: [period], totals: [revenue] })
      expect(taken({ totals: [{ ...revenue, beforeBy: "last" }], ...missing }, period)).toEqual({ version: 1, items: [period], ...missing })
      expect(taken({}, { ...plain, text: "я".repeat(300) }).items[0]?.text).toBe(`${"я".repeat(239)}…`)
    })

    test("are compared by the application, and a space between the digits is no change", () => {
      expect(totalChanged(revenue)).toBe(true)
      expect(totalChanged({ before: "8\u00a0275 000", after: "8 275\u202f000" })).toBe(false)
    })

    test("are kept in the record, and a record of an earlier version has none", () => {
      const record = { version: 1, reviewTurnID: "msg_review", packagePath: "/user/a.lgp", items: [period] }
      expect(readPackageFixRecord(record)).toEqual(record as never)
      expect(readPackageFixRecord({ ...record, totals: [revenue] })).toEqual({ ...record, totals: [revenue] } as never)
      expect(readPackageFixRecord({ ...record, ...missing })).toEqual({ ...record, ...missing } as never)
    })
  })

  test("a fix record is read without the words, as earlier versions kept it, and with a field that a later one adds", () => {
    const item = { findingId: "period", status: "fixed" as const, text: "4 118 строк до и после", checkedBy: "op" }
    const record = { version: 1, reviewTurnID: "msg_review", packagePath: "/user/a.lgp", items: [item] }
    expect(readPackageFixRecord(record)).toEqual(record as never)
    expect(readPackageFixRecord({ ...record, later: 1, items: [{ ...item, later: "x" }] })).toEqual(record as never)
  })

  test("the nodes of a finding are taken from the latest review in the conversation", () => {
    const review = (guid: string, status = "completed") => ({
      type: "assistant",
      content: [{ type: "tool", name: packageReviewReportTool, state: { status, input: { ...report, findings: [{ ...finding, id: "period", nodes: [{ label: "Отбор", guid }, { label: "Без номера" }] }] } } }],
    })
    const nodes = reviewedNodes([{ type: "user" }, review("old"), review("g-1"), review("refused", "error")])
    expect(nodes("period")).toEqual(["g-1"])
    expect(nodes("other")).toEqual([])
  })

  test("blocks that already stand from an interrupted fix are reported by giving one of them its own name again", () => {
    const sent = { ...plan, selected: [{ findingId: groupBlocksFindingId, title: "Собрать шаги в блоки" }] }
    const step = (name: string, metadata: object) =>
      ({ type: "tool", id: name, name, state: { status: "completed", input: { operation_id: "same-name" }, metadata } })
    const content = [
      step("loginom_dock_node_apply", { loginom: { v: 1, operationId: "same-name", state: "running" }, loginomPending: true }),
      step("loginom_dock_node_wait", { loginom: { v: 1, operationId: "same-name", state: "settled", status: "SUCCEEDED" } }),
    ]
    const messages = [{ type: "assistant", id: "a", time: { completed: 1 }, content }] as Parameters<typeof stepShown>[0]
    const item = { findingId: groupBlocksFindingId, status: "fixed" as const, text: "7 шагов собраны в 2 блока, пересчитал: 12 строк." }
    const validate = (checkedBy: string) =>
      validateFixReport({ version: 1, items: [{ ...item, checkedBy }] }, sent, (id) => stepShown(messages, id), () => undefined)

    expect(validate("same-name")).toBeUndefined()
    expect(validate("block-of-the-earlier-turn")).toContain('"unchecked"')
  })

  // The card states a number or «Ошибка» only for what the agent calculated on a copy; older reports carry neither.
  test("reads the calculation fields and accepts a number only with a calculated error", () => {
    const calculated = {
      ...report,
      impact: "Отчёт завышает выручку на 96 500 ₽",
      findings: [
        { ...finding, category: "error" as const, group: "total" as const, confirmed: true },
        { ...finding, id: "keep", approaches: [approach, { id: "no", label: "Не менять", description: "Оставить.", keep: true }] },
      ],
    }
    expect(readPackageReviewReport(calculated)).toEqual(calculated)
    expect(validateReviewFindings(calculated)).toBeUndefined()
    expect(validateReviewFindings({ ...report, impact: calculated.impact })).toContain("confirmed")
    expect(validateReviewFindings({ ...report, findings: [{ ...finding, confirmed: true }] })).toContain("category error")
  })

  test("requires unique finding IDs and at least one uniquely identified approach per finding", () => {
    expect(validateReviewFindings({ ...report, findings: [finding, finding] })).toContain(
      `Duplicate finding ID: ${finding.id}`,
    )
    expect(validateReviewFindings({ ...report, findings: [{ ...finding, approaches: [] }] })).toContain(
      "at least one approach",
    )
    expect(validateReviewFindings({ ...report, findings: [{ ...finding, approaches: [approach, approach] }] })).toContain(
      "unique approach IDs",
    )
  })
})

// The model learns the contract from the skills, so their words have to match it.
describe("package review and workflow refactor skills", () => {
  const read = (name: string) => Bun.file(new URL(`../../product/skills/${name}/SKILL.md`, import.meta.url)).text()

  test("a fix is reported by finding, after the save, and the answer does not repeat it", async () => {
    const skill = await read("workflow-refactor")
    expect(skill.indexOf(packageFixReportTool)).toBeGreaterThan(skill.indexOf("package.save_checkpoint"))
    for (const word of ["findingId", "checkedBy", "before", "after", "totals", "beforeBy", "afterBy", "totalsMissing", ...PackageFixStatus.literals]) expect(skill).toContain(`\`${word}\``)
    expect(skill).toMatch(/продолжает прежнее исправление[^\n]*в той же копии/)
    // The card shows the main numbers. A request from the chat has no card, so there the table is the only place for them.
    expect(skill).toMatch(/таблица «Было» и «Стало»[^\n]*больше, чем вошло в `totals`[^\n]*`loginom_package_fix_report` нет/)
    expect(Buffer.byteLength(skill)).toBeLessThanOrEqual(40_000)
  })

  test("a review keeps what it did not see out of the findings and promises only edits the agent makes", async () => {
    const skill = await read("package-review")
    expect(skill).toMatch(/«Не видно: [^\n]*`summary`|`summary`[^\n]*«Не видно: /)
    expect(skill).toMatch(/`note` — улучшение[^\n]*«Исправить тоже»[^\n]*`keep: true`/)
    expect(skill).not.toContain("может быть пустым")
    expect(skill).not.toContain("документирование")
    expect(Buffer.byteLength(skill)).toBeLessThanOrEqual(40_000)
  })

  test("a review reports standard node names as the one offer that the report tool accepts", async () => {
    const skill = await read("package-review")
    const lines = skill.split("\n").filter((line) => line.includes(tidySchemeFindingId) && line.includes("`nodes`"))
    expect(lines).toHaveLength(1)
    const { label, description, ...told } = Object.fromEntries(
      [...lines[0]!.matchAll(/`(\w+): "([^"]+)"`/g)].map(([, name, value]) => [name, value]),
    )
    const offer = readPackageReviewReport({
      ...report,
      findings: [{ ...told, evidence: "Узел14 → Выручка по филиалам", nodes: [{ label: "Узел14", guid: "guid-14" }], approaches: [{ id: "names", label, description }] }],
    })
    expect(offer?.findings).toMatchObject([{ id: tidySchemeFindingId, title: "Навести порядок в схеме" }])
    expect(validateReviewFindings(offer!)).toBeUndefined()
    // The names used to be ordinary findings, one for each node.
    expect(skill).not.toMatch(/`readability` —[^\n]*Узел14/)
    expect(skill).toMatch(/только предложения `tidy-scheme` и `group-blocks`[^\n]*«Замечаний нет»/)
    expect(skill).toMatch(/ровно из `stats\.genericNamedNodeGuids`/)
    expect(lines[0]).toMatch(/`evidence` — полный список «было → станет»/)
    // The rules that the report tool and Loginom hold a name to: a review task cannot open the naming reference.
    expect(skill).toContain('`; | < > " \' \\`')
    expect(skill).toMatch(/`last` —[^\n]*`only` —[^\n]*`count`[^\n]*[Сс]реднее от средних/)
    expect(skill).toMatch(/Узел без `settings` пропусти/)
  })

  test("a review offers logical blocks as the finding that the report tool accepts", async () => {
    const skill = await read("package-review")
    const line = skill.split("\n").find((line) => line.includes(`\`id: "${groupBlocksFindingId}"\``))!
    const { label, description, ...told } = Object.fromEntries(
      [...line.matchAll(/`(\w+): "([^"]+)"`/g)].map(([, name, value]) => [name, value]),
    )
    const evidence = /подписи прежние: «([^»]+)»/.exec(line)![1]!
    const nodes = evidence.split(" ← ")[1]!.split(", ").map((label, index) => ({ label, guid: `guid-${index}`, module: "Модуль1" }))
    const offer = readPackageReviewReport({
      ...report,
      findings: [{ ...told, evidence, nodes, approaches: [{ id: "blocks", label, description }] }],
    })
    expect(offer?.findings).toMatchObject([{ id: groupBlocksFindingId, title: "Собрать шаги в блоки" }])
    expect(validateReviewFindings(offer!)).toBeUndefined()
  })

  test("a review needs no file that its own tools cannot open", async () => {
    // 25.12.2026, end-to-end runs: a review task has no tool that reads a skill's reference.
    expect(permits("package-review", "read")).toBe(false)
    expect(await read("package-review")).not.toContain("](references/")
  })

  test("nodes are named after the other edits, nothing is run for it, and the result adds up", async () => {
    const skill = await read("workflow-refactor")
    const step = skill.slice(skill.indexOf(`Пункт \`${tidySchemeFindingId}\``), skill.indexOf(`Пункт \`${groupBlocksFindingId}\``))
    const order = ["копия сохранена", "ничего не выполняй", "Переименуй", "Сохрани копию"].map((word) => step.indexOf(word))
    expect(order).not.toContain(-1)
    expect(order).toEqual(order.toSorted((a, b) => a - b))
    // A run takes everything before the node: a REST request, a database query or a script would go out for a caption.
    expect(step).not.toContain("execute")
    expect(skill).toMatch(/только порядок в схеме \(`tidy-scheme`, `group-blocks`\)[^\n]*сразу к шагу 6/)
    expect(step).toMatch(/`parameters: \{\}`[^\n]*`finish: "done"`/)
    expect(step).toMatch(/внутри Подмодели — раньше самой Подмодели/)
    expect(step).toMatch(/только если его подпись та же, что в пункте/)
    expect(step).toMatch(/[Дд]оказательство — ответ удавшегося переименования/)
    // Seen in Loginom 7.4.2: a visit to a submodel, not a rename in it, makes the earlier rows unreadable.
    expect(step).toMatch(/[Ее]сли ты заходил в Подмодель[^\n]*вернись[^\n]*не читай/)
    expect(step).toMatch(/назови в итоге[^\n]*в модуле или Подмодели, куда не войти/)
    expect(step).toMatch(/`fixed`[^\n]*14 узлов получили понятные названия\. Ради них расчёт не запускал, формулы и связи не менял\./)
    expect(step).toMatch(/12 из 14 узлов получили понятные названия, «Узел14» и «Фильтр 3» остались прежними/)
    expect(step).toMatch(/`unchecked` — только если работа оборвалась[^\n]*9 узлов из 14/)
    expect(skill).toMatch(/«Исправил N из M[^\n]*`tidy-scheme` и `group-blocks` в N и M не входят[^\n]*запускал ли ты расчёт/)
  })

  test("the naming reference is short and keeps its own rules", async () => {
    const skill = await read("workflow-refactor")
    expect(skill).toContain("](references/naming.md)")
    const naming = await Bun.file(new URL("../../product/skills/workflow-refactor/references/naming.md", import.meta.url)).text()
    expect(Buffer.byteLength(naming)).toBeLessThanOrEqual(3_072)
    const names = naming.split("\n").filter((line) => /^\|.*\|$/.test(line)).slice(2).map((line) => line.split("|").at(-2)!.trim())
    expect(names.length).toBeGreaterThanOrEqual(4)
    for (const name of names) {
      expect(name).toMatch(/^[^;|<>"'`\\]+$/)
      expect(name.split(" ").length).toBeGreaterThanOrEqual(2)
      expect(name.split(" ").length).toBeLessThanOrEqual(5)
    }
  })

  // Hunt p1a (27.12.2026): the person attached the package and its data files, and was asked to put them into Loginom.
  test("the review skill checks an attached package itself and does not ask for its data", async () => {
    const skill = await read("package-review")
    expect(skill).toMatch(/приложен[^\n]*`loginom_package_inspect\(\{ local_package_path \}\)`/)
    expect(skill).toMatch(/файлы данных[^\n]*не загружай/)
    expect(skill).toMatch(/проверка читает настройки[^\n]*не считала/)
    // Hunt p2a: the person also asked to put the files into the folder, which is not the work of this skill.
    expect(skill).toMatch(/загрузить файлы[^\n]*skill `loginom-automation`[^\n]*снова[^\n]*`package-review`/)
    expect(new TextEncoder().encode(skill).length).toBeLessThanOrEqual(17_000)
  })
})

describe("package review and workflow refactor access", () => {
  test("package-review can only use review tools, help, diagnostics and user interaction", () => {
    for (const tool of [
      packageInspectTool,
      packageFindTool,
      packageReviewReportTool,
      "loginom_connection_required",
      "loginom_find",
      "loginom_dock_diagnostics",
      "todowrite",
      "skill",
      "question",
    ])
      expect(permits("package-review", tool)).toBe(true)

    for (const tool of [
      "bash",
      "shell",
      "edit",
      "write",
      "patch",
      "execute",
      "read",
      "subagent",
      "loginom_dock_prepare",
      "loginom_dock_node_apply",
      "loginom_dock_action_run",
      "loginom_dock_node_delete",
      "loginom_dock_node_group",
      "loginom_dock_node_ungroup",
      "loginom_file_admit",
      "loginom_browser_click",
      "dashboard_draft",
      "dashboard_publish",
      "dashboard_delete",
      "dashboard_lookup",
    ])
      expect(permits("package-review", tool)).toBe(false)
  })

  test("workflow-refactor can use automation tools and inspection", () => {
    for (const tool of [
      packageInspectTool,
      packageFindTool,
      "loginom_dock_prepare",
      "loginom_dock_node_apply",
      "loginom_dock_action_run",
      "loginom_dock_node_delete",
      "loginom_dock_node_group",
      "loginom_dock_node_ungroup",
    ])
      expect(permits("workflow-refactor", tool)).toBe(true)

    for (const tool of ["subagent", "dashboard_draft", "dashboard_publish", "dashboard_delete"])
      expect(permits("workflow-refactor", tool)).toBe(false)
  })

  test("the report tool belongs to package-review; inspection and the search by name also work in automation", () => {
    for (const profile of ["default", "loginom-automation", "workflow-refactor", "loginom-dashboard"] as const)
      expect(permits(profile, packageReviewReportTool)).toBe(false)

    for (const tool of [packageInspectTool, packageFindTool]) {
      expect(permits("loginom-automation", tool)).toBe(true)
      expect(permits("default", tool)).toBe(false)
      expect(permits("loginom-dashboard", tool)).toBe(false)
    }
  })

  test("a fix is reported only by a task that works in Loginom, never by a review, a plan or a dashboard", () => {
    for (const profile of ["loginom-automation", "workflow-refactor"] as const)
      expect(permits(profile, packageFixReportTool)).toBe(true)
    for (const profile of ["default", "package-review", "loginom-dashboard"] as const)
      expect(permits(profile, packageFixReportTool)).toBe(false)
    expect(planningCall(packageFixReportTool, {})).toBe(false)
  })

  test("only bundled profile names grant review or refactor access outside dashboard sessions", () => {
    expect(next("default", "package-review")).toBe("package-review")
    expect(next("default", "workflow-refactor")).toBe("workflow-refactor")
    expect(next("package-review", "workflow-refactor")).toBe("workflow-refactor")
    expect(next("workflow-refactor", "package-review")).toBe("package-review")
    expect(next("default", "hub.package-review")).toBe("default")
    expect(next("default", "hub.workflow-refactor")).toBe("default")
    expect(next("loginom-dashboard", "package-review")).toBe("loginom-dashboard")
    expect(next("loginom-dashboard", "workflow-refactor")).toBe("loginom-dashboard")
    expect(next("package-review", "loginom-dashboard")).toBe("package-review")
    expect(next("workflow-refactor", "loginom-dashboard")).toBe("workflow-refactor")
  })
})
