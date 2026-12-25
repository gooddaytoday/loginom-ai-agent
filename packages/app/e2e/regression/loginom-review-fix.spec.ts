import type { SessionMessageInfo } from "@opencode/client/promise"
import { expect, test, type Locator, type Page } from "@playwright/test"
import { Schema } from "effect"
import {
  type PackageFixItem,
  packageFixMarker,
  packageFixReportTool,
  type PackageReviewPlan,
  packageReviewMarker,
  packageReviewPlanMarker,
  type PackageReviewReport,
  packageReviewReportTool,
} from "../../../loginom-agent/src/package-review-contract"
import { pageMessagesFrom } from "../utils/app"
import { setupPackageChanges } from "../utils/loginom-package-changes"
import { loginomProductPlugin } from "../utils/loginom-settings"
import { assistantMessage, sessionID, setupTimeline, textPart, toolPart, userMessage, userText } from "../utils/timeline"

const reviewID = "msg_1001_review"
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

const review = [
  userMessage([userText("Проверь пакет «Продажи»")], { id: "msg_1000_ask", created: 1700000000000 }),
  assistantMessage(
    [
      toolPart("prt_review", packageReviewReportTool, "completed", {}, { output: "ok", metadata: { [packageReviewMarker]: report } }),
      textPart("prt_review_text", "Проверил пакет.", reviewID),
    ],
    { id: reviewID, parentID: "msg_1000_ask", created: 1700000001000 },
  ),
]

const plan = (...ids: string[]): PackageReviewPlan => ({
  version: 1,
  reviewTurnID: reviewID,
  packagePath: report.packagePath,
  packageName: report.packageName,
  mode: "batch",
  selected: report.findings
    .filter((finding) => ids.includes(finding.id))
    .map((finding) => ({
      findingId: finding.id,
      title: finding.title,
      approachId: finding.approaches[0]!.id,
      approachLabel: finding.approaches[0]!.label,
    })),
  customItems: [],
})

const fix = (options: { items?: (typeof PackageFixItem.Type)[]; completed?: boolean } = {}): SessionMessageInfo[] => [
  {
    ...userMessage([userText("Внеси выбранные улучшения")], { id: "msg_2000_fix", created: 1700000100000 }),
    metadata: { [packageReviewPlanMarker]: plan("period", "returns", "name"), displayText: "Внести выбранные улучшения (3): Продажи.lgp" },
  },
  assistantMessage(
    [
      ...(options.items
        ? [toolPart("prt_fix", packageFixReportTool, "completed", {}, { output: "ok", metadata: { [packageFixMarker]: {
            version: 1, reviewTurnID: reviewID, packagePath: report.packagePath, items: options.items,
          } } })]
        : []),
      textPart("prt_fix_text", "Исправил 1 из 3, ваш пакет не тронут", "msg_2200_done"),
    ],
    { id: "msg_2200_done", parentID: "msg_2000_fix", created: 1700000200000, completed: options.completed },
  ),
]

const items: (typeof PackageFixItem.Type)[] = [
  { findingId: "period", status: "fixed", text: "4 118 строк до и после", checkedBy: "op-1" },
  { findingId: "returns", status: "unchecked", text: "в данных нет ни одного возврата" },
  { findingId: "name", status: "failed", text: "Loginom не принял новое название" },
]

const sent = Schema.decodeUnknownSync(Schema.Struct({ text: Schema.String, metadata: Schema.Record(Schema.String, Schema.Unknown) }))

async function open(page: Page, messages: SessionMessageInfo[], width = 1280) {
  const prompts: { text: string; metadata: Readonly<Record<string, unknown>> }[] = []
  await setupTimeline(page, {
    sessionMessages: messages,
    // By pages from the end, as the service gives them.
    pageMessages: pageMessagesFrom({ [sessionID]: messages }),
    plugins: [loginomProductPlugin],
    locale: "ru",
    viewport: { width, height: 900 },
    onPrompt: ({ body }) => void prompts.push(sent(body)),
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
  test(`review card gives each sent finding its result and sends the rest again at ${width}px`, async ({ page }) => {
    const { prompts, cards } = await open(page, [...review, ...fix({ items })], width)
    const card = cards.filter({ has: page.getByText("Отправлено · 3") })
    await expect(card.getByRole("heading", { name: "Исправил 1 из 3" })).toBeVisible()
    await expect(card.getByText("Не всё проверено: заменять исходный пакет рано.")).toBeVisible()
    await expect(finding(card, "period")).toContainText("Исправлено и проверено: 4 118 строк до и после")
    await expect(finding(card, "returns")).toContainText("Изменено, но не проверено: в данных нет ни одного возврата")
    await expect(finding(card, "name")).toContainText("Не вышло: Loginom не принял новое название")
    await expect(finding(card, "folder")).toContainText("Сам не исправлю. Попросите администратора закрыть папку")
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

test("review card follows the fix while the agent works", async ({ page }) => {
  const { cards } = await open(page, [...review, ...fix({ completed: false })])
  await expect(cards).toHaveCount(1)
  await expect(cards.getByText("Исправляю 3 в копии. Ваш пакет не изменится.")).toBeVisible()
  await expect(finding(cards, "returns")).toContainText("Вычесть возвраты")
  await expect(finding(cards, "folder")).toBeVisible()
  await expect(cards.getByRole("button", { name: /Исправить|Доделать/ })).toHaveCount(0)
})

test("review card says that the agent gave no result instead of calling it done", async ({ page }) => {
  const { cards } = await open(page, [...review, ...fix()])
  const card = cards.last()
  await expect(card.getByRole("heading", { name: "Агент не сдал итог по пунктам" })).toBeVisible()
  await expect(finding(card, "period")).toContainText("Агент не сообщил, что вышло")
  await expect(card.getByRole("button", { name: "Доделать 3" })).toBeEnabled()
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
