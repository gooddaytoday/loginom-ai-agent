import { expect, test } from "@playwright/test"
import { draftHref } from "../utils/app"
import { gateEditor, gateScreenshot, sendGatePrompt, withGate } from "../utils/gate"
import {
  existingConversation,
  gateLoginom,
  gateMessageContents,
  gateScenarios,
  gateToolReceipts,
  publicStand,
  salesPackage,
} from "../utils/gate-scenarios"
import { APP_READY_TIMEOUT } from "../utils/waits"

test("Сценарий 1. Первый запуск", async ({ page, baseURL }, info) => {
  await withGate(page, baseURL, "first", async ({ url, loginomURL, requests }) => {
    await test.step("В новом разговоре модель уже выбрана", async () => {
      await expect(gateEditor(page)).toBeEditable({ timeout: APP_READY_TIMEOUT })
      await expect(page.locator('[data-action="composer-model"]:visible')).toContainText("Тестовая модель")
      await gateScreenshot(page, info, "1-new-conversation")
    })
    await test.step("Стартовый экран показывает примеры задач", async () => {
      const examples = page.getByRole("region", { name: "Примеры задач" })
      await expect(examples.getByRole("button", { name: /Задокументировать пакет/ })).toBeVisible()
    })
    await test.step("Подключить Loginom в настройках и увидеть адрес и статус", async () => {
      await page.goto(new URL("/settings?tab=loginom", url).href)
      const settings = page.getByRole("tabpanel", { name: "Loginom", exact: true })
      const address = settings.getByRole("textbox", { name: "Адрес", exact: true })
      await expect(settings.getByRole("status")).toHaveText("Не подключён")
      await address.fill(loginomURL)
      await settings.getByRole("textbox", { name: "Пользователь", exact: true }).fill(gateLoginom.username)
      await settings.getByRole("checkbox", { name: "Пароль не нужен", exact: true }).press("Space")
      await settings.getByLabel("Пароль", { exact: true }).fill(gateLoginom.password)
      await settings.getByRole("button", { name: "Проверить", exact: true }).click()
      await expect(settings.getByRole("status")).toContainText("Проверено, ещё не сохранено")
      await settings.getByRole("button", { name: "Сохранить", exact: true }).click()
      const connected = settings
        .getByRole("status")
        .getByText(`Подключён как ${gateLoginom.username} · папка ${gateLoginom.folder}`, { exact: true })
      await expect(connected).toBeVisible()
      await page.reload()
      await expect(address).toHaveValue(loginomURL)
      await expect(connected).toBeVisible()
      await gateScreenshot(page, info, "1-loginom-settings")
      await page.goBack()
    })
    await test.step("Отправить первый вопрос и увидеть ответ", async () => {
      const { prompt, answer } = gateScenarios.first
      await sendGatePrompt(page, prompt)
      await expect(page.getByText(answer, { exact: true })).toBeVisible()
      expect(JSON.stringify(requests)).toContain(prompt)
      await gateScreenshot(page, info, "1-first-answer")
    })
  })
})

test("Сценарий 1. Подключить учебный Loginom из карточки в чате", async ({ page, baseURL }, info) => {
  await withGate(page, baseURL, "publicConnection", async ({ publicChecks, requests }) => {
    const { prompt, waiting, answer } = gateScenarios.publicConnection
    await sendGatePrompt(page, prompt)
    const card = page.getByRole("region", { name: "Подключиться к Loginom", exact: true })
    const connect = card.getByRole("button", { name: "Подключить публичный стенд", exact: true })
    await expect(page.getByText(waiting, { exact: true })).toBeVisible()
    await expect(gateEditor(page)).toBeEditable()
    await expect(card.getByText(publicStand.url, { exact: true })).toBeVisible()
    await expect(card.getByText(publicStand.username, { exact: true })).toBeVisible()
    await expect(card.getByText(/без пароля/)).toBeVisible()
    await expect(connect).toBeEnabled()
    await connect.scrollIntoViewIfNeeded()
    await gateScreenshot(page, info, "1-loginom-chat-card")
    await connect.click()
    await expect.poll(() => publicChecks).toEqual([
      {
        input: {
          ...publicStand,
          revision: 0,
          password: { operation: "empty" },
        },
      },
    ])
    await expect(card).toBeHidden()
    await expect(page.getByText("Подключено", { exact: true })).toBeVisible()
    await expect(page.getByText(answer, { exact: true })).toBeVisible()
    expect(requests.flatMap((request) => gateMessageContents(request, "user"))).toContain(
      "Loginom подключён. Продолжи предыдущую задачу пользователя.",
    )
    await gateScreenshot(page, info, "1-loginom-chat-resumed")
  })
})

test("Сценарий 4. Правила отдела", async ({ page, baseURL }, info) => {
  await withGate(page, baseURL, "instructions", async ({ url, requests, openedPackages }) => {
    const rules =
      "Узлы называй по смыслу, по-русски. Перед расчётом выручки — проверка пустых значений. В каждом модуле — заметка: что делает и кто отвечает."
    const receipt = expect.objectContaining({
      prepared: true,
      workspace: expect.objectContaining({
        operation_id: salesPackage.operationID,
        status: "READY",
        package_ref: expect.objectContaining({ path: salesPackage.path, name: salesPackage.name, persisted: true }),
      }),
    })
    const readingRequest = () =>
      requests.find((request) => gateToolReceipts(request).some((reply) => receipt.asymmetricMatch(reply)))

    const label = page.getByText("Учёл ваши инструкции", { exact: true })
    const summary = page.getByRole("button", { name: /^Работал .+ · учёл ваши инструкции$/ })
    const expanded = page.getByRole("button", { name: /^Работал/ })
    const skill = page.getByRole("button", { name: "Использовано 1 Навык", exact: true })
    const loginomStep = page.getByText("Выполнил шаг в Loginom", { exact: true })
    const answer = page.getByText(gateScenarios.instructions.answer, { exact: true })
    await sendGatePrompt(page, existingConversation.first.prompt)
    await expect(page.getByText(existingConversation.first.answer, { exact: true })).toBeVisible()
    await expect(summary).toHaveCount(0)
    await expect(page).toHaveURL(/\/session\//)
    const existing = page.url()

    await test.step("Сохранить правила отдела в настройках инструкций", async () => {
      await page.goto(new URL("/settings?tab=instructions", url).href)
      const settings = page.getByRole("tabpanel", { name: "Инструкции", exact: true })
      const text = settings.getByRole("textbox", { name: "Инструкции", exact: true })
      const save = settings.getByRole("button", { name: "Сохранить", exact: true })
      await text.fill(rules)
      await save.click()
      await expect(settings.getByRole("status")).toHaveText("")
      let failedReads = 0
      // Keep the one-shot route on the context so expiry cannot detach in-flight renderer routes.
      await page.context().route(
        (target) => target.origin === url && target.pathname === "/api/rpc/loginom.instructions/read",
        async (route) => {
          failedReads++
          await route.abort()
        },
        { times: 1 },
      )
      await page.reload()
      await expect(text).toHaveValue(rules)
      expect(failedReads).toBe(1)
      await expect(settings.getByText(/во всех разговорах этого профиля/)).toBeVisible()
    })
    await test.step("Следующий ход в открытом ранее разговоре учитывает правила отдела", async () => {
      await page.goto(existing)
      const { prompt, answer } = existingConversation.followUp
      await sendGatePrompt(page, prompt)
      await expect(page.getByText(answer, { exact: true })).toBeVisible()
      await expect(summary).toBeVisible()
      await summary.click()
      await expect(label).toBeVisible()
      const request = requests.findLast((request) => gateMessageContents(request, "user").includes(prompt))
      expect(gateMessageContents(request, "system").join("\n")).toContain(rules)
      await gateScreenshot(page, info, "4-existing-conversation")
    })
    await test.step("Дымовая проверка чтения пакета «Продажи» в новом разговоре", async () => {
      await page.goto(new URL(draftHref("gate-rules"), url).href)
      const { prompt, answer } = gateScenarios.instructions
      await sendGatePrompt(page, prompt)
      await expect.poll(() => requests.flatMap(gateToolReceipts), { timeout: 90_000 }).toContainEqual(receipt)
      await expect(page.getByText(answer, { exact: true })).toBeVisible()
      expect(openedPackages).toEqual([salesPackage.path])
    })
    await test.step("Модель получила сохранённые правила в новом разговоре", async () => {
      expect(gateMessageContents(readingRequest(), "system").join("\n")).toContain(rules)
    })
    await test.step("Метка входит в сводку работы и в список шагов при раскрытии", async () => {
      await expect(summary).toHaveAttribute("aria-expanded", "false")
      await expect(label).toBeHidden()
      await expect(skill).toBeHidden()
      await expect(loginomStep).toBeHidden()
      await expect(answer).toBeVisible()
      await page.reload()
      await expect(summary).toBeVisible()
      await expect(skill).toBeHidden()
      await expect(loginomStep).toBeHidden()
      await expect(answer).toBeVisible()
      await summary.scrollIntoViewIfNeeded()
      await gateScreenshot(page, info, "4-sales-compact")

      await summary.click()
      await expect(expanded).toHaveAttribute("aria-expanded", "true")
      const steps = page.getByRole("list").filter({ has: label })
      await expect(steps.getByRole("listitem").first()).toHaveText("Учёл ваши инструкции")
      await expect(steps.getByRole("button", { name: "Использовано 1 Навык", exact: true })).toBeVisible()
      await expect(steps.getByText("Выполнил шаг в Loginom", { exact: true })).toBeVisible()
      await expect(answer).toBeVisible()
      await steps.getByRole("listitem").first().scrollIntoViewIfNeeded()
      await gateScreenshot(page, info, "4-sales-expanded")

      await expanded.click()
      await expect(label).toBeHidden()
      await expect(skill).toBeHidden()
      await expect(loginomStep).toBeHidden()
      await expect(answer).toBeVisible()

      await page.getByRole("button", { name: "Подробно", exact: true }).filter({ visible: true }).click()
      await expect(summary).toHaveCount(0)
      await expect(steps.getByRole("listitem").first()).toHaveText("Учёл ваши инструкции")
      await expect(steps.getByRole("button", { name: "Использовано 1 Навык", exact: true })).toBeVisible()
      await expect(steps.getByText("Выполнил шаг в Loginom", { exact: true })).toBeVisible()
      await expect(answer).toBeVisible()
    })
  })
})
