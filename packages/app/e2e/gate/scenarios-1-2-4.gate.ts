import { expect, test } from "@playwright/test"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { draftHref, sessionHref } from "../utils/app"
import { gateEditor, gateScreenshot, sendGatePrompt, withGate } from "../utils/gate"
import {
  existingConversation,
  gateLoginom,
  gateMessageContents,
  gateModelID,
  gateScenarios,
  gateToolReceipts,
  publicStand,
  salesPackage,
  wizardDocumentation,
} from "../utils/gate-scenarios"
import { APP_READY_TIMEOUT } from "../utils/waits"

async function readReports(pdfPath: string, wordPath: string) {
  const [pdf, word] = await Promise.all([readFile(pdfPath), readFile(wordPath)])
  expect(pdf.subarray(0, 5).toString()).toBe("%PDF-")
  expect(word.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
  return { pdf, word }
}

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

test("Сценарий 2. Описать пакет для коллеги", async ({ page, baseURL }, info) => {
  await withGate(page, baseURL, "documentation", async ({ url, directory, requests }) => {
    const packageName = path.basename(gateLoginom.documentationPath)
    const packageRow = page
      .getByRole("group", { name: "Содержимое папки", exact: true })
      .getByRole("button")
      .filter({ has: page.getByText(packageName, { exact: true }) })
    await test.step("Документировать локальную копию в разговоре и проверить PDF и Word", async () => {
      const { prompt, answer } = gateScenarios.documentation
      const pdf = "Качество данных.lgp_report.pdf"
      const word = "Качество данных.lgp_report.docx"
      await sendGatePrompt(page, prompt)
      const dock = page.locator('[data-component="dock-prompt"][data-kind="permission"]')
      const approve = dock.getByRole("button", { name: "Разрешить один раз", exact: true })
      const details = dock.getByText("Подробности разрешения", { exact: true })
      const structure = /^\.work\/package-docs\/Качество данных-[a-f0-9]{8}\/structure\.json$/
      const report = /^\.work\/package-docs\/Качество данных-[a-f0-9]{8}\/report\.md$/
      for (const resource of [structure, report, pdf, word]) {
        await test.step(`Разрешение на запись ${resource}`, async () => {
          const file = dock.getByText(resource, { exact: true })
          await expect(approve).toBeVisible()
          await info.attach("Запрошенные ресурсы", {
            body: (await dock.locator('[data-slot="permission-patterns"] code').allTextContents()).join("\n"),
            contentType: "text/plain",
          })
          await expect(details).toBeVisible()
          await expect(file).toBeHidden()
          await details.click()
          await expect(file).toBeVisible()
          if (resource === structure) await gateScreenshot(page, info, "2-documentation-permission")
          await approve.click()
          await expect(file).toBeHidden()
        })
      }
      await expect(page.getByText(answer, { exact: true })).toBeVisible({ timeout: 45_000 })
      const pdfPath = path.join(directory, pdf)
      const wordPath = path.join(directory, word)
      await expect
        .poll(() => requests.map(gateToolReceipts))
        .toContainEqual(
          expect.arrayContaining([
            expect.objectContaining({ output: pdfPath }),
            expect.objectContaining({ output: wordPath }),
          ]),
        )
      const { pdf: pdfBytes, word: wordBytes } = await readReports(pdfPath, wordPath)
      await info.attach(pdf, { body: pdfBytes, contentType: "application/pdf" })
      await info.attach(word, {
        body: wordBytes,
        contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      })
      await gateScreenshot(page, info, "2-documentation-in-chat")
    })
    await test.step("Выбрать исходный пакет из Loginom", async () => {
      await page.goto(new URL("/page/loginom-gui/packages", url).href)
      await expect(page.getByRole("heading", { name: "Пакеты", exact: true })).toBeVisible()
      await page.getByRole("button", { name: "Из Loginom", exact: true }).click()
      await packageRow.click()
      await expect(page.getByRole("dialog", { name: "Из Loginom", exact: true })).toBeHidden()
      await expect(page.getByRole("heading", { name: packageName, exact: true })).toBeVisible()
      await expect(page.getByText(`/user/${packageName}`, { exact: true })).toBeVisible()
      await gateScreenshot(page, info, "2-loginom-package")
    })
    await test.step("Проверить выбор локального файла в мастере", async () => {
      await page.getByRole("button", { name: /^Документировать/ }).click()
      await expect(page.getByRole("heading", { name: "Документировать пакет", exact: true })).toBeVisible()
      await page.getByRole("button", { name: "Выбрать пакет", exact: true }).click()
      await page
        .getByRole("dialog", { name: "Документировать: какой пакет?", exact: true })
        .getByRole("button", { name: "Файл .lgp с компьютера", exact: true })
        .click()
      await page.getByLabel("Локальный пакет (.lgp)", { exact: true }).fill(path.join(directory, packageName))
      await page.getByRole("button", { name: "Далее", exact: true }).click()
      await expect(page.getByText("Приложение скопирует выбранный .lgp в папку разговора.", { exact: true })).toBeVisible()
      await page.getByRole("button", { name: "Назад", exact: true }).click()
    })
    await test.step("Скачать пакет мастером и обсудить оба отчёта в разговоре запуска", async () => {
      await page.getByRole("button", { name: "Выбрать пакет", exact: true }).click()
      await packageRow.click()
      await expect(page.getByText(`«${packageName}» · Loginom · /user`, { exact: true })).toBeVisible()
      await expect(page.getByRole("checkbox", { name: "PDF", exact: true })).toBeChecked()
      await page.getByRole("checkbox", { name: "Word" }).check()
      await page.getByRole("button", { name: "Далее", exact: true }).click()
      const access = [
        [
          "Сначала приложение",
          `Скачает «${packageName}» из папки /user в Loginom и сохранит копию в папке разговора.`,
        ],
        [
          "Агент сможет",
          "Прочитать копию, пользоваться встроенной справкой, заполнить черновик и сохранить документы в папке запуска.",
        ],
        [
          "Агент не сможет",
          "Изменять исходный пакет, подключаться к Loginom, открывать браузер и сайты или запускать программы.",
        ],
        [
          "Что увидит модель",
          "Модель увидит имя и структуру пакета, результат генератора, параметры действия и служебный контекст разговора.",
        ],
      ] as const
      for (const [heading, content] of access) {
        const block = page.getByRole("heading", { name: heading, exact: true }).locator("..")
        await expect(block.locator("p")).toHaveText(content)
      }
      const start = page.getByRole("button", { name: "Разрешить и запустить", exact: true })
      await expect(start).toBeDisabled()
      await page.getByRole("combobox", { name: "Модель", exact: true }).selectOption(gateModelID)
      await start.scrollIntoViewIfNeeded()
      await gateScreenshot(page, info, "2-loginom-wizard-access")
      const created = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/session" &&
          response.request().method() === "POST" &&
          response.ok(),
      )
      const downloaded = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/rpc/loginom.runner/downloadDocumentation",
      )
      await start.click()
      const { data: session }: { data: { id: string; location: { directory: string } } } = await (await created).json()
      expect((await downloaded).status()).toBe(200)
      const result = page.getByRole("status").filter({
        has: page.getByRole("heading", { name: "Что проверило приложение", exact: true }),
      })
      await expect(result).toBeVisible({ timeout: 90_000 })
      await expect(result.getByRole("heading", { level: 2 })).toHaveText("Готово")
      const files = [wizardDocumentation.pdf, wizardDocumentation.word]
      const fileList = result.getByRole("list")
      await expect(fileList.getByRole("listitem")).toHaveCount(files.length)
      for (const filename of files) await expect(fileList.getByText(filename, { exact: false })).toBeVisible()
      await gateScreenshot(page, info, "2-loginom-wizard-result")
      await page.getByRole("button", { name: "Обсудить в чате", exact: true }).click()
      await expect(page).toHaveURL(new URL(sessionHref(session.id, url), url).href)
      await expect(page.getByText(`Разрешено один раз скачать «${packageName}» из Loginom`, { exact: true })).toBeVisible()
      const notice = page.getByText(`Приложение скачало «${packageName}» из Loginom`, { exact: true })
      await expect(notice).toBeVisible()
      await expect(page.getByText(wizardDocumentation.answer, { exact: true })).toBeVisible()
      const attachments = page.locator('[data-component="composer-attachments"]')
      for (const filename of files) await expect(attachments.getByText(filename, { exact: true })).toBeVisible()
      await readReports(
        path.join(session.location.directory, wizardDocumentation.pdf),
        path.join(session.location.directory, wizardDocumentation.word),
      )
      await notice.scrollIntoViewIfNeeded()
      await gateScreenshot(page, info, "2-loginom-wizard-timeline")
    })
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
    await test.step("Открыть разговор и дождаться первого ответа", async () => {
      await sendGatePrompt(page, existingConversation.first.prompt)
      await expect(page.getByText(existingConversation.first.answer, { exact: true })).toBeVisible()
      await expect(summary).toHaveCount(0)
      await expect(page).toHaveURL(/\/session\//)
    })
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
