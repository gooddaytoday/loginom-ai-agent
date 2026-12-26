import type { SessionMessageInfo } from "@opencode/client/promise"
import { expect, test, type Page } from "@playwright/test"
import { Schema } from "effect"
import { pageMessagesFrom, provider, T0 } from "../utils/app"
import { conversations, openLoginomProjects, restoredDraft, sales } from "../utils/loginom-projects"

// The product's own locale, without the English preference the shared config seeds.
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1280, height: 860 } })

const created = Schema.decodeUnknownSync(
  Schema.Struct({
    agent: Schema.String,
    model: Schema.Struct({ id: Schema.String, variant: Schema.optional(Schema.String) }),
  }),
)

const sentModel = Schema.decodeUnknownSync(
  Schema.Struct({
    metadata: Schema.Struct({
      model: Schema.Struct({
        providerID: Schema.String,
        modelID: Schema.String,
        variant: Schema.optional(Schema.String),
      }),
    }),
  }),
)

const open = (page: Page, input: Parameters<typeof openLoginomProjects>[1] = {}) =>
  openLoginomProjects(page, input).then((view) => ({
    ...view,
    editor: page.locator('[data-component="composer-editor"]'),
    composer: page.locator('[data-component="composer"]'),
    plan: page.getByRole("button", { name: "Сначала план", exact: true }),
  }))

const atOnce = "Агент сразу возьмётся за работу. Нажмите «Сначала план», чтобы обсудить её до начала."
const first = "Агент уточнит задачу и предложит план. Пакет и файлы не изменятся, пока вы не нажмёте «Построить по плану»."

const message = (id: string, text: string, at: number): SessionMessageInfo => ({
  id,
  type: "user",
  text,
  time: { created: T0 + at },
})

/** The end of a turn, as the server records it after its last answer. */
const settled = (item: SessionMessageInfo): SessionMessageInfo[] =>
  item.type === "assistant" && item.finish === "stop"
    ? [item, { id: `${item.id}_idle`, type: "idle", outcome: "succeeded", time: { created: item.time.completed! + 1 } }]
    : [item]

const answer = (id: string, text: string, at: number, agent = "build"): SessionMessageInfo => ({
  id,
  type: "assistant",
  agent,
  model: { id: "sol", providerID: "opencode" },
  content: [{ type: "text", text }],
  finish: "stop",
  cost: 0,
  tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: T0 + at, completed: T0 + at + 1 },
})

test.describe("«Сначала план» in a new conversation", () => {
  test("starts off, says what each choice means and starts the conversation with the plan agent", async ({ page }, info) => {
    const sessions: unknown[] = []
    const view = await open(page, {
      ...restoredDraft("draft_plan", sales.directory),
      onSessionCreate: (body) => void sessions.push(body),
    })

    await expect(view.editor).toBeEditable()
    await expect(view.plan).toHaveAttribute("aria-pressed", "false")
    await expect(page.getByText(atOnce, { exact: true })).toBeVisible()
    await page.screenshot({ path: info.outputPath("new-off.png") })

    await view.plan.click()
    await expect(view.plan).toHaveAttribute("aria-pressed", "true")
    await expect(page.getByText(first, { exact: true })).toBeVisible()
    await expect(page.getByText(atOnce, { exact: true })).toHaveCount(0)
    await expect(view.composer).toContainText("Опишите задачу: сценарий, отчёт или правку пакета")
    await page.screenshot({ path: info.outputPath("new-on.png") })

    await view.editor.fill("Посчитай продажи")
    await view.editor.press("Enter")
    await expect.poll(() => sessions.length).toBe(1)
    expect(created(sessions[0]).agent).toBe("plan")
  })

  test("keeps the chosen effort and survives a restart; the next conversation starts off", async ({ page }) => {
    const sessions: unknown[] = []
    const view = await open(page, {
      ...restoredDraft("draft_plan", sales.directory),
      onSessionCreate: (body) => void sessions.push(body),
    })

    await expect(view.editor).toBeEditable()
    // The effort is chosen once the models are here.
    await expect(view.plan).toHaveAttribute("aria-disabled", "false")
    await page.keyboard.press("Control+Shift+D")
    await view.editor.fill("Посчитай продажи")
    await view.plan.click()
    await expect(view.plan).toHaveAttribute("aria-pressed", "true")

    await page.reload()
    await expect(view.editor).toHaveText("Посчитай продажи")
    await expect(view.plan).toHaveAttribute("aria-pressed", "true")

    await page.keyboard.press("Control+n")
    await expect(view.editor).toHaveText("")
    await expect(view.plan).toHaveAttribute("aria-pressed", "false")
    await page.keyboard.press("Control+[")
    await expect(view.editor).toHaveText("Посчитай продажи")
    await expect(view.plan).toHaveAttribute("aria-pressed", "true")

    await view.editor.press("Enter")
    await expect.poll(() => sessions.length).toBe(1)
    expect(created(sessions[0])).toEqual({ agent: "plan", model: { id: "sol", variant: "low" } })
  })
})

test.describe("«Сначала план» on a touch screen", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test("stays in the field beside the project", async ({ page }, info) => {
    const view = await open(page, restoredDraft("draft_plan", sales.directory))

    // «+» and send moved to the bar at the bottom of the screen; the choice of mode stays with the text.
    await expect(page.locator('[data-slot="composer-touch-bar"]')).toBeVisible()
    await expect(view.plan).toHaveAttribute("aria-disabled", "false")
    await view.plan.tap()
    await expect(view.plan).toHaveAttribute("aria-pressed", "true")
    await expect(page.getByText(first, { exact: true })).toBeVisible()
    await expect(view.plan).toBeInViewport({ ratio: 1 })
    const hint = page.getByText("Опишите задачу: сценарий, отчёт или правку пакета", { exact: true })
    const [text, toolbar] = await Promise.all([
      hint.evaluate((element) => {
        const range = document.createRange()
        range.selectNodeContents(element)

        return range.getBoundingClientRect().bottom
      }),
      page.locator('[data-slot="composer-toolbar"]').evaluate((element) => element.getBoundingClientRect().top),
    ])
    expect(text).toBeLessThanOrEqual(toolbar)
    await page.screenshot({ path: info.outputPath("new-touch.png") })
  })
})

test.describe("«Сначала план» in an open conversation", () => {
  const history = (last: SessionMessageInfo[] = [message("msg_1", "Собери отчёт", 0), answer("msg_2", "Готово.", 1)]) =>
    pageMessagesFrom({
      [conversations.sales.id]: last,
      [conversations.stock.id]: [message("msg_3", "Проверь остатки", 0), answer("msg_4", "Проверил.", 1)],
    })

  test("switches this conversation only, from the button and from Ctrl+.", async ({ page }) => {
    const switches: unknown[] = []
    const prompts: unknown[] = []
    const model = { providerID: "opencode", modelID: "sol", variant: "high" }
    const view = await open(page, {
      // A new choice of agent falls back to the first model, so only the conversation's own one proves itself kept.
      provider: provider({ id: "terra", name: "Terra" }, { id: "sol", name: "Sol", variants: { low: {}, high: {} } }),
      sessions: [
        { ...conversations.sales, model: { id: model.modelID, providerID: model.providerID, variant: model.variant } },
        conversations.stock,
      ],
      pageMessages: history(),
      onSwitchAgent: (input) => void switches.push(input),
      onPrompt: ({ sessionID, body }) => void prompts.push({ sessionID, model: sentModel(body).metadata.model }),
    })

    await expect(view.editor).toBeEditable()
    await expect(view.plan).toHaveAttribute("aria-pressed", "false")
    // The line under the field takes no room while the mode is off.
    await expect(page.getByText(atOnce, { exact: true })).toHaveCount(0)

    await view.editor.click()
    await page.keyboard.press("Control+.")
    await expect(view.plan).toHaveAttribute("aria-pressed", "true")
    await expect(page.getByText(first, { exact: true })).toBeVisible()
    await page.keyboard.press("Control+.")
    await expect(view.plan).toHaveAttribute("aria-pressed", "false")
    await view.plan.click()
    await expect(view.plan).toHaveAttribute("aria-pressed", "true")
    await expect(view.editor).toBeFocused()

    await view.sidebar.getByRole("button", { name: "Разговоры проекта «Склад»", exact: true }).click()
    await view.sidebar.getByRole("button", { name: conversations.stock.title, exact: true }).click()
    await expect(page.getByText("Проверил.", { exact: true })).toBeVisible()
    await expect(view.plan).toHaveAttribute("aria-pressed", "false")
    await view.sidebar.getByRole("button", { name: conversations.sales.title, exact: true }).click()
    await expect(page.getByText("Готово.", { exact: true })).toBeVisible()
    await expect(view.plan).toHaveAttribute("aria-pressed", "true")

    await page.reload()
    await expect(view.plan).toHaveAttribute("aria-pressed", "true")
    await expect(view.editor).toBeEditable()
    await view.editor.fill("Посчитай продажи")
    await view.editor.press("Enter")
    await expect.poll(() => prompts).toEqual([{ sessionID: conversations.sales.id, model }])
    expect(switches).toEqual([{ sessionID: conversations.sales.id, agent: "plan" }])
  })

  test("waits while the agent works and says why", async ({ page }) => {
    const view = await open(page, {
      pageMessages: history(),
      sessionStatus: { [conversations.sales.id]: { type: "running" } },
    })

    await expect(page.getByRole("button", { name: "Остановить", exact: true })).toBeVisible()
    await expect(view.plan).toHaveAttribute("aria-disabled", "true")
    await expect(view.plan).toHaveAccessibleDescription("Режим можно сменить, когда агент закончит")
    await view.plan.click({ force: true })
    await view.editor.click()
    await page.keyboard.press("Control+.")
    await expect(view.plan).toHaveAttribute("aria-pressed", "false")
  })

  test("leaving the mode returns the agent the conversation worked with", async ({ page }) => {
    const switches: unknown[] = []
    const view = await open(page, {
      agents: ["build", "plan", "auditor"],
      sessions: [{ ...conversations.sales, agent: "plan" }],
      pageMessages: history([
        message("msg_1", "Собери отчёт", 0),
        answer("msg_2", "Готово.", 1, "auditor"),
        message("msg_5", "Теперь план", 2),
        answer("msg_6", "Что именно посчитать?", 3, "plan"),
      ]),
      onSwitchAgent: (input) => void switches.push(input.agent),
    })

    await expect(view.plan).toHaveAttribute("aria-pressed", "true")
    await view.plan.click()
    await expect(view.plan).toHaveAttribute("aria-pressed", "false")
    await view.editor.fill("Продолжай")
    await view.editor.press("Enter")
    await expect.poll(() => switches).toEqual(["auditor"])
  })

  test("turned on and off again changes nothing", async ({ page }) => {
    const switches: unknown[] = []
    const prompts: string[] = []
    const view = await open(page, {
      agents: ["build", "plan", "auditor"],
      sessions: [{ ...conversations.sales, agent: "auditor" }],
      pageMessages: history(),
      onSwitchAgent: (input) => void switches.push(input.agent),
      onPrompt: (input) => void prompts.push(input.sessionID),
    })

    await expect(view.plan).toHaveAttribute("aria-disabled", "false")
    await view.plan.click()
    await expect(view.plan).toHaveAttribute("aria-pressed", "true")
    await view.plan.click()
    await expect(view.plan).toHaveAttribute("aria-pressed", "false")
    await view.editor.fill("Продолжай")
    await view.editor.press("Enter")
    await expect.poll(() => prompts).toEqual([conversations.sales.id])
    expect(switches).toEqual([])
  })

  for (const scheme of ["light", "dark"] as const) {
    test(`fits a 390 px window and the keyboard reaches it, ${scheme}`, async ({ page }, info) => {
      await page.setViewportSize({ width: 390, height: 860 })
      const view = await open(page, { pageMessages: history(), seed: { theme: { id: "loginom", scheme } } })

      await expect(view.editor).toBeEditable()
      await view.editor.click()
      const send = page.locator('[data-action="composer-submit"]')

      for (let step = 0; step < 6; step++) {
        if (await view.plan.evaluate((button) => button === document.activeElement)) break
        await page.keyboard.press("Tab")
      }
      await expect(view.plan).toBeFocused()
      await page.keyboard.press("Space")
      await expect(view.plan).toHaveAttribute("aria-pressed", "true")
      await expect(view.plan).toBeFocused()
      const [plan, submit, field] = await Promise.all(
        [view.plan, send, view.composer].map(async (target) => (await target.boundingBox())!),
      )
      expect(plan!.x + plan!.width).toBeLessThanOrEqual(submit!.x)
      expect(submit!.x + submit!.width).toBeLessThanOrEqual(field!.x + field!.width)
      await page.screenshot({ path: info.outputPath(`plan-on-390-${scheme}.png`) })
    })
  }
})

for (const timeline of ["original", "new"] as const)
test.describe(`a finished plan, ${timeline} timeline`, () => {
  const text = [
    "## План: продажи по магазинам",
    "### Что получится",
    "Таблица продаж по магазинам и месяцам для еженедельной встречи. Возвраты не входят.",
    "### Шаги",
    "1. **Загрузить файл продаж**",
    "   Готово, когда все 1 240 строк на месте, а даты распознаны.",
    "2. **Убрать возвраты**",
    "   Готово, когда не осталось строк с отрицательной суммой.",
    "3. **Сложить продажи по магазинам и месяцам**",
    "   Готово, когда общая сумма совпадает с файлом без возвратов.",
    "### Решил за вас",
    "- Магазин «Склад» без продаж не считаю.",
    "### Не делаем",
    "- Прогноз и сравнение с прошлым годом.",
  ].join("\n")
  const task = "Посчитай продажи по магазинам и месяцам из файла Продажи.csv"

  async function openPlan(page: Page, messages: SessionMessageInfo[], input: Parameters<typeof openLoginomProjects>[1] = {}) {
    const sent: { sessionID: string; text: unknown }[] = []
    const switches: string[] = []
    const view = await open(page, {
      sessions: [{ ...conversations.sales, agent: "plan" }],
      pageMessages: pageMessagesFrom({ [conversations.sales.id]: messages.flatMap(settled) }),
      onPrompt: ({ sessionID, body }) => void sent.push({ sessionID, text: body.text }),
      onSwitchAgent: ({ agent }) => void switches.push(agent),
      seed: {
        theme: { id: "loginom", scheme: timeline === "original" ? "dark" : "light" },
        settings: { general: { newTimeline: timeline === "new" } },
      },
      ...input,
    })
    await expect(view.editor).toBeEditable()

    return {
      ...view,
      sent,
      switches,
      card: page
        .locator('[data-timeline-row="AssistantPart"]')
        .filter({ has: page.locator('[data-component="plan-answer"][data-card]') }),
      build: page.getByRole("button", { name: "Построить по плану", exact: true }),
      revise: page.getByRole("button", { name: "Поправить план", exact: true }),
    }
  }

  test("is a card whose button builds once, with what the person wrote", async ({ page }) => {
    const view = await openPlan(page, [message("msg_1", task, 0), answer("msg_2", text, 1, "plan")])

    await expect(view.card).toContainText("Решил за вас")
    // What proves a step stands under its name, not beside it.
    // Both are measured at once: the timeline may still scroll between two measurements.
    const { name, proof } = await view.card
      .getByRole("listitem")
      .filter({ hasText: "Убрать возвраты" })
      .evaluate((item) => {
        const name = item.querySelector("strong")!
        const range = document.createRange()
        range.selectNodeContents(item)
        range.setStartAfter(name)
        return {
          name: name.getBoundingClientRect().bottom,
          proof: [...range.getClientRects()].findLast((rect) => rect.width > 1)!.top,
        }
      })
    expect(proof).toBeGreaterThanOrEqual(name - 1)
    await expect(view.composer).toContainText("Напишите, что изменить в плане")
    await expect(view.build).toBeEnabled()
    const copy = view.card.locator('[data-slot="text-part-copy-wrapper"]')
    const [above, below] = await Promise.all([copy, view.build].map(async (target) => (await target.boundingBox())!))
    expect(above!.y + above!.height).toBeLessThanOrEqual(below!.y)
    await page.screenshot({ path: test.info().outputPath("card.png") })
    await view.editor.fill("«Склад» не считать.")
    await view.build.dblclick()
    await expect.poll(() => view.sent).toEqual([{ sessionID: conversations.sales.id, text: "Строй по плану. «Склад» не считать." }])
    expect(view.switches).toEqual(["build"])
    await expect(view.plan).toHaveAttribute("aria-pressed", "false")
    await expect(view.editor).toHaveText("")
    await expect(view.revise).toHaveCount(0)
    expect(view.sent).toHaveLength(1)
  })

  test("is corrected by an ordinary message in the same mode", async ({ page }) => {
    const view = await openPlan(page, [message("msg_1", task, 0), answer("msg_2", text, 1, "plan")])

    await expect(view.plan).toHaveAttribute("aria-disabled", "false")
    await page.keyboard.press("Control+.")
    await expect(view.plan).toHaveAttribute("aria-pressed", "false")
    await view.revise.click()
    await expect(view.editor).toBeFocused()
    await expect(view.plan).toHaveAttribute("aria-pressed", "true")
    await page.keyboard.type("Добавь регионы")
    await page.keyboard.press("Enter")
    await expect.poll(() => view.sent).toEqual([{ sessionID: conversations.sales.id, text: "Добавь регионы" }])
    expect(view.switches).toEqual([])
  })

  test("only the latest one has buttons", async ({ page }) => {
    const view = await openPlan(page, [
      message("msg_1", task, 0),
      answer("msg_2", text, 1, "plan"),
      message("msg_3", "Добавь регионы", 2),
      answer("msg_4", text, 3, "plan"),
    ])

    await expect(view.card).toHaveCount(2)
    await expect(view.build).toHaveCount(1)
    await expect(view.card.first().getByRole("button", { name: "Построить по плану" })).toHaveCount(0)
    await expect(view.card.last().getByRole("button", { name: "Построить по плану" })).toBeVisible()
  })

  test("without the expected form stays a text that can still be built", async ({ page }) => {
    const view = await openPlan(page, [message("msg_1", task, 0), answer("msg_2", "Сначала загружу файл, потом сложу.", 1, "plan")])

    await expect(view.build).toBeVisible()
    await expect(view.revise).toHaveCount(0)
    await expect(view.card).toHaveCount(0)
    await view.build.click()
    await expect.poll(() => view.sent).toEqual([{ sessionID: conversations.sales.id, text: "Строй по плану." }])
  })

  test("keeps its buttons when a short answer follows it", async ({ page }) => {
    const view = await openPlan(page, [message("msg_1", task, 0), answer("msg_2", text, 1, "plan"), answer("msg_3", "Жду решения.", 4, "plan")])

    await expect(page.getByText("Жду решения.", { exact: true })).toBeVisible()
    await expect(view.card).toHaveCount(1)
    await expect(view.card.getByRole("button", { name: "Построить по плану" })).toBeEnabled()
    await expect(view.build).toHaveCount(1)
  })

  test("a refused change reads calmly, not as a failure", async ({ page }) => {
    const refused: SessionMessageInfo = {
      ...(answer("msg_2", text, 1, "plan") as Extract<SessionMessageInfo, { type: "assistant" }>),
      content: [
        {
          id: "call_apply",
          type: "tool",
          name: "loginom_dock_apply",
          state: {
            status: "error",
            input: {},
            content: [{ type: "text", text: "Идёт планирование: пакет не меняется." }],
            error: { type: "unknown", message: "Идёт планирование: пакет не меняется. Действие не выполнено." },
            metadata: { permissionDenied: true, permissionRefusal: "planning" },
          },
          time: { created: T0 + 1, ran: T0 + 1, completed: T0 + 2 },
        },
        { type: "text", text },
      ],
    }
    const view = await openPlan(page, [message("msg_1", task, 0), refused])

    await expect(view.card).toBeVisible()
    await expect(page.locator('[data-kind="tool-error-card"]')).toHaveCount(0)
    await expect(page.getByText("Не удалось", { exact: false })).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath("refused.png") })
  })

  test("cannot be built while the agent is busy", async ({ page }) => {
    const view = await openPlan(page, [message("msg_1", task, 0), answer("msg_2", text, 1, "plan")], {
      sessionStatus: { [conversations.sales.id]: { type: "running" } },
    })

    await expect(page.getByRole("button", { name: "Остановить", exact: true })).toBeVisible()
    await expect(view.card).toBeVisible()
    await expect(view.build).toBeDisabled()
    await expect(view.revise).toBeDisabled()
  })

  test("a failed send gives the text back and can be repeated", async ({ page }) => {
    const view = await openPlan(page, [message("msg_1", task, 0), answer("msg_2", text, 1, "plan")])
    // A send is repeated once by itself.
    let failures = 2
    await page.route(/\/api\/session\/[^/]+\/prompt$/, (route) =>
      route.request().method() === "POST" && failures-- > 0 ? route.fulfill({
            status: 500,
            json: { message: "Prompt admission failed" },
            headers: { "access-control-allow-origin": "*" },
          }) : route.fallback(),
    )

    await view.build.click()
    await expect(view.editor).toHaveText("Строй по плану.")
    await expect(view.build).toBeEnabled()
    await view.build.click()
    await expect.poll(() => view.sent).toEqual([{ sessionID: conversations.sales.id, text: "Строй по плану." }])
  })

  test("while it is built, its steps are marked in the conversation", async ({ page }) => {
    const view = await openPlan(
      page,
      [
        message("msg_1", task, 0),
        answer("msg_2", text, 1, "plan"),
        message("msg_3", "Строй по плану.", 2),
        {
          id: "msg_4",
          type: "assistant",
          agent: "build",
          model: { id: "sol", providerID: "opencode" },
          cost: 0,
          tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: T0 + 3 },
          content: [
            {
              id: "call_todo",
              type: "tool",
              name: "todowrite",
              state: {
                status: "completed",
                input: {
                  todos: [
                    { content: "Загрузить файл и исправить тип даты", status: "completed", priority: "high" },
                    { content: "Убрать возвраты", status: "completed", priority: "high" },
                    { content: "Сложить продажи по магазину и месяцу", status: "in_progress", priority: "high" },
                    { content: "Сохранить пакет «Продажи по магазинам»", status: "pending", priority: "high" },
                  ],
                },
                content: [{ type: "text", text: "2/4 completed" }],
                metadata: {},
              },
              time: { created: T0 + 3, ran: T0 + 3, completed: T0 + 4 },
            },
          ],
        },
      ],
      {
        sessions: [{ ...conversations.sales, agent: "build" }],
        sessionStatus: { [conversations.sales.id]: { type: "running" } },
      },
    )

    const steps = page.getByRole("list", { name: "Строю по плану", exact: true })
    await expect(steps.getByRole("listitem")).toHaveText([/Загрузить файл.*готово/, /Убрать возвраты.*готово/, /Сложить продажи.*сейчас/, /Сохранить пакет/])
    await expect(view.build).toHaveCount(0)
    await expect(view.plan).toHaveAttribute("aria-pressed", "false")
    await page.screenshot({ path: test.info().outputPath("steps.png") })
  })

  test("is built in a closed network as well", async ({ page }) => {
    const view = await openPlan(page, [message("msg_1", task, 0), answer("msg_2", text, 1, "plan")], {
      onRpc: ({ rpcID, method }) =>
        rpcID === "loginom.network" && method === "status"
          ? { output: { network: { mode: "closed", allowed: ["https://loginom.example"] } } }
          : undefined,
    })

    await view.build.click()
    await expect.poll(() => view.sent).toEqual([{ sessionID: conversations.sales.id, text: "Строй по плану." }])
    expect(view.switches).toEqual(["build"])
  })
})
