import type { JsonValue, SessionMessageInfo } from "@opencode/client/promise"
import { expect, test, type Locator, type Page } from "@playwright/test"
import { Schema } from "effect"
import {
  fixNumbersSource,
  type PackageFixItem,
  packageFixMarker,
  type PackageFixRecord,
  packageFixReportTool,
  type PackageReviewPlan,
  packageReviewMarker,
  packageReviewPlanMarker,
  type PackageReviewReport,
  packageReviewReportTool,
  readPackageReviewPlan,
} from "../../../loginom-agent/src/package-review-contract"
import { pageMessagesFrom } from "../utils/app"
import { comparedAgain, connectedCopy, copyPrepared, packageChangesState, packageSaved, savedSince, setupPackageChanges } from "../utils/loginom-package-changes"
import { savedPackageFixture } from "../utils/loginom-schema"
import { loginomProductPlugin, loginomSettingsFixture } from "../utils/loginom-settings"
import type { MockServerConfig } from "../utils/mock-server"
import { assistantMessage, sessionID, setupTimeline, textPart, toolPart, userMessage, userText } from "../utils/timeline"

const reviewID = "msg_1001_review"

/** A report or a plan as the conversation keeps it. */
const stored = (value: PackageReviewReport | PackageReviewPlan | PackageFixRecord): JsonValue => JSON.parse(JSON.stringify(value))

const report: PackageReviewReport = {
  version: 1,
  packagePath: "/user/Продажи.lgp",
  packageName: "Продажи.lgp",
  summary: "Прочитаны все узлы. Не видно: по каким ключам соединены справочники.",
  inspectedIn: "headless-browser",
  exportsPresent: [],
  findings: [
    {
      id: "period",
      category: "error",
      kind: "decision",
      group: "total",
      severity: "high",
      title: "Считать 31 марта целиком?",
      evidence: "Условие отбора задано датой без времени.",
      nodes: [{ label: "Период отчёта" }],
      approaches: [
        { id: "days", label: "Да, весь день", description: "Включить все продажи за 31 марта.", recommended: true },
        { id: "keep", label: "Оставить как есть", description: "Не менять условие.", keep: true },
      ],
    },
    {
      id: "returns",
      category: "error",
      kind: "fix",
      group: "total",
      severity: "high",
      title: "Возвраты складываются с продажами",
      evidence: "Сумма берётся по всем строкам.",
      nodes: [{ label: "Выручка" }],
      approaches: [{ id: "minus", label: "Вычесть возвраты", description: "Вычитать строки возврата.", recommended: true }],
    },
    {
      id: "name",
      category: "readability",
      kind: "note",
      group: "reading",
      severity: "low",
      title: "Название «Узел14» ничего не говорит",
      evidence: "Узел складывает выручку.",
      nodes: [{ label: "Узел14" }],
      approaches: [{ id: "rename", label: "Назвать «Выручка по филиалам»", description: "Сменить подпись." }],
    },
    {
      id: "folder",
      category: "structure",
      kind: "note",
      group: "future",
      severity: "low",
      title: "Отчёт сохраняется в общую папку",
      evidence: "Путь выгрузки /shared.",
      nodes: [{ label: "Выгрузка" }],
      approaches: [{ id: "ask", label: "Попросите администратора закрыть папку", description: "Права меняет он.", keep: true }],
    },
  ],
}

const tidy: PackageReviewReport["findings"][number] = {
  id: "tidy-scheme",
  category: "readability",
  kind: "note",
  group: "reading",
  severity: "low",
  title: "Навести порядок в схеме",
  evidence: "Узел14 → Выручка по филиалам\nФильтр 1 → Продажи за март",
  nodes: [{ label: "Узел14", guid: "guid-14" }, { label: "Фильтр 1", guid: "guid-1" }],
  approaches: [{ id: "names", label: "Дать узлам понятные названия", description: "Формулы и связи не изменятся." }],
}

const step = (label: string, index: number) => ({ label, guid: `guid-step-${index}`, module: "Продажи" })

const blocks = (...parts: [name: string, ...labels: string[]][]): PackageReviewReport["findings"][number] => ({
  id: "group-blocks",
  category: "structure",
  kind: "note",
  group: "reading",
  severity: "low",
  title: "Собрать шаги в блоки",
  evidence: parts.map(([name, ...labels]) => `${name} ← ${labels.join(", ")}`).join("\n"),
  nodes: parts.flatMap(([, ...labels]) => labels).map(step),
  approaches: [{ id: "blocks", label: "Собрать шаги в блоки", description: "Каждый блок станет подмоделью с этим названием." }],
})

const gather = blocks(["Подготовка продаж", "Фильтр 1", "Город, область", "Слияние 1"], ["Расчёт скидок", "Калькулятор 1", "Калькулятор 2"])

const reviewOf = (published: PackageReviewReport) => [
  userMessage([userText("Проверь пакет «Продажи»")], { id: "msg_1000_ask", created: 1700000000000 }),
  assistantMessage(
    [
      toolPart("prt_review", packageReviewReportTool, "completed", {}, { output: "ok", metadata: { [packageReviewMarker]: stored(published) } }),
      textPart("prt_review_text", "Проверил пакет.", reviewID),
    ],
    { id: reviewID, parentID: "msg_1000_ask", created: 1700000001000 },
  ),
]

const review = reviewOf(report)

const plan = (ids: string[], reviewed: PackageReviewReport = { ...report, findings: [...report.findings, tidy, gather] }, turnID = reviewID): PackageReviewPlan => ({
  version: 1,
  reviewTurnID: turnID,
  packagePath: report.packagePath,
  packageName: report.packageName,
  mode: "batch",
  selected: reviewed.findings.flatMap((finding) => (ids.includes(finding.id) ? [{
    findingId: finding.id,
    title: finding.title,
    approachId: finding.approaches[0]!.id,
    approachLabel: finding.approaches[0]!.label,
  }] : [])),
  customItems: [],
})

type Numbers = Pick<PackageFixRecord, "totals" | "totalsMissing" | "totalsRead">

/** A round of the fix; `round` tells a further one from the first. */
const fix = (
  { round = 2, ...options }: {
    items?: (typeof PackageFixItem.Type)[]; numbers?: Numbers; completed?: boolean; sent?: string[]; names?: Record<string, string>; round?: number
    /** What a save of the copy in this round says about its comparison. */
    saved?: Record<string, JsonValue>
  } = {},
): SessionMessageInfo[] => [
  {
    ...userMessage([userText("Внеси выбранные улучшения")], { id: `msg_${round}000_fix`, created: 1699999900000 + round * 100000 }),
    metadata: { [packageReviewPlanMarker]: stored(plan(options.sent ?? ["period", "returns", "name"])), displayText: "Внести выбранные улучшения (3): Продажи.lgp" },
  },
  assistantMessage(
    [
      ...Object.entries(options.names ?? {}).map(([node_id, label]) =>
        toolPart(`prt_name_${node_id}`, "loginom_dock_node_apply", "completed",
          { operation_id: node_id, target: { kind: "existing", type: "transform.filter_data", label, ref: { node_id } } },
          { output: "ok", metadata: { loginom: { v: 1, operationId: node_id, state: "settled", status: "SUCCEEDED" } } })),
      ...(options.saved ? [packageSaved(`round_${round}`, options.saved)] : []),
      ...(options.items
        ? [toolPart(`prt_fix_${round}`, packageFixReportTool, "completed", {}, { output: "ok", metadata: { [packageFixMarker]: stored({
            version: 1, reviewTurnID: reviewID, packagePath: report.packagePath, items: options.items, ...options.numbers,
          }) } })]
        : []),
      textPart(`prt_fix_text_${round}`, "Исправил 1 из 3, ваш пакет не тронут", `msg_${round}200_done`),
    ],
    {
      id: `msg_${round}200_done`, parentID: `msg_${round}000_fix`, created: 1699999950000 + round * 100000, completed: options.completed,
    },
  ),
]

const items: (typeof PackageFixItem.Type)[] = [
  { findingId: "period", status: "fixed", text: "4 118 строк до и после", checkedBy: "op-1" },
  { findingId: "returns", status: "unchecked", text: "в данных нет ни одного возврата" },
  { findingId: "name", status: "failed", text: "Loginom не принял новое название" },
]

const sent = Schema.decodeUnknownSync(Schema.Struct({ text: Schema.String, metadata: Schema.Record(Schema.String, Schema.Unknown) }))

async function open(page: Page, messages: SessionMessageInfo[], width = 1280, onRpc?: MockServerConfig["onRpc"], locale = "ru") {
  const prompts: ReturnType<typeof sent>[] = []
  await setupTimeline(page, {
    sessionMessages: messages,
    // By pages from the end, as the service gives them.
    pageMessages: pageMessagesFrom({ [sessionID]: messages }),
    plugins: [loginomProductPlugin],
    locale,
    viewport: { width, height: 900 },
    onPrompt: ({ body }) => void prompts.push(sent(body)),
    onRpc,
  })

  return { prompts, cards: page.locator("[data-loginom-package-review]") }
}

const finding = (card: Locator, id: string) => card.locator(`[data-finding-id="${id}"]`)

async function fits(card: Locator) {
  expect(await card.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
}

for (const width of [1280, 390])
  test(`review card shows every finding and tells the agent's advice from the person's answer at ${width}px`, async ({ page }) => {
    const { prompts, cards } = await open(page, review, width)
    await expect(cards).toHaveCount(1)
    await expect(cards.getByRole("heading", { name: "Нашёл 4 замечания" })).toBeVisible()
    await expect(cards.getByText("Исправлю 2, 2 на заметку.")).toBeVisible()

    for (const item of report.findings) await expect(finding(cards, item.id)).toBeVisible()
    await fits(cards)

    await finding(cards, "name").getByRole("button", { name: "Исправить тоже" }).click()
    await cards.getByRole("button", { name: "Исправить 3" }).click()
    await expect.poll(() => prompts.length).toBe(1)
    expect(prompts[0]!.text).toContain("Аналитик не ответил, действуй по своему совету: Да, весь день")
    expect(prompts[0]!.text).toContain("findingId: name")
    expect(prompts[0]!.metadata[packageReviewPlanMarker]).toMatchObject({
      reviewTurnID: reviewID,
      selected: [{ findingId: "period" }, { findingId: "returns" }, { findingId: "name" }],
    })
  })

for (const width of [1280, 390])
  test(`every finding can go into the fix from its own line, and the numbers follow at ${width}px`, async ({ page }) => {
    const [period, returns, name] = report.findings
    const late = { ...period!, id: "late", title: "Должен ли платёж без суммы вести к проверке?" }
    // The agent asks and advises to leave it, so the finding starts outside the fix.
    const day = { ...period!, approaches: period!.approaches.map((item) => ({ ...item, recommended: item.keep })) }
    const { prompts, cards } = await open(page, reviewOf({ ...report, findings: [returns!, day, late, name!] }), width)
    await expect(cards.getByText("Исправлю 2, 1 оставлю как есть, 1 на заметку.")).toBeVisible()
    await expect(cards.getByText("ваш пакет не изменится. Без ответа: 2, сделаю, как советую.")).toBeVisible()
    await expect(finding(cards, "period")).toContainText("совет агента, вы не ответили")

    await finding(cards, "period").getByRole("button", { name: "Исправить тоже" }).click()
    await expect(finding(cards, "period")).toContainText("Да, весь день · ваш ответ")
    await expect(cards.getByText("Исправлю 3, 1 на заметку.")).toBeVisible()
    await expect(cards.getByText("Без ответа: 1, сделаю, как советую.")).toBeVisible()
    await finding(cards, "name").getByRole("button", { name: "Исправить тоже" }).click()
    await expect(cards.getByText("Исправлю 4.")).toBeVisible()
    await fits(cards)

    await cards.getByRole("button", { name: "Исправить 4" }).click()
    await expect.poll(() => prompts.length).toBe(1)
    expect(prompts[0]!.text).toContain("Решение аналитика: Да, весь день")
    expect(prompts[0]!.metadata[packageReviewPlanMarker]).toMatchObject({
      selected: [{ findingId: "returns" }, { findingId: "period" }, { findingId: "late" }, { findingId: "name" }],
    })
  })

test("a question left as is with more than one way to fix it comes back from its line", async ({ page }) => {
  const [period, returns] = report.findings

  const branch = {
    ...period!,
    id: "branch",
    title: "Что делать с заказами без филиала?",
    approaches: [
      { id: "keep", label: "Оставить как есть", description: "Не менять.", keep: true, recommended: true },
      { id: "drop", label: "Не считать", description: "Убрать их из суммы." },
      { id: "other", label: "Считать отдельно", description: "Вывести строкой «Без филиала»." },
    ],
  }

  const { cards } = await open(page, reviewOf({ ...report, findings: [returns!, period!, branch] }))
  const question = cards.getByRole("group")
  await expect(question).toContainText("Считать 31 марта целиком?")
  await finding(cards, "branch").getByRole("button", { name: "Изменить" }).click()
  await expect(question).toContainText("Что делать с заказами без филиала?")
  await question.getByRole("button", { name: "Считать отдельно" }).click()
  await expect(finding(cards, "branch")).toContainText("Считать отдельно · ваш ответ")
  await expect(cards.getByText("Исправлю 3.")).toBeVisible()
})

for (const width of [1280, 390])
  test(`review card gives each sent finding its result and sends the rest again at ${width}px`, async ({ page }) => {
    const { prompts, cards } = await open(page, [...review, ...fix({ items })], width)
    const card = cards.filter({ has: page.getByText("Отправлено · 3") })
    await expect(card.getByRole("heading", { name: "Исправил 1 из 3" })).toBeVisible()
    await expect(card.getByText("Не всё проверено: заменять исходный пакет рано.")).toBeVisible()
    await expect(finding(card, "period")).toContainText("Исправлено и проверено: 4 118 строк до и после")
    await expect(finding(card, "returns")).toContainText("Изменено, но не проверено: в данных нет ни одного возврата")
    await expect(finding(card, "name")).toContainText("Не вышло: Loginom не принял новое название")
    await expect(finding(card, "folder")).toContainText("Сам не исправлю. Попросите администратора закрыть папку")
    // A record of an earlier version has no numbers, and nothing is said of them.
    await expect(card.getByRole("region", { name: /Числа/ })).toHaveCount(0)
    await fits(card)

    // The news is under the agent's answer; the review above points there and keeps the list a press away.
    const above = cards.filter({ hasText: "Отправлено на исправление: 3. Итог ниже, под ответом агента." })
    await card.hover()
    await expect(async () => {
      await page.mouse.wheel(0, -400)
      await expect(above).toBeVisible({ timeout: 500 })
    }).toPass()
    await expect(above.getByRole("button", { name: /Исправить|Доделать/ })).toHaveCount(0)

    await expect(async () => {
      await page.mouse.wheel(0, 400)
      await expect(card.getByRole("button", { name: "Доделать 2" })).toBeVisible({ timeout: 500 })
    }).toPass()
    await card.getByRole("button", { name: "Доделать 2" }).click()
    await expect.poll(() => prompts.length).toBe(1)
    expect(prompts[0]!.text).toContain("работай в той же рабочей копии и сделанное не повторяй")
    expect(prompts[0]!.text).toContain("В прошлый раз не вышло: Loginom не принял новое название")
    expect(prompts[0]!.metadata[packageReviewPlanMarker]).toMatchObject({
      selected: [{ findingId: "returns" }, { findingId: "name" }],
    })
  })

for (const width of [1280, 390])
  test(`a package with nothing but unclear names has no findings, and one press sends the offer at ${width}px`, async ({ page }) => {
    const { prompts, cards } = await open(page, reviewOf({ ...report, findings: [tidy] }), width)
    await expect(cards.getByRole("heading", { name: "Замечаний нет" })).toBeVisible()
    await expect(cards.getByText("В копии дам узлам понятные названия. Формулы и связи не изменятся.")).toBeVisible()
    await cards.getByRole("button", { name: "Порядок в схеме", exact: true }).click()
    await expect(cards.getByText("Узел14 → Выручка по филиалам")).toBeVisible()
    await expect(cards.getByText("Фильтр 1 → Продажи за март")).toBeVisible()
    await expect(cards.getByText("Узлы: Узел14, Фильтр 1")).toHaveCount(0)
    await expect(cards.getByRole("button", { name: /Исправить/ })).toHaveCount(0)
    await expect(cards.getByText(/Нашёл|на заметку/)).toHaveCount(0)
    await fits(cards)

    await cards.getByRole("button", { name: "Навести порядок в схеме" }).click()
    await expect.poll(() => prompts.length).toBe(1)
    const sentPlan = readPackageReviewPlan(prompts[0]!.metadata[packageReviewPlanMarker])!
    expect(sentPlan.selected.map((item) => item.findingId)).toEqual(["tidy-scheme"])
    expect(prompts[0]!.metadata.displayText).toBe("Навести порядок в схеме: Продажи.lgp")
    await fits(cards)
  })

for (const width of [1280, 390])
  test(`the offer is outside the findings and their number, and joins the fix when it is pressed at ${width}px`, async ({ page }) => {
    const { prompts, cards } = await open(page, reviewOf({ ...report, findings: [tidy, ...report.findings] }), width)
    await expect(cards.getByRole("heading", { name: "Нашёл 4 замечания" })).toBeVisible()
    await expect(cards.getByText("Исправлю 2, 2 на заметку.")).toBeVisible()
    await expect(cards.locator('[data-review-list] [data-finding-id="tidy-scheme"]')).toHaveCount(0)
    await expect(cards.getByRole("button", { name: "Исправить 2" })).toBeEnabled()

    await cards.getByRole("button", { name: "Навести порядок в схеме" }).click()
    await expect(cards.getByRole("button", { name: "Исправить 2 и навести порядок", exact: true })).toBeEnabled()
    await expect(cards.getByText("Исправлю 2, 2 на заметку.")).toBeVisible()
    await expect(cards.getByText("Исправлю · 2")).toBeVisible()
    await finding(cards, "tidy-scheme").getByRole("button", { name: "Убрать" }).click()
    await expect(cards.getByRole("button", { name: "Исправить 2", exact: true })).toBeEnabled()
    await cards.getByRole("button", { name: "Навести порядок в схеме" }).click()
    await expect(finding(cards, "tidy-scheme")).toContainText("Дать узлам понятные названия · вы добавили")
    await fits(cards)
    expect(prompts).toEqual([])

    await cards.getByRole("button", { name: "Исправить 2 и навести порядок" }).click()
    await expect.poll(() => prompts.length).toBe(1)
    const sentPlan = readPackageReviewPlan(prompts[0]!.metadata[packageReviewPlanMarker])!
    expect(sentPlan.selected.map((item) => item.findingId)).toEqual(["period", "returns", "tidy-scheme"])
  })

test("the offer waits for an open question instead of sending the plan past it", async ({ page }) => {
  const question = report.findings[0]!

  const asked = {
    ...question,
    approaches: question.approaches.map((approach) => ({ ...approach, recommended: approach.keep === true })),
  }

  const { prompts, cards } = await open(page, reviewOf({ ...report, findings: [asked, tidy] }))
  await expect(cards.getByText("Вопрос 1 из 1")).toBeVisible()
  await cards.getByRole("button", { name: "Навести порядок в схеме" }).click()
  await expect(finding(cards, "tidy-scheme")).toContainText("вы добавили")
  await expect(cards.getByText("Вопрос 1 из 1")).toBeVisible()
  await cards.getByRole("button", { name: "Да, весь день" }).click()
  await expect(cards.getByRole("button", { name: "Исправить 1 и навести порядок" })).toBeEnabled()
  expect(prompts).toEqual([])
})

const named = { findingId: "tidy-scheme", status: "fixed" as const, text: "2 узла получили понятные названия. Ради них расчёт не запускал, формулы и связи не менял.", checkedBy: "op-2" }

test("the names have a result line of their own, outside «Исправил N из M»", async ({ page }) => {
  const { cards } = await open(page, [
    ...reviewOf({ ...report, findings: [...report.findings, tidy] }),
    ...fix({ items: [...items, named], sent: ["period", "returns", "name", "tidy-scheme"] }),
  ])

  const card = cards.filter({ has: page.getByText("Отправлено · 3") })
  await expect(card.getByRole("heading", { name: "Исправил 1 из 3" })).toBeVisible()
  // Nothing was calculated for the names, so the line does not call them checked.
  await expect(finding(card, "tidy-scheme")).toContainText(named.text)
  await expect(finding(card, "tidy-scheme")).not.toContainText("проверено")
  await expect(card.locator('li[data-finding-id="tidy-scheme"]')).toHaveCount(0)
  await expect(card.getByRole("button", { name: "Навести порядок в схеме" })).toHaveCount(0)
  await expect(card.getByRole("button", { name: "Доделать 2" })).toBeEnabled()
})

test("the opened result shows the names that nodes have now, not the promised ones", async ({ page }) => {
  const text = "1 из 2 узлов получил понятное название, «Фильтр 1» остался прежним: Loginom не дал его сменить."

  const { cards } = await open(page, [
    ...reviewOf({ ...report, findings: [tidy] }),
    ...fix({ items: [{ ...named, text }], sent: ["tidy-scheme"], names: { "guid-14": "Выручка по городам" } }),
  ])

  const card = cards.last()
  await expect(finding(card, "tidy-scheme")).toContainText(text)
  await card.getByRole("button", { name: "Порядок в схеме", exact: true }).click()
  await expect(card.getByText("Узел14 → Выручка по городам")).toBeVisible()
  await expect(card.getByText("Фильтр 1: не переименован")).toBeVisible()
  await expect(card.getByText("Продажи за март")).toHaveCount(0)
})

test("a fix that is not checked still holds the copy back beside the names", async ({ page }) => {
  const { cards } = await open(page, [
    ...reviewOf({ ...report, findings: [...report.findings, tidy] }),
    ...fix({ items: [items[0]!, items[1]!, named], sent: ["period", "returns", "tidy-scheme"] }),
  ])

  await expect(cards.last().getByText("Не всё проверено: заменять исходный пакет рано.")).toBeVisible()
})

test("the top line names the names when nothing else came out", async ({ page }) => {
  const failed = ["period", "returns"].map((findingId) => ({ findingId, status: "failed" as const, text: "Loginom не принял правку" }))

  const { cards } = await open(page, [
    ...reviewOf({ ...report, findings: [...report.findings, tidy] }),
    ...fix({ items: [...failed, named], sent: ["period", "returns", "tidy-scheme"] }),
  ])

  const card = cards.last()
  await expect(card.getByRole("heading", { name: "Навёл порядок в схеме, остальное не вышло" })).toBeVisible()
  await expect(card.getByText("Правки в рабочей копии.", { exact: true })).toBeVisible()
  await expect(card.getByRole("button", { name: "Доделать 2", exact: true })).toBeEnabled()
})

test("the numbers agree while the fixes and the names are in work", async ({ page }) => {
  const { cards } = await open(page, [
    ...reviewOf({ ...report, findings: [...report.findings, tidy] }),
    ...fix({ completed: false, sent: ["period", "returns", "tidy-scheme"] }),
  ])

  await expect(cards.getByText("Исправляю 2 в копии. Ваш пакет не изменится.")).toBeVisible()
  await expect(cards.getByText("В работе · 2")).toBeVisible()
  await expect(finding(cards, "tidy-scheme")).toContainText("Дать узлам понятные названия")
})

for (const [status, text, heading, hint] of [
  ["fixed", named.text, "Навёл порядок в схеме", "Правки в рабочей копии."],
  ["unchecked", "переименовал 9 узлов из 14, дальше связь с Loginom прервалась", "Навёл порядок не до конца",
    "Правки в рабочей копии."],
  ["failed", "узлы лежат в другом модуле", "Порядок навести не вышло", "Правок в рабочей копии нет."],
] as const)
  test(`a round with nothing but names says what came of them: ${status}`, async ({ page }) => {
    const { prompts, cards } = await open(page, [
      ...reviewOf({ ...report, findings: [tidy] }),
      ...fix({ items: [{ ...named, status, text }], sent: ["tidy-scheme"] }),
    ])

    const card = cards.last()
    await expect(card.getByRole("heading", { name: heading })).toBeVisible()
    await expect(card.getByText(hint, { exact: true })).toBeVisible()
    await expect(finding(card, "tidy-scheme")).toContainText(text)
    await expect(card.getByText(/ из 0|· 0/)).toHaveCount(0)
    await expect(card.getByRole("region", { name: /Числа/ })).toHaveCount(0)
    const above = cards.filter({ hasText: "Отправлено: навести порядок в схеме. Итог ниже, под ответом агента." })
    await expect(above).toBeVisible()
    await expect(above.getByRole("button", { name: "Показать замечания" })).toHaveCount(0)

    // Names that cannot be given do not come back as work to finish.
    if (status !== "unchecked") return void (await expect(card.getByRole("button", { name: /Доделать|Исправить|Навести/ })).toHaveCount(0))
    await card.getByRole("button", { name: "Доделать порядок в схеме" }).click()
    await expect.poll(() => prompts.length).toBe(1)
    expect(prompts[0]!.text).toContain(text)
    expect(prompts[0]!.metadata[packageReviewPlanMarker]).toMatchObject({ selected: [{ findingId: "tidy-scheme" }] })
  })

test("the card says that the agent is naming the nodes", async ({ page }) => {
  const { cards } = await open(page, [...reviewOf({ ...report, findings: [tidy] }), ...fix({ completed: false, sent: ["tidy-scheme"] })])
  await expect(cards.getByText("Навожу порядок в копии. Ваш пакет не изменится.")).toBeVisible()
  await expect(finding(cards, "tidy-scheme")).toContainText("Дать узлам понятные названия")
  await expect(cards.getByRole("button", { name: /Навести|Исправить|Доделать/ })).toHaveCount(0)
})

for (const width of [1280, 390])
  test(`names and blocks are one offer that one press sends at ${width}px`, async ({ page }) => {
    const { prompts, cards } = await open(page, reviewOf({ ...report, findings: [gather, tidy] }), width)
    await expect(cards.getByRole("heading", { name: "Замечаний нет" })).toBeVisible()
    await expect(cards.getByText("В копии дам узлам понятные названия и соберу 5 шагов в 2 блока. Формулы не изменятся.")).toBeVisible()
    await expect(cards.getByText(/Нашёл|на заметку|Исправ/)).toHaveCount(0)
    await cards.getByRole("button", { name: "Порядок в схеме", exact: true }).click()
    await expect(cards.getByText("Узел14 → Выручка по филиалам")).toBeVisible()
    await expect(cards.getByText("Подготовка продаж: Фильтр 1, Город, область, Слияние 1")).toBeVisible()
    await expect(cards.getByText("Расчёт скидок: Калькулятор 1, Калькулятор 2")).toBeVisible()
    await expect(cards.getByText(/Узлы: |guid|←/i)).toHaveCount(0)
    await fits(cards)

    await cards.getByRole("button", { name: "Навести порядок в схеме" }).click()
    await expect.poll(() => prompts.length).toBe(1)
    expect(prompts[0]!.metadata[packageReviewPlanMarker]).toMatchObject({
      selected: [{ findingId: "tidy-scheme" }, { findingId: "group-blocks" }],
    })
    expect(prompts[0]!.metadata.displayText).toBe("Навести порядок в схеме: Продажи.lgp")
  })

test("names and blocks join the fix and leave it together, outside its number", async ({ page }) => {
  const { prompts, cards } = await open(page, reviewOf({ ...report, findings: [tidy, ...report.findings, gather] }))
  await expect(cards.getByRole("heading", { name: "Нашёл 4 замечания" })).toBeVisible()
  await expect(cards.getByText("Исправлю 2, 2 на заметку.")).toBeVisible()
  await cards.getByRole("button", { name: "Навести порядок в схеме" }).click()
  await expect(cards.getByText("Дать узлам понятные названия. Собрать шаги в блоки · вы добавили")).toBeVisible()
  await expect(cards.getByText("Исправлю · 2")).toBeVisible()
  await finding(cards, "tidy-scheme").getByRole("button", { name: "Убрать" }).click()
  await expect(cards.getByRole("button", { name: "Исправить 2", exact: true })).toBeEnabled()
  await cards.getByRole("button", { name: "Навести порядок в схеме" }).click()
  // One word of the person's own is about the whole offer.
  await cards.getByRole("button", { name: "Порядок в схеме", exact: true }).click()
  await cards.getByRole("textbox", { name: "Уточнить своими словами" }).fill("без сокращений")
  expect(prompts).toEqual([])
  await cards.getByRole("button", { name: "Исправить 2 и навести порядок" }).click()
  await expect.poll(() => prompts.length).toBe(1)
  expect(prompts[0]!.metadata[packageReviewPlanMarker]).toMatchObject({
    selected: [{ findingId: "period" }, { findingId: "returns" }, { findingId: "tidy-scheme", note: "без сокращений" }, { findingId: "group-blocks", note: "без сокращений" }],
  })
})

const labels = (count: number, from = 0) => Array.from({ length: count }, (_, index) => `Узел ${from + index}`)

for (const [told, offer] of [
  ["В копии соберу 21 шаг в 1 блок. Формулы не изменятся.", blocks(["Подготовка", ...labels(21)])],
  ["В копии соберу 22 шага в 11 блоков. Формулы не изменятся.",
    blocks(...Array.from({ length: 11 }, (_, index): [string, ...string[]] => [`Блок ${index}`, ...labels(2, index * 2)]))],
] as const)
  test(`an offer of nothing but blocks speaks of blocks alone: ${told}`, async ({ page }) => {
    const { cards } = await open(page, reviewOf({ ...report, findings: [offer] }))
    await expect(cards.getByRole("heading", { name: "Замечаний нет" })).toBeVisible()
    await expect(cards.getByText(told, { exact: true })).toBeVisible()
    await expect(cards.getByRole("button", { name: "Навести порядок в схеме" })).toBeEnabled()
  })

const gathered = { findingId: "group-blocks", status: "fixed" as const, text: "5 шагов собраны в 2 блока, формулы и связи прежние.", checkedBy: "op-3" }

test("names and blocks have a result each, and only the unfinished one goes on", async ({ page }) => {
  const text = "собрал 1 блок из 2, дальше связь с Loginom прервалась"

  const { prompts, cards } = await open(page, [
    ...reviewOf({ ...report, findings: [tidy, gather] }),
    ...fix({ items: [named, { ...gathered, status: "unchecked", text }], sent: ["tidy-scheme", "group-blocks"], names: { "guid-14": "Выручка по городам" } }),
  ])

  const card = cards.last()
  await expect(card.getByRole("heading", { name: "Навёл порядок не до конца" })).toBeVisible()
  await expect(card.getByText("Правки в рабочей копии.", { exact: true })).toBeVisible()
  await expect(finding(card, "tidy-scheme")).toHaveText(`Названия · ${named.text}`)
  await expect(finding(card, "group-blocks")).toHaveText(`Блоки · Сделано не всё: ${text}`)
  await expect(card.getByText(/ из 0|· 0/)).toHaveCount(0)
  await card.getByRole("button", { name: "Порядок в схеме", exact: true }).click()
  await expect(card.getByText("Узел14 → Выручка по городам")).toBeVisible()
  // The steps at hand do not tell which blocks came out, so the list stays what it was: a promise.
  await expect(card.getByText("Предлагал блоки:")).toBeVisible()
  await expect(card.getByText("Подготовка продаж: Фильтр 1, Город, область, Слияние 1")).toBeVisible()
  await expect(cards.filter({ hasText: "Отправлено: навести порядок в схеме. Итог ниже, под ответом агента." })).toBeVisible()
  await card.getByRole("button", { name: "Доделать порядок в схеме" }).click()
  await expect.poll(() => prompts.length).toBe(1)
  expect(prompts[0]!.text).toContain(`В прошлый раз сделано не всё: ${text}`)
  expect(prompts[0]!.metadata[packageReviewPlanMarker]).toMatchObject({ selected: [{ findingId: "group-blocks" }] })
})

test("blocks that Loginom refused are told beside the fixes and do not come back", async ({ page }) => {
  const { cards } = await open(page, [
    ...reviewOf({ ...report, findings: [...report.findings, tidy, gather] }),
    ...fix({
      items: [items[0]!, { ...items[0]!, findingId: "returns" }, named, { ...gathered, status: "failed", text: "на границе блока больше четырёх связей" }],
      sent: ["period", "returns", "tidy-scheme", "group-blocks"],
    }),
  ])

  const card = cards.last()
  await expect(card.getByRole("heading", { name: "Исправил 2 из 2" })).toBeVisible()
  await expect(finding(card, "group-blocks")).toHaveText("Блоки · Не вышло: на границе блока больше четырёх связей")
  await expect(card.getByRole("button", { name: /Доделать|Навести/ })).toHaveCount(0)
})

test("the top line does not call the diagram tidy when only the names came out", async ({ page }) => {
  const { cards } = await open(page, [
    ...reviewOf({ ...report, findings: [tidy, gather] }),
    ...fix({ items: [named, { ...gathered, status: "failed", text: "на границе блока больше четырёх связей" }], sent: ["tidy-scheme", "group-blocks"] }),
  ])

  const card = cards.last()
  await expect(card.getByRole("heading", { name: "Навёл порядок не до конца" })).toBeVisible()
  await expect(card.getByRole("button", { name: /Доделать|Навести/ })).toHaveCount(0)
})

test("the numbers leave the names and the blocks out while they are in work", async ({ page }) => {
  const { cards } = await open(page, [
    ...reviewOf({ ...report, findings: [...report.findings, tidy, gather] }),
    ...fix({ completed: false, sent: ["period", "returns", "tidy-scheme", "group-blocks"] }),
  ])

  await expect(cards.getByText("Исправляю 2 в копии. Ваш пакет не изменится.")).toBeVisible()
  await expect(cards.getByText("В работе · 2")).toBeVisible()
  await expect(finding(cards, "tidy-scheme")).toHaveText("Дать узлам понятные названия")
  await expect(finding(cards, "group-blocks")).toHaveText("Собрать шаги в блоки")
})

test("blocks that were not sent with the names are still offered after them", async ({ page }) => {
  const { cards } = await open(page, [...reviewOf({ ...report, findings: [tidy, gather] }), ...fix({ items: [named], sent: ["tidy-scheme"] })])
  const card = cards.last()
  await expect(finding(card, "tidy-scheme")).toHaveText(named.text)
  await expect(finding(card, "group-blocks")).toContainText("В копии соберу 5 шагов в 2 блока. Формулы не изменятся.")
  await expect(card.getByRole("button", { name: "Навести порядок в схеме" })).toBeEnabled()
})

test("review card follows the fix while the agent works", async ({ page }) => {
  const { cards } = await open(page, [...review, ...fix({ completed: false })])
  await expect(cards).toHaveCount(1)
  await expect(cards.getByText("Исправляю 3 в копии. Ваш пакет не изменится.")).toBeVisible()
  await expect(finding(cards, "returns")).toContainText("Вычесть возвраты")
  await expect(finding(cards, "folder")).toBeVisible()
  await expect(cards.getByRole("button", { name: /Исправить|Доделать/ })).toHaveCount(0)
})

const total = (name: string, before: string, after: string) => ({ name, before, after, beforeBy: "op-1", afterBy: "op-2" })

const [kept, other] = [total("Просроченная задолженность", "3 670 000", "3670000"), total("Долг", "8 275 000", "8 120 400")]

const resultNumbers = {
  ru: {
    same: "Числа результата: не изменились", changed: "Числа результата: изменились", missing: "Числа результата: сравнить не удалось",
    read: {
      before: "До правок прочитаны узлы: Сводка, Итоги. После последней правки чисел этих узлов в готовой копии нет.",
      both: "И до правок, и после прочитаны узлы: Сводка, Итоги. Главных чисел агент не назвал.",
    },
    said: (reason: string) => `По словам агента: ${reason}`,
    columns: ["Показатель", "Было", "Стало"],
  },
  en: {
    same: "Result numbers: unchanged", changed: "Result numbers: changed", missing: "Result numbers: could not be compared",
    read: {
      before: "Nodes read before the changes: Сводка, Итоги. The finished copy has no numbers of these nodes after the last change.",
      both: "Nodes read both before and after the changes: Сводка, Итоги. The agent did not give the main numbers.",
    },
    said: (reason: string) => `The agent says: ${reason}`,
    columns: ["Measure", "Before", "After"],
  },
}

for (const [width, locale] of [[1440, "ru"], [390, "ru"], [390, "en"]] as const) {
  const words = resultNumbers[locale]

  const shown = async (page: Page, numbers: Numbers, name: string) => {
    const { cards } = await open(page, [...review, ...fix({ items, numbers })], width, undefined, locale)
    const block = cards.last().getByRole("region", { name, exact: true })
    await expect(block).toBeVisible()
    await fits(cards.last())

    return block
  }

  const said = (before: string, after: string) => (width === 390 ? [`${words.columns[1]} ${before}`, `${words.columns[2]} ${after}`] : [before, after])

  test(`the card says at once that the numbers of the result are the same at ${width}px in ${locale}`, async ({ page }) => {
    const block = await shown(page, { totals: [kept] }, words.same)
    await expect(block.getByRole("columnheader")).toHaveText(words.columns)
    await expect(block.getByRole("rowheader")).toHaveText([kept.name])
    await expect(block.getByRole("cell")).toHaveText(said(kept.before, kept.after), { useInnerText: true })
  })

  test(`the numbers that changed come first at ${width}px in ${locale}`, async ({ page }) => {
    const long = total(`Сумма_${"просроченной_задолженности_".repeat(5)}`, "12345678901234567890".repeat(4), "1 234 567 890 123 456 789 012 345 678 901 234 567 890")
    const block = await shown(page, { totals: [kept, other, long] }, words.changed)
    await expect(block.getByRole("rowheader")).toHaveText([other.name, long.name, kept.name])
    await expect(block.getByRole("row", { name: other.name }).getByRole("cell")).toHaveText(said(other.before, other.after), { useInnerText: true })
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  })

  test(`the card says why the numbers could not be compared at ${width}px in ${locale}`, async ({ page }) => {
    // Here the numbers before are known, and it is those after that nobody read.
    const totalsMissing = "Loginom отказал в расчёте после правок, новые итоги не прочитаны"
    const block = await shown(page, { totalsMissing }, words.missing)
    await expect(block.getByText(totalsMissing, { exact: true })).toBeVisible()
    await expect(block.getByRole("table")).toHaveCount(0)
  })

  test(`the card names the nodes that were read and what the agent says when the report has no numbers at ${width}px in ${locale}`, async ({ page }) => {
    const nodes = ["Сводка", "Итоги"]
    const totalsMissing = "Сервис курсов не ответил"

    for (const after of [false, true]) {
      const block = await shown(page, { totalsRead: { nodes, after }, totalsMissing }, words.missing)
      await expect(block.getByRole("paragraph")).toHaveText([words.read[after ? "both" : "before"], words.said(totalsMissing)])
    }

    // The agent's reason was left out: the steps disprove it.
    const block = await shown(page, { totalsRead: { nodes, after: false } }, words.missing)
    await expect(block.getByRole("paragraph")).toHaveText([words.read.before])
  })
}

test("the numbers of an earlier round are not passed off as the present ones", async ({ page }) => {
  // The first round read them, and the next one ended without a word on what it changed.
  const { cards } = await open(page, [...review, ...fix({ items, numbers: { totals: [kept] } }), ...fix({ round: 3 })])
  await expect(cards.last().getByRole("heading", { name: "Агент не сдал итог по пунктам" })).toBeVisible()
  await expect(cards.last().getByRole("region", { name: /Числа/ })).toHaveCount(0)
})

test("the numbers of a copy that was saved again after the report give way to the reason", async ({ page }) => {
  const reminder: SessionMessageInfo = { id: "msg_2300_note", type: "synthetic", text: "", time: { created: 1700000160000 }, metadata: { source: fixNumbersSource } }

  const answer = assistantMessage([textPart("prt_on", "Готово, всё верно.", "msg_2400_on")], { id: "msg_2400_on", parentID: "msg_2000_fix", created: 1700000170000 })
  const { cards } = await open(page, [...review, ...fix({ items, numbers: { totals: [kept] } }), reminder, answer])
  const block = cards.last().getByRole("region", { name: resultNumbers.ru.missing, exact: true })
  await expect(block.getByRole("paragraph")).toHaveText(["Числа из отчёта агента — не от сохранённой копии: она изменилась после отчёта или не сохранилась. Новых чисел в отчёте нет."])
  await expect(cards.last().getByRole("table")).toHaveCount(0)
  // What came of each finding stands.
  await expect(cards.last().getByRole("heading", { name: "Исправил 1 из 3, ещё 1 без проверки" })).toBeVisible()
})

test("the numbers are not shown while the agent works on the next round", async ({ page }) => {
  const { cards } = await open(page, [...review, ...fix({ items, numbers: { totals: [kept] } }), ...fix({ round: 3, completed: false })])
  await expect(cards.getByText("Исправляю 3 в копии. Ваш пакет не изменится.")).toBeVisible()
  await expect(page.getByRole("region", { name: /Числа/ })).toHaveCount(0)
})

test("the review above opens the numbers together with the result", async ({ page }) => {
  const { cards } = await open(page, [...review, ...fix({ items, numbers: { totals: [other] } })])
  // Both cards at once: the conversation draws only what is in sight.
  await page.setViewportSize({ width: 1280, height: 2400 })
  await expect(cards).toHaveCount(2)
  const above = cards.filter({ hasText: "Отправлено на исправление: 3. Итог ниже, под ответом агента." })
  await expect(page.getByRole("region", { name: /Числа/ })).toHaveCount(1)
  await expect(above.getByRole("region", { name: /Числа/ })).toHaveCount(0)
  await above.getByRole("button", { name: "Показать замечания" }).click()
  await expect(above.getByRole("region", { name: resultNumbers.ru.changed })).toBeVisible()
})

test("review card says that the agent gave no result instead of calling it done", async ({ page }) => {
  const { cards } = await open(page, [...review, ...fix()])
  const card = cards.last()
  await expect(card.getByRole("heading", { name: "Агент не сдал итог по пунктам" })).toBeVisible()
  await expect(finding(card, "period")).toContainText("Агент не сообщил, что вышло")
  await expect(card.getByRole("button", { name: "Доделать 3" })).toBeEnabled()
})

test("the card says so when the agent gave no result for the names", async ({ page }) => {
  const { cards } = await open(page, [...reviewOf({ ...report, findings: [tidy] }), ...fix({ sent: ["tidy-scheme"] })])
  const card = cards.last()
  await expect(card.getByRole("heading", { name: "Агент не сдал итог по пунктам" })).toBeVisible()
  await expect(finding(card, "tidy-scheme")).toContainText("Агент не сообщил, что вышло")
  await expect(card.getByRole("button", { name: "Доделать порядок в схеме" })).toBeEnabled()
})

test("review card keeps its result in a long conversation loaded from its end", async ({ page }) => {
  const talk = Array.from({ length: 40 }, (_, index) => {
    const asked = `msg_15${String(index).padStart(2, "0")}_ask`
    const answered = `msg_15${String(index).padStart(2, "0")}_told`
    const created = 1700000010000 + index * 10

    return [
      userMessage([userText(`Вопрос ${index}`)], { id: asked, created }),
      assistantMessage([textPart(`prt_talk_${index}`, "Подробный ответ. ".repeat(60), answered)], { id: answered, parentID: asked, created: created + 1 }),
    ]
  }).flat()

  const { cards } = await open(page, [...review, ...talk, ...fix({ items })])
  await expect(cards.last().getByRole("heading", { name: "Исправил 1 из 3" })).toBeVisible()
  await expect(finding(cards.last(), "folder")).toBeVisible()
})

test("the copy's card names an edit the agent has not checked before the copy is saved", async ({ page }) => {
  const checked = { findingId: "period", status: "fixed" as const, text: "4 118 строк до и после", checkedBy: "op-1" }

  const { card } = await setupPackageChanges(page, {
    fixed: [checked, { findingId: "returns", status: "unchecked", text: "вычитание возвратов" }],
  })

  await expect(card.getByRole("button", { name: "Сохранить новой версией" })).toBeEnabled()
  await expect(card.getByRole("note")).toHaveText(
    "Агент изменил, но не проверил: «вычитание возвратов». Проверьте это в копии, прежде чем заменять исходный пакет.",
  )
})

test("the copy's card has no warning when every edit is checked", async ({ page }) => {
  const { card } = await setupPackageChanges(page, {
    fixed: [{ findingId: "period", status: "fixed", text: "4 118 строк до и после", checkedBy: "op-1" }],
  })

  await expect(card.getByRole("button", { name: "Сохранить новой версией" })).toBeEnabled()
  await expect(card.getByRole("note")).toHaveCount(0)
})

/** A finding about these nodes of the compared package, as the review names them. */
const about = (id: string, title: string, ...nodes: PackageReviewReport["findings"][number]["nodes"]): PackageReviewReport["findings"][number] => ({
  id,
  category: "error",
  kind: "fix",
  group: "total",
  severity: "high",
  title,
  evidence: `Почему это ошибка: ${title.toLowerCase()}.`,
  nodes,
  approaches: [{ id: "fix", label: "Исправить", description: "Внести правку в узел.", recommended: true }],
})

const empty = about("empty", "Продажи без цены попадают в итог", { label: "Фильтр по дате", guid: "filter" })

const source = about("source", "Столбцы файла читаются не по той запятой", { label: "Импорт продаж", guid: "import" })

const totals = about("totals", "Итог считается по старым ставкам", { label: "Ставки", guid: "rates" })

const unnamed = about("unnamed", "Возвраты складываются с продажами", { label: "Выручка" })

const comparedID = "msg_0901_review"

/** The turn of a fix with the copy that it saved. The review says `/user`, and the comparison has the folder's own name. */
function fixedCopy(
  page: Page,
  findings: PackageReviewReport["findings"],
  { items, sent = findings.map((finding) => finding.id), earlier, ...options }: Omit<NonNullable<Parameters<typeof setupPackageChanges>[1]>, "fixed" | "reviewed"> & {
    items?: (typeof PackageFixItem.Type)[]
    sent?: string[]
    /** A round before this one, in a copy of its own. */
    earlier?: { item: typeof PackageFixItem.Type; copy: string }
  },
) {
  const published = { ...report, findings }

  return setupPackageChanges(page, {
    ...options,
    fixed: items,
    reviewed: {
      turnID: comparedID,
      messages: [
        userMessage([userText("Проверь пакет «Продажи»")], { id: "msg_0900_ask", created: 1699999990000 }),
        assistantMessage(
          [
            toolPart("prt_review", packageReviewReportTool, "completed", {}, { output: "ok", metadata: { [packageReviewMarker]: stored(published) } }),
            textPart("prt_review_text", "Проверил пакет.", comparedID),
          ],
          { id: comparedID, parentID: "msg_0900_ask", created: 1699999991000 },
        ),
        ...(earlier ? [
          {
            ...userMessage([userText("Внеси выбранные улучшения")], { id: "msg_0902_fix", created: 1699999992000 }),
            metadata: { [packageReviewPlanMarker]: stored(plan([earlier.item.findingId], published, comparedID)) },
          },
          assistantMessage([
            copyPrepared("earlier", earlier.copy),
            packageSaved("earlier", { loginomCopyReviewSkipped: "too_large" }, earlier.copy),
            toolPart("prt_earlier_report", packageFixReportTool, "completed", {}, { output: "ok", metadata: { [packageFixMarker]: stored({
              version: 1, reviewTurnID: comparedID, packagePath: report.packagePath, items: [earlier.item],
            }) } }),
            textPart("prt_earlier_text", "Исправил.", "msg_0903_done"),
          ], { id: "msg_0903_done", parentID: "msg_0902_fix", created: 1699999993000 }),
        ] : []),
        {
          ...userMessage([userText("Внеси выбранные улучшения")]),
          metadata: { [packageReviewPlanMarker]: stored(plan(sent, published, comparedID)), displayText: "Внести выбранные улучшения: Продажи.lgp" },
        },
      ],
    },
  })
}

/** The card under the fix, not the one under the review itself. */
const resultCard = (page: Page) => page.locator("[data-loginom-package-review]").last()

const emptyFixed = {
  findingId: "empty", status: "fixed" as const, text: "120 строк было, 108 стало", checkedBy: "op-1",
  before: "считались все продажи", after: "продажи без цены отброшены",
}

const sourceUnchecked = {
  findingId: "source", status: "unchecked" as const, text: "Loginom не дал перечитать файл",
  before: "столбцы делила точка с запятой", after: "столбцы делит запятая",
}

const totalsFixed = {
  findingId: "totals", status: "fixed" as const, text: "итог пересчитан", checkedBy: "op-2",
  before: "ставки 2024 года", after: "ставки 2025 года",
}

const unnamedFixed = {
  findingId: "unnamed", status: "fixed" as const, text: "возвраты вычтены", checkedBy: "op-3",
  before: "возвраты прибавлялись", after: "возвраты вычитаются",
}

/** The comparison does not read every setting of a node, so it speaks for itself and not of the file. */
const noEdits = "Сравнение файлов не нашло правок в узлах этого пункта."

for (const width of [1440, 390])
  test(`each finding says what was and what is, and the settings are one press below at ${width}px`, async ({ page }) => {
    await fixedCopy(page, [empty, source, totals, unnamed], {
      review: "changes", width, items: [emptyFixed, sourceUnchecked, totalsFixed, unnamedFixed],
    })
    const card = resultCard(page)
    await expect(card.getByRole("heading", { name: "Исправил 3 из 4, ещё 1 без проверки" })).toBeVisible()
    // What came of the fix, and only then what to do with the copy.
    await expect(page.locator("[data-loginom-package-review], [aria-label=\"Изменения пакета\"]").last()).toHaveAccessibleName("Изменения пакета")

    for (const { findingId, before, after } of [emptyFixed, sourceUnchecked, totalsFixed, unnamedFixed]) {
      await expect(finding(card, findingId).getByRole("term")).toHaveText(["Было", "Стало"])
      await expect(finding(card, findingId).getByRole("definition")).toHaveText([before, after])
      // One place to open, not a list inside a list.
      await expect(finding(card, findingId).getByRole("button")).toHaveCount(1)
    }

    await expect(finding(card, "source")).toContainText("Изменено, но не проверено: Loginom не дал перечитать файл")
    await expect(card.getByRole("table")).toHaveCount(0)

    const setting = finding(card, "source").getByRole("button", { name: "Что изменилось в узле «Импорт продаж»" })
    await expect(setting).toHaveAccessibleDescription(source.title)
    await setting.press("Enter")
    await expect(setting).toHaveAttribute("aria-expanded", "true")
    await expect(setting).toBeFocused()
    // Only what changed, from the two files, and the facts of the review after it.
    const row = finding(card, "source").getByRole("row", { name: /^Разделитель столбцов/ })
    await expect(row.getByRole("cell")).toHaveText(
      width === 390 ? ["Было: точка с запятой (;)", "Стало: запятая (,)"] : ["точка с запятой (;)", "запятая (,)"], { useInnerText: true })
    await expect(finding(card, "source").getByText("не менялось")).toHaveCount(0)
    await expect(finding(card, "source").getByText(source.evidence)).toBeVisible()

    await finding(card, "empty").getByRole("button", { name: "Что изменилось в узлах · 2" }).click()
    await expect(finding(card, "empty").getByRole("listitem")).toContainText(["Проверка пустых значений", "Фильтр по дате"])

    // The files answer for the agent: this node is what it was, and nothing is claimed of a node without a GUID.
    await expect(finding(card, "totals")).toContainText(noEdits)
    await expect(card.getByText(noEdits)).toHaveCount(1)
    await expect(finding(card, "totals").getByRole("button", { name: "Подробности замечания" })).toHaveAttribute("aria-expanded", "false")

    const others = card.getByRole("button", { name: "Другие изменения в копии (2)" })
    await expect(others).toHaveAttribute("aria-expanded", "false")
    await others.click()
    await expect(card.getByRole("list", { name: "Другие изменения в копии" }).getByRole("listitem"))
      .toContainText(["Промежуточная выгрузка", "Выручка по регионам"])
    await fits(card)
  })

test("a record without the agent's words shows the settings themselves, three lines at once", async ({ page }) => {
  const { before: _before, after: _after, ...old } = emptyFixed
  await fixedCopy(page, [empty, source], { review: "changes", items: [old, { ...sourceUnchecked, before: "", after: " " }] })
  const card = resultCard(page)
  await expect(card.getByRole("term")).toHaveCount(0)
  // The second finding has one line in all, so nothing is left for the button but the facts of the review.
  await expect(finding(card, "source").getByRole("row", { name: /^Разделитель столбцов/ })).toBeVisible()
  await expect(finding(card, "source").getByRole("button", { name: "Подробности замечания" })).toBeVisible()

  const lines = finding(card, "empty").getByRole("rowheader")
  await expect(lines).toHaveText(["Имя", "Условие", "Вход «Входной источник данных»"])
  await finding(card, "empty").getByRole("button", { name: "Остальные изменения" }).click()
  await expect(lines).toHaveText([
    "Имя", "Условие", "Вход «Входной источник данных»",
    "Выход «Соответствуют условию»", "Выход «Не соответствуют условию»", "Выход «Соответствуют условию»",
  ])
})

const further = "Остальные правки копии — ниже, в списке «Другие изменения в копии»."

test("a finding whose nodes are as they were points to the edits of the copy that belong to no finding", async ({ page }) => {
  await fixedCopy(page, [totals], { review: "changes", items: [totalsFixed] })
  await expect(finding(resultCard(page), "totals")).toContainText(`${noEdits} ${further}`)
  await expect(resultCard(page).getByRole("button", { name: /^Другие изменения в копии/ })).toBeVisible()
})

test("a finding whose nodes are as they were points nowhere when every edit of the copy has its finding", async ({ page }) => {
  const changed = { ...source, nodes: [{ label: "Импорт продаж", guid: "fc23ee66-98eb-4909-97f6-ec3cf3ccb07d" }] }
  await fixedCopy(page, [changed, totals], { review: "encoding", items: [sourceUnchecked, totalsFixed] })
  await expect(finding(resultCard(page), "totals")).toContainText(noEdits)
  await expect(resultCard(page).getByText(further)).toHaveCount(0)
})

test("a new name alone does not pass for a fix, unless the name was the finding", async ({ page }) => {
  const node = { label: "Все товарные строки", guid: "fb12eb1c-3a45-42b6-9bd2-2b3dea38de4e" }
  const wrong = about("rows", "Строки считаются дважды", node)
  const name = { ...about("caption", "Название не говорит, какие это строки", node), category: "readability" as const, group: "reading" as const }
  await fixedCopy(page, [wrong, name], {
    review: "union", items: [{ ...totalsFixed, findingId: "rows" }, { ...totalsFixed, findingId: "caption" }],
  })
  const card = resultCard(page)
  const same = "Сравнение файлов нашло только новые названия или место узлов этого пункта."
  await expect(finding(card, "rows")).toContainText(same)
  await expect(finding(card, "caption")).toBeVisible()
  await expect(card.getByText(same)).toHaveCount(1)
})

test("a changed setting whose values cannot be shown is still called changed", async ({ page }) => {
  await fixedCopy(page, [{ ...source, nodes: [{ label: "Импорт продаж", guid: "fc23ee66-98eb-4909-97f6-ec3cf3ccb07d" }] }], {
    review: "encoding", items: [sourceUnchecked],
  })
  const row = finding(resultCard(page), "source")
  await row.getByRole("button", { name: "Что изменилось в узле «Импорт продаж»" }).click()
  await expect(row.getByText("Настройка изменена, показать её значения не могу.")).toBeVisible()
  await expect(row).not.toContainText(noEdits)
})

const compareOnSchema = { name: "Сравнить на схеме", exact: true }

const back = (page: Page) => page.getByRole("button", { name: "Вернуться к разговору" })

const copyCard = (page: Page) => page.getByRole("region", { name: "Изменения пакета" })

const sameFiles = "Сравнение не нашло правок в узлах, связях и настройках сценария. Подключения не сравниваются."

const importChanged = { name: "Что изменилось в узле «Импорт продаж»" }

const compareAgain = (page: Page) => page.getByRole("button", { name: "Сравнить ещё раз" })

test("the settings of an earlier comparison are not passed off as the present ones", async ({ page }) => {
  await fixedCopy(page, [source, totals], { review: "changes", reviewDeferred: true, items: [sourceUnchecked, totalsFixed] })
  const card = resultCard(page)
  await expect(card.getByRole("note")).toHaveText("Настройки ниже показаны по прежнему сравнению.")
  await expect(finding(card, "source").getByRole("button", importChanged)).toBeVisible()
  // What a later save did to the other nodes is not known.
  await expect(card.getByText(noEdits)).toHaveCount(0)
  // Why there is no newer one is said once, beside the button that compares again.
  await expect(page.getByText(/сравнение не закончилось|сравнить не удалось/)).toHaveCount(1)
  await expect(page.getByRole("status").filter({ hasText: "сравнение не закончилось" })).toBeVisible()
})

test("a comparison without a single edit is told once, and the card does not speak of edits in the copy", async ({ page }) => {
  await fixedCopy(page, [source, unnamed], { review: "changes", reviewUnchanged: true, items: [sourceUnchecked, unnamedFixed] })
  const card = resultCard(page)
  await expect(page.getByText(sameFiles, { exact: true })).toHaveCount(1)
  await expect(page.getByRole("status").filter({ hasText: sameFiles })).toBeVisible()
  await expect(card.getByText("Сравнение файлов этих исправлений не нашло, подробности ниже.", { exact: true })).toBeVisible()
  await expect(card.getByText("Правки в рабочей копии", { exact: false })).toHaveCount(0)
  await expect(card.getByText(noEdits)).toHaveCount(2)
  await expect(card.getByRole("button", { name: /Что изменилось|Другие изменения/ })).toHaveCount(0)
})

test("a comparison told under an earlier round is told by the card itself", async ({ page }) => {
  const { cards } = await open(page, [...review, ...fix({ items, saved: { loginomPackageUnchanged: true } }), ...fix({ round: 3, items })])
  await expect(cards.last().getByText(sameFiles, { exact: true })).toBeVisible()
})

test("a comparison made again reaches the findings, and the diagram opens that very one", async ({ page }) => {
  const { calls, revision, sessionID, version } = await fixedCopy(page, [empty, source], {
    lostSave: { loginomCopyReviewSkipped: "unreadable" }, items: [emptyFixed, sourceUnchecked],
    onRpc: loginomSettingsFixture().onRpc, compare: () => comparedAgain(),
  })

  const card = resultCard(page)
  await expect(card.getByRole("button", { name: "Открыть копию на схеме" })).toBeVisible()
  await expect(card.getByRole("button", importChanged)).toHaveCount(0)
  await compareAgain(page).click()

  await finding(card, "source").getByRole("button", importChanged).click()
  await expect(finding(card, "source").getByRole("row", { name: /^Разделитель столбцов/ })).toBeVisible()
  await expect(card.getByRole("button", { name: "Другие изменения в копии (2)" })).toBeVisible()

  // One state of the actions, whichever card opened the diagram.
  await card.getByRole("button", compareOnSchema).click()
  await expect(page.getByRole("region", { name: "Схема пакета с изменениями" })).toBeVisible()
  await copyCard(page).getByRole("button", { name: "Сохранить новой версией" }).click()
  await expect(copyCard(page).getByRole("status")).toHaveAttribute("title", version)
  await back(page).click()
  await expect(copyCard(page).getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2")
  expect(calls.map(({ method }) => method)).toEqual(["compare", "save-version"])
  expect(calls.at(-1)?.input).toEqual({ sessionID, revision })
})

for (const originalChanged of [true, undefined])
  test(`a comparison made again only to look at has no actions from the review either${originalChanged ? ", with a changed original" : ""}`, async ({ page }) => {
    await fixedCopy(page, [source, totals], {
      review: "changes", laterSave: { loginomCopyReviewSkipped: originalChanged ? "original_changed" : "copy_unsaved" },
      items: [sourceUnchecked, totalsFixed], onRpc: connectedCopy(() => ({ kind: "unavailable" })).onRpc,
      compare: () => comparedAgain({ viewOnly: true, ...(originalChanged && { originalChanged }) }),
    })

    const card = resultCard(page)
    await expect(card.getByRole("note")).toBeVisible()
    await compareAgain(page).click()
    await expect(page.getByText("Это сравнение только для просмотра", { exact: false })).toBeVisible()
    await expect(card.getByRole("note")).toHaveCount(0)
    await expect(finding(card, "source").getByRole("button", importChanged)).toBeVisible()
    // Against another original the files do not tell what became of a finding, nor whose the other differences are.
    await expect(card.getByText(noEdits)).toHaveCount(originalChanged ? 0 : 1)
    await expect(card.getByRole("button", { name: originalChanged ? /^Другие отличия от исходного пакета/ : /^Другие изменения в копии/ })).toBeVisible()

    await card.getByRole("button", compareOnSchema).click()
    await expect(page.getByRole("region", { name: "Схема пакета с изменениями" })).toBeVisible()
    await expect(copyCard(page)).toHaveAttribute("aria-busy", "false")
    await expect(copyCard(page).getByRole("button", { name: "Посмотреть в Loginom" })).toBeEnabled()
    await expect(copyCard(page).getByRole("button", { name: /^(Сохранить новой версией|Заменить исходный…|Отменить изменения)$/ })).toHaveCount(0)
  })

test("a new comparison that finds no edits takes the earlier ones off the review", async ({ page }) => {
  await fixedCopy(page, [source, totals], {
    review: "changes", reviewDeferred: true, items: [sourceUnchecked, totalsFixed],
    onRpc: connectedCopy(() => ({ kind: "unavailable" })).onRpc, compare: () => ({ output: { kind: "unchanged" } }),
  })

  const card = resultCard(page)
  await expect(card.getByRole("button", { name: /^Другие изменения в копии/ })).toBeVisible()
  await compareAgain(page).click()
  await expect(page.getByText(sameFiles, { exact: true })).toHaveCount(1)
  await expect(card.getByRole("button", { name: /Что изменилось|Другие изменения/ })).toHaveCount(0)
  await expect(card.getByRole("note")).toHaveCount(0)
  await expect(card.getByRole("button", compareOnSchema)).toHaveCount(0)
})

test("an action leaves the comparison that it was made with, on both cards", async ({ page }) => {
  const state = packageChangesState()
  const { value } = savedSince()

  const { card } = await fixedCopy(page, [source, totals], {
    newTimeline: true, review: "changes", reviewDeferred: true, items: [sourceUnchecked, totalsFixed], state,
    // The service reads the files of a draft alone.
    onRpc: connectedCopy(() => state.outcome.kind === "draft" ? { kind: "changed", value: { ...value, edits: value.edits.slice(0, 2) } } : undefined).onRpc,
  })

  const confirm = page.getByRole("dialog").getByRole("button", { name: /^(Заменить|Вернуть прежнюю версию)$/ })

  const stays = async () => {
    await expect(card.getByRole("button", { name: "Изменённые узлы (2)" })).toBeVisible()
    await expect(page.getByText(/сравнение не закончилось|Ниже показано прежнее сравнение/)).toHaveCount(0)
    // The rows were counted for another pair of files.
    await expect(card.getByText(/Проверено приложением|120 строк/)).toHaveCount(0)
    await expect(resultCard(page).getByRole("note")).toHaveCount(0)
    // Two edits in all, and the comparison before them had four others.
    await expect(resultCard(page).getByRole("button", { name: /^Другие изменения в копии \([12]\)$/ })).toBeVisible()
    await expect(resultCard(page).getByRole("button", compareOnSchema)).toBeVisible()
  }

  await stays()

  for (const [button, status, confirmed] of [
    ["Сохранить новой версией", /^Сохранено новой версией/, false],
    ["Отменить сохранение", /^Продажи — правка агента$/, false],
    ["Заменить исходный…", /^Исходный пакет заменён/, true],
    ["Вернуть прежнюю версию", /^Прежняя версия восстановлена/, true],
  ] as const) {
    await card.getByRole("button", { name: button }).click()

    if (confirmed) await confirm.click()
    await expect(card.getByText(status)).toBeVisible()
    await stays()
  }

  await resultCard(page).getByRole("button", compareOnSchema).click()
  await expect(page.getByRole("region", { name: "Схема пакета с изменениями" })).toBeVisible()
  await back(page).click()
  await stays()
})

test("a saved version whose newer comparison is gone with the page says that the one shown is earlier", async ({ page }) => {
  const state = packageChangesState()
  const { value } = savedSince()

  const { card } = await fixedCopy(page, [source, totals], {
    newTimeline: true, review: "changes", reviewDeferred: true, items: [sourceUnchecked, totalsFixed], state,
    onRpc: connectedCopy(() => state.outcome.kind === "draft" ? { kind: "changed", value } : undefined).onRpc,
  })

  await card.getByRole("button", { name: "Сохранить новой версией" }).click()
  await expect(card.getByText(/^Сохранено новой версией/)).toBeVisible()
  await expect(page.getByText(/Ниже показано прежнее сравнение/)).toHaveCount(0)

  await page.reload()
  await expect(card.getByText(/^Сохранено новой версией/)).toBeVisible()
  await expect(page.getByRole("status").filter({ hasText: "Ниже показано прежнее сравнение." })).toBeVisible()
  await expect(resultCard(page).getByRole("note")).toHaveText("Настройки ниже показаны по прежнему сравнению.")
  await expect(card.getByText(/Проверено приложением|120 строк/)).toHaveCount(0)
  await expect(compareAgain(page)).toBeEnabled()
})

for (const [told, options] of [
  ["compared", { review: "changes", prepared: true }],
  ["compared without an edit", { review: "changes", prepared: true, reviewUnchanged: true }],
  ["compared again", { lostSave: { loginomCopyReviewSkipped: "unreadable" }, compare: () => comparedAgain(), onRpc: loginomSettingsFixture().onRpc }],
] as const)
  test(`nothing is said of the nodes that were fixed before the original was replaced: the next copy is ${told}`, async ({ page }) => {
    await fixedCopy(page, [source, totals], {
      ...options, sent: ["source"], items: [sourceUnchecked],
      earlier: { item: totalsFixed, copy: "/analyst/Продажи — правка агента.lgp" },
    })

    const card = resultCard(page)

    if (told === "compared again") await compareAgain(page).click()
    // The comparison is there, and it is with the package that already has the first fix.
    await expect(finding(card, "source")).toContainText(told === "compared without an edit" ? noEdits : "Что изменилось в узле «Импорт продаж»")
    await expect(finding(card, "totals").getByRole("definition")).toHaveText([totalsFixed.before, totalsFixed.after])
    await expect(finding(card, "totals")).not.toContainText(noEdits)
  })

test("a save that changed nothing in the copy leaves the settings under the findings the present ones", async ({ page }) => {
  await fixedCopy(page, [source, totals], {
    review: "changes", reviewDeferred: true, items: [sourceUnchecked, totalsFixed], onRpc: connectedCopy(() => undefined).onRpc,
  })

  const card = resultCard(page)
  await expect(copyCard(page).getByRole("button", { name: "Сохранить новой версией" })).toBeEnabled()
  await expect(card.getByRole("note")).toHaveCount(0)
  await expect(card.getByText(noEdits)).toHaveCount(1)
})

test("the review follows the copy's card when that compares the saved files itself", async ({ page }) => {
  await fixedCopy(page, [source, totals], {
    review: "changes", reviewDeferred: true, items: [sourceUnchecked, totalsFixed], onRpc: connectedCopy(savedSince).onRpc,
  })

  const card = resultCard(page)
  await expect(copyCard(page).getByText(/^Копию сохранили после проверки агента/)).toBeVisible()
  await expect(card.getByRole("note")).toHaveCount(0)
  await expect(card.getByText(noEdits)).toHaveCount(1)
  await expect(card.getByRole("button", compareOnSchema)).toBeVisible()
})

const long = `Сумма_${"просроченной_задолженности_".repeat(5)}`

const formula = `If(IsNull(${"Просроченная_задолженность_по_договору".repeat(4)}), 0, Amount * Price)`

for (const [name, guid, setting, options] of [
  ["formula", "00000000-0000-4000-8000-000000000002", formula,
    { review: "collapsed", rewrite: { "Amount * Price": formula } }],
  ["name", "import", "запятая (,)", { review: "changes", rewrite: { "Импорт продаж": long } }],
] as const)
  test(`a long ${name} stays inside a narrow card`, async ({ page }) => {
    await fixedCopy(page, [about("long", "Просрочка считалась не от той даты", { label: "Сумма", guid })], {
      ...options, width: 390,
      items: [{ ...totalsFixed, findingId: "long", before: "от даты отгрузки ".repeat(7), after: "от_срока_оплаты".repeat(8) }],
    })
    const card = resultCard(page)
    await finding(card, "long").getByRole("button", { name: name === "name" ? `Что изменилось в узле «${long}»` : /^Что изменилось/ }).click()
    await expect(finding(card, "long").getByRole("cell").filter({ hasText: setting })).toBeVisible()
    await fits(card)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  })

for (const width of [1280, 390])
  test(`after a fix the diagram compares the two packages, and the copy's buttons agree with it at ${width}px`, async ({ page }) => {
    const { calls, revision, sessionID, version } = await fixedCopy(page, [empty, source], {
      review: "changes", width, items: [emptyFixed, sourceUnchecked],
    })

    // The comparison is in the conversation, so no connection to Loginom is needed for it.
    const compare = resultCard(page).getByRole("button", compareOnSchema)
    await expect(copyCard(page).getByRole("button", { name: "Сохранить новой версией" })).toBeEnabled()
    await compare.press("Enter")
    const schema = page.getByRole("main", { name: "Изменения в «Продажи.lgp»", exact: true })
    const changed = schema.getByRole("region", { name: "Схема пакета с изменениями" })
    await expect(changed.getByRole("button", { name: "Проверка пустых значений" })).toHaveAccessibleDescription("Новый")
    await expect(changed.getByRole("button", { name: "Импорт продаж", exact: true })).toHaveAccessibleDescription("Изменён")
    await schema.getByRole("button", { name: "Сохранить новой версией" }).click()
    await expect(schema.getByRole("region", { name: "Изменения пакета" }).getByRole("status")).toHaveAttribute("title", version)
    await back(page).click()
    await expect(compare).toBeFocused()
    await expect(copyCard(page).getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2")
    expect(calls).toEqual([{ method: "save-version", input: { sessionID, revision } }])
  })

test("a save that has not ended yet cannot be started again on the diagram", async ({ page }) => {
  const reply = Promise.withResolvers<void>()

  const { calls, statusReads, version } = await fixedCopy(page, [source], {
    review: "changes", items: [sourceUnchecked], beforeSaveResponse: () => reply.promise,
  })

  try {
    await copyCard(page).getByRole("button", { name: "Сохранить новой версией" }).click()
    await expect.poll(() => calls.map((call) => call.method)).toEqual(["save-version"])
    const reads = statusReads()
    await resultCard(page).getByRole("button", compareOnSchema).click()
    await expect(page.getByRole("region", { name: "Схема пакета с изменениями" })).toBeVisible()
    // The same waiting state as on the card, although the journal still calls the copy a draft.
    await expect.poll(statusReads).toBeGreaterThan(reads)
    await expect(copyCard(page).getByRole("button", { name: "Сохранить новой версией" })).toBeDisabled()
    await expect(copyCard(page)).toHaveAttribute("aria-busy", "true")
  } finally {
    reply.resolve()
  }

  await expect(copyCard(page).getByRole("status")).toHaveAttribute("title", version)
  expect(calls).toHaveLength(1)
})

/** The packages whose stored diagrams the page has asked for, with a connection of the account `analyst`. */
function storedDiagrams() {
  const connection = loginomSettingsFixture()
  const paths: string[] = []
  const opened = Schema.decodeUnknownSync(Schema.Struct({ input: Schema.Struct({ path: Schema.String }) }))

  const onRpc: MockServerConfig["onRpc"] = (request) => {
    if (request.rpcID !== "loginom.package" || request.method !== "storedSchema") return connection.onRpc?.(request)
    paths.push(opened(request.body).input.path)

    return { output: { snapshot: savedPackageFixture } }
  }

  return { paths, onRpc }
}

for (const [told, label, path, options] of [
  ["that was prepared in the fix", "Открыть копию на схеме", "/user/Копии агента/Продажи — правка агента.lgp", { notCompared: "prepared" }],
  ["whose comparison has no diagrams", "Открыть копию на схеме", "/user/Копии агента/Продажи — правка агента.lgp",
    { review: "changes", wrongSchemaRevision: true }],
  ["that nothing names", "Открыть схему", "/user/Продажи.lgp", { notCompared: "unknown" }],
] as const)
  test(`without a pair of diagrams the button opens the right package: a copy ${told}`, async ({ page }) => {
    const { paths, onRpc } = storedDiagrams()
    await fixedCopy(page, [source], { ...options, items: [sourceUnchecked], onRpc })
    const open = resultCard(page).getByRole("button", { name: label, exact: true })
    await open.press("Enter")
    await expect(page.getByRole("button", { name: "Фильтр продаж" })).toBeVisible()
    expect(paths).toEqual([path])
    await back(page).click()
    await expect(open).toBeFocused()
  })

test("before a fix and while it runs the button opens the reviewed package", async ({ page }) => {
  const { paths, onRpc } = storedDiagrams()
  const { cards } = await open(page, [...review, ...fix({ completed: false })], 1280, onRpc)
  await cards.getByRole("button", { name: "Открыть схему", exact: true }).click()
  await expect(page.getByRole("button", { name: "Фильтр продаж" })).toBeVisible()
  expect(paths).toEqual(["/user/Продажи.lgp"])
})
