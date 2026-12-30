import { expect, test } from "@playwright/test"
import { Schema } from "effect"
import { type DecisionsRecord, decisionsMarker, decisionsReportTool } from "../../../loginom-agent/src/decisions-contract"
import { pageMessagesFrom } from "../utils/app"
import { conversations, openLoginomProjects } from "../utils/loginom-projects"
import { assistantMessage, textPart, toolPart, userMessage, userText } from "../utils/timeline"

// The product's own locale, without the English preference the shared config seeds.
test.use({ storageState: { cookies: [], origins: [] } })

const minor = (text: string) => ({ text, effect: "detail" as const })

const chosen = (text: string) => ({ text, effect: "result" as const })

const json = Schema.decodeUnknownSync(Schema.MutableJson)

const base: DecisionsRecord = {
  version: 1,
  request: [{ text: "Посчитать потери от брака по филиалам", status: "done" }],
  decisions: [],
  data: [],
  totals: [{ name: "Потери, руб.", value: "4 351 855,15" }],
}

// One conversation, five answers: each has its own record, the last one has none.
const turns: { answer: string; record?: DecisionsRecord }[] = [
  {
    answer: "Потери от брака за год составили 4 351 855,15 руб.",
    record: { ...base, decisions: [chosen("Акты, которые комиссия ещё не смотрела, браком не считал: 212 актов.")] },
  },
  {
    answer: "Больше всего потерь у филиала «Северный».",
    record: {
      ...base,
      request: [...base.request, { text: "Курс на дату акта не взял: в файле есть только курс на конец месяца.", status: "not_done" }],
      decisions: [
        chosen("Акты, которые комиссия ещё не смотрела, браком не считал: 212 актов."),
        minor("Суммы округлил до копеек."),
        chosen("Переписанные акты посчитал оба раза: 41 номер повторяется."),
        minor("Филиал взял из акта, а не из справочника."),
      ],
      data: [
        { fact: "price", text: "Без цены 12 строк, взял ноль.", effect: "result" },
        { fact: "comment", text: "Пустой комментарий не влияет на итог.", effect: "none" },
      ],
      question: "Считать такие акты браком по решению контролёра?",
    },
  },
  {
    answer: "Список актов отсортирован по дате.",
    record: { ...base, decisions: [minor("При одинаковой дате сначала идёт меньший номер."), minor("Дату показал без времени.")] },
  },
  {
    answer: "Пересчитал: акты без решения комиссии теперь считаются браком.",
    record: {
      ...base,
      decisions: [chosen("Акты без решения комиссии и без решения контролёра браком не считал: 9 актов."), minor("Суммы округлил до копеек.")],
      question: "Показать эти 9 актов отдельной строкой?",
      changes: [
        { name: "Потери, руб.", before: "4 351 855,15", after: "4 683 099,30" },
        { name: "Бракованных актов", before: "1 204", after: "1 416" },
        { name: "Доля брака", before: "3,1 %", after: "3,6 %" },
        { name: "Потери филиала «Северный», руб.", before: "1 018 220,00", after: "1 102 954,70" },
      ],
      conclusion: "Больше всего потерь по-прежнему у «Северного», разрыв с «Южным» вырос.",
    },
  },
  { answer: "Пакет сохранён." },
]

const messages = () =>
  turns.flatMap(({ answer, record }, index) => {
    const ask = `msg_${index}000_ask`
    const id = `msg_${index}001_answer`
    const created = 1700000000000 + index * 100_000

    return [
      userMessage([userText(`Просьба ${index + 1}`)], { id: ask, created }),
      assistantMessage(
        [
          toolPart(`prt_${index}_run`, "loginom_dock_node_wait", "completed", {}, {
            output: "ok",
            metadata: { generation: 1, loginom: { v: 1, operationId: `run-${index}`, state: "settled", status: "SUCCEEDED", kind: "execute",
              evidence: [{ kind: "executed", executionId: `run-${index}`, scope: "activeWorkflow" }],
              node: { guid: "losses", label: "Потери", type: "transform.group_data" } } },
          }),
          ...(record
            ? [toolPart(`prt_${index}_decisions`, decisionsReportTool, "completed", {}, { output: "ok", metadata: { [decisionsMarker]: json(record) } })]
            : []),
          textPart(`prt_${index}_text`, answer, id),
        ],
        { id, parentID: ask, created: created + 1000 },
      ),
    ]
  })

for (const width of [1440, 390])
  test(`the agent's own decisions stand under each answer at ${width}px`, async ({ page }, info) => {
    // Tall enough for the whole conversation: the timeline keeps only the rows in sight.
    await page.setViewportSize({ width, height: 2200 })
    await openLoginomProjects(page, { pageMessages: pageMessagesFrom({ [conversations.sales.id]: messages() }) })

    const under = (index: number) =>
      page.locator("[data-timeline-key]").filter({ hasText: turns[index]!.answer }).getByRole("region", { name: "Решил за вас" })

    const [short, full, details, changed, none] = turns.map((_, index) => under(index))

    await expect(short!.getByRole("heading", { name: "Решил за вас" })).toBeVisible()
    await expect(short!.getByRole("listitem")).toHaveText(["Акты, которые комиссия ещё не смотрела, браком не считал: 212 актов."])
    await expect(short!.getByText(/^(Ещё|Решения)/)).toHaveCount(0)

    await expect(full!.getByRole("listitem")).toHaveText([
      "Курс на дату акта не взял: в файле есть только курс на конец месяца.",
      "Акты, которые комиссия ещё не смотрела, браком не считал: 212 актов.",
      "Переписанные акты посчитал оба раза: 41 номер повторяется.",
    ])

    await expect(details!.getByText("Решения (2)", { exact: true })).toBeVisible()
    await expect(details!.getByRole("heading")).toHaveCount(0)
    await expect(details!.getByRole("listitem")).toHaveCount(0)

    await expect(changed!.getByRole("listitem")).toHaveText([
      "Потери, руб.: было 4 351 855,15 → стало 4 683 099,30",
      "Бракованных актов: было 1 204 → стало 1 416",
      "Доля брака: было 3,1 % → стало 3,6 %",
      "Акты без решения комиссии и без решения контролёра браком не считал: 9 актов.",
    ])
    await expect(changed!.getByText("Больше всего потерь по-прежнему у «Северного», разрыв с «Южным» вырос.")).toBeVisible()

    await expect(page.getByText(turns[4]!.answer)).toBeVisible()
    await expect(none!).toHaveCount(0)

    // The steps of a turn do not name the record: the section is all there is of it.
    await page.getByText("Готово за 2 секунды", { exact: true }).nth(1).click()
    await expect(page.getByText("Выполнил узел «Потери»")).toBeVisible()
    await expect(page.getByText(decisionsReportTool)).toHaveCount(0)
    await page.getByText("Готово за 2 секунды", { exact: true }).nth(1).click()

    // Right after the answer, before what the application says about it.
    const row = page.locator("[data-timeline-key]").filter({ hasText: turns[1]!.answer })
    await expect(row).toContainText(/«Северный»\..*Решил за вас.*Проверено/s)

    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme })
      await expect(page.locator("html")).toHaveAttribute("data-color-scheme", colorScheme)
      await page.screenshot({ animations: "disabled", path: info.outputPath(`decisions-${width}-${colorScheme}.png`) })
    }

    // The question leads to the message field, and the keyboard goes on from it to the rest of the list.
    const question = full!.getByRole("button", { name: "Считать такие акты браком по решению контролёра?" })
    await expect(full!.getByText("Ещё решения (4)", { exact: true })).toBeVisible()
    await question.focus()
    await page.keyboard.press("Tab")
    await page.keyboard.press("Enter")
    await expect(full!.getByText("Без цены 12 строк, взял ноль.")).toBeVisible()
    await expect(full!.getByRole("listitem")).toHaveCount(7)
    await question.press("Enter")
    await expect(page.locator('[data-component="composer-editor"]')).toBeFocused()

    await changed!.getByText("Ещё (2)", { exact: true }).click()
    await expect(changed!.getByRole("listitem").filter({ hasText: "Северный" })).toHaveText(
      "Потери филиала «Северный», руб.: было 1 018 220,00 → стало 1 102 954,70",
    )

    for (const section of [short!, full!, details!, changed!])
      expect(await section.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ animations: "disabled", path: info.outputPath(`decisions-open-${width}.png`) })
  })
