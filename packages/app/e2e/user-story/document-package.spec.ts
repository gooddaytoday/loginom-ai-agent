import { expect, test, type Page } from "@playwright/test"
import { filename, loginomFilename, mockDocumentPackage, output, sessionID, wordOutput } from "../utils/document-package"
import { draftHref } from "../utils/app"
import { expectAppVisible } from "../utils/waits"

async function open(page: Page, mode: Parameters<typeof mockDocumentPackage>[1]) {
  const fixture = await mockDocumentPackage(page, mode)
  await page.goto("/page/loginom-gui/document-package")
  await expectAppVisible(page.getByRole("heading", { name: "Документировать пакет" }))

  return fixture
}

test("Loginom package actions use the draft model and change it for one run only", async ({ page }, info) => {
  const draft = "draft_action_model"
  await mockDocumentPackage(page, "loginom", draft)
  await page.goto(draftHref(draft))
  const composerModel = page.locator('[data-action="composer-model"]')
  await expect(composerModel).toContainText("Test Model")
  await composerModel.click()
  await page.getByRole("option", { name: /Alternative Model/ }).click({ timeout: 10_000 })
  await expect(composerModel).toContainText("Alternative Model")

  await page.locator('[data-action="composer-attach"]').click()
  await page.getByRole("menuitem", { name: "Выбрать пакет из Loginom…", exact: true }).click()
  await page.getByRole("dialog", { name: "Из Loginom" }).getByRole("button", { name: /Качество данных\.lgp/ }).click()
  const actions = page.getByRole("group", { name: "Что сделать с пакетом" })
  const start = page.getByRole("button", { name: "Разрешить и запустить" })

  await actions.getByRole("button", { name: "Документировать", exact: true }).click()
  await page.getByRole("button", { name: "Далее", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Что увидит модель" })).toBeVisible()

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.screenshot({ path: info.outputPath(`action-model-${width}.png`), animations: "disabled" })
  }

  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(page.getByText("Alternative Model", { exact: true })).toBeVisible()
  await expect(start).toBeEnabled()
  await expect(page.getByRole("combobox", { name: "Модель" })).toHaveCount(0)

  await page.getByRole("button", { name: "Изменить", exact: true }).click()
  await page.getByRole("combobox", { name: "Модель" }).selectOption("test/test-model")
  await expect(page.getByText("Test Model", { exact: true })).toBeVisible()
  const created = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/session" && request.method() === "POST")
  await start.click()
  expect((await created).postDataJSON()).toMatchObject({ model: { id: "test-model", providerID: "test" } })

  await page.goBack()
  await expect(composerModel).toContainText("Alternative Model")
  await actions.getByRole("button", { name: "Проверить", exact: true }).click()
  await page.getByRole("button", { name: "Далее", exact: true }).click()
  await expect(page.getByText("Alternative Model", { exact: true })).toBeVisible()
  await expect(start).toBeEnabled()
  await expect(page.getByRole("combobox", { name: "Модель" })).toHaveCount(0)
})

test("the wizard leaves execution when the server silently stops responding", async ({ page }) => {
  await page.addInitScript(() => {
    const native = AbortSignal.timeout
    AbortSignal.timeout = (milliseconds) => native(milliseconds === 300_000 ? 1_000 : milliseconds)
  })
  await open(page, "timeout")
  await access(page)
  await page.getByRole("button", { name: "Разрешить и запустить" }).click()
  await expect(page.getByRole("heading", { name: "Нужно проверить состояние" })).toBeVisible()
  await page.getByRole("button", { name: "Проверить состояние", exact: true }).click()
  await expect(page.getByRole("heading", { name: "Готово", exact: true })).toBeVisible()
})

test("stopping before admission removes the unused session and package copy", async ({ page }) => {
  const fixture = await open(page, "cancel-before-start")
  await access(page)
  await page.getByRole("button", { name: "Разрешить и запустить" }).click()
  await fixture.creating
  await page.getByRole("button", { name: "Остановить", exact: true }).click()
  fixture.release()
  await expect(page.getByRole("heading", { name: "Запуск остановлен" })).toBeVisible()
  await fixture.removed
  expect(await fixture.copyFinished).toMatchObject({ input: { keep: false } })
  await expect(page.getByRole("button", { name: "Открыть полный разговор" })).toHaveCount(0)
})

test("stopping during admission still interrupts the run when the reply is lost", async ({ page }) => {
  const fixture = await open(page, "lost-admission")
  await access(page)
  await page.getByRole("button", { name: "Разрешить и запустить" }).click()
  await fixture.admitted
  await page.getByRole("button", { name: "Остановить", exact: true }).click()
  fixture.release()
  await expect(page.getByRole("heading", { name: "Запуск остановлен" })).toBeVisible()
  expect(await fixture.stopped).toBe("false")
})

test("the wizard can clean a prepared copy without its reply or browser randomUUID", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Crypto.prototype, "randomUUID", { value: undefined })
  })
  const fixture = await open(page, "lost-copy")
  await access(page)
  await page.getByRole("button", { name: "Разрешить и запустить" }).click()
  await expect(page.getByRole("heading", { name: "Не удалось" })).toBeVisible()
  const runID = await fixture.preparing
  expect(runID).toEqual(expect.stringMatching(/^\S+$/))
  expect(await fixture.copyFinished).toEqual({ input: { runID, keep: false } })
})

test("Document on the Packages page carries the selected Loginom package into the wizard", async ({ page }) => {
  await mockDocumentPackage(page, "loginom")
  await page.goto("/page/loginom-gui/packages")
  await page.getByRole("button", { name: "Из Loginom" }).click()
  await page.getByRole("dialog", { name: "Из Loginom" }).getByRole("button", { name: /Качество данных\.lgp/ }).click()
  await expect(page.getByRole("heading", { name: loginomFilename })).toBeVisible()
  await page.getByRole("button", { name: /^Документировать/ }).click()
  await expect(page.getByRole("heading", { name: "Документировать пакет" })).toBeVisible()
  await expect(page.getByText(`«${loginomFilename}» · Loginom · /user`)).toBeVisible()
  await expect(page.getByRole("button", { name: "Далее" })).toBeEnabled()

  await page.getByRole("button", { name: "Выбрать пакет" }).click()
  await page.getByRole("dialog", { name: "Документировать: какой пакет?", exact: true })
    .getByRole("button", { name: "Выбрать файл .lgp с компьютера", exact: true }).click()
  await page.getByLabel("Локальный пакет (.lgp)", { exact: true }).fill(`/fixture/${filename}`)
  await expect(page.getByRole("button", { name: "Далее" })).toBeEnabled()
})

async function loginomAccess(page: Page, capturePicker?: () => Promise<Buffer>) {
  await page.getByRole("button", { name: "Выбрать пакет" }).click()
  const picker = page.getByRole("dialog", { name: "Документировать: какой пакет?" })
  const entry = picker.getByRole("button", { name: /Качество данных\.lgp/ })
  await expect(entry).toBeVisible()
  await capturePicker?.()
  await entry.click()
  await expect(page.getByText(`«${loginomFilename}» · Loginom · /user`)).toBeVisible()
  await page.getByRole("checkbox", { name: "PDF" }).uncheck()
  await page.getByRole("checkbox", { name: "Word" }).check()
  await page.getByRole("button", { name: "Далее" }).click()
  await expect(page.getByText(`Скачает «${loginomFilename}» из папки /user в Loginom и сохранит копию в папке разговора.`))
    .toBeVisible()
  await page.getByRole("combobox", { name: "Модель" }).selectOption("test/test-model")
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`downloads the selected Loginom package for Word at width ${viewport.width}`, async ({ page }, info) => {
    await page.setViewportSize(viewport)
    const fixture = await open(page, "loginom")
    const screenshot = (step: string) => page.screenshot({ path: info.outputPath(`loginom-${step}-${viewport.width}.png`) })
    await loginomAccess(page, () => screenshot("picker"))
    const start = page.getByRole("button", { name: "Разрешить и запустить" })
    await expect(start).toBeInViewport()
    const report = "Качество данных — описание.docx"
    await expect(page.getByRole("listitem").filter({ hasText: / — описание\./ })).toHaveText([report])
    expect(fixture.requests).toEqual([])
    await screenshot("access")
    await start.click()

    const prepared = await fixture.preparing
    expect(prepared).toEqual({ runID: expect.any(String), loginom: { path: `/user/${loginomFilename}`, generation: 1 } })
    expect(await fixture.downloading).toEqual({
      input: { runID: expect.any(String), sessionID, language: "ru" },
    })
    await expect(page.getByRole("list", { name: "Выполнение" }).locator('[aria-current="step"]'))
      .toHaveText("1. Чтение пакета")
    await expect(page.getByRole("status").filter({ hasText: `Скачиваем «${loginomFilename}» из Loginom` })).toBeVisible()
    expect(fixture.requests).toEqual(["download"])
    await screenshot("download")
    fixture.completeDownload()

    expect(await fixture.admitted).toMatchObject({
      input: { sessionID, profile: "package-docs", documentationFile: loginomFilename, text: expect.stringContaining("docx") },
    })
    expect(fixture.requests).toEqual(["download", "start"])
    await expect(page.getByRole("heading", { name: "Готово", exact: true })).toBeVisible()
    await expect(page.getByText(wordOutput, { exact: false })).toBeVisible()
    await screenshot("result")
    await page.getByRole("button", { name: "Обсудить в чате" }).click()
    await expect(page.getByText(`Разрешено один раз скачать «${loginomFilename}» из Loginom`)).toBeVisible()
    await expect(page.getByText(`Приложение скачало «${loginomFilename}» из Loginom`)).toBeVisible()
    const attachments = page.locator('[data-component="composer-attachments"]')
    await expect(attachments.getByText(report, { exact: true })).toBeVisible()
    await expect(attachments.locator('[data-component="attachment-card"]')).toHaveCount(1)
    await screenshot("timeline")
  })
}

for (const width of [1440, 390]) test(`a rejected Loginom download keeps the run folder and explains how to retry at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 844 })
  const fixture = await open(page, "loginom")
  await loginomAccess(page)
  await page.getByRole("button", { name: "Разрешить и запустить" }).click()
  await fixture.downloading
  fixture.failDownload("denied")
  await expect(page.getByRole("heading", { name: "Не удалось скачать пакет" })).toBeVisible()
  await expect(page.getByText("Агент не запущен. Проверьте подключение к Loginom и доступ к пакету перед повтором.")).toBeVisible()
  await fixture.removed
  expect(await fixture.copyFinished).toMatchObject({ input: { keep: true } })
  expect(fixture.requests).toEqual(["download"])

  const again = page.getByRole("button", { name: "Запустить ещё раз" })
  await expect(again).toBeEnabled()
  await page.screenshot({ path: info.outputPath(`loginom-download-failed-${width}.png`) })
  await again.click()
  await expect(page.getByText(`«${loginomFilename}» · Loginom · /user`)).toBeVisible()
  await expect(page.getByRole("checkbox", { name: "Word" })).toBeChecked()
  expect(fixture.requests).toEqual(["download"])
})

test("a disconnected Loginom download can keep its folder after reconnecting", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const fixture = await open(page, "loginom")
  await loginomAccess(page)
  await page.getByRole("button", { name: "Разрешить и запустить" }).click()
  await fixture.downloading
  fixture.setCleanupOffline("both")
  fixture.failDownload("offline")

  await expect(page.getByRole("heading", { name: "Очистка не подтверждена" })).toBeVisible()
  await expect(page.getByText("Агент не запущен.", { exact: false })).toBeVisible()
  await expect(page.getByText("Запуск мог продолжиться", { exact: false })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Запустить ещё раз" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Открыть полный разговор" })).toHaveCount(0)
  const retry = page.getByRole("button", { name: "Повторить очистку" })
  await expect(retry).toBeEnabled()
  expect(fixture.discards).toEqual([{ input: { runID: expect.any(String), keep: true } }])
  expect(fixture.deletes).toEqual([`/api/session/${sessionID}`])
  expect(fixture.requests).toEqual(["download"])
  await page.screenshot({ path: info.outputPath("loginom-offline-390.png") })

  fixture.setCleanupOffline("session")
  await retry.click()
  await expect.poll(() => fixture.deletes.length).toBe(2)
  await expect(retry).toBeEnabled()
  expect(fixture.discards).toEqual([fixture.discards[0], fixture.discards[0]])

  fixture.setCleanupOffline()
  fixture.setSessionAbsent()
  await retry.click()
  await expect(page.getByRole("heading", { name: "Не удалось скачать пакет" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Запустить ещё раз" })).toBeEnabled()
  expect(fixture.discards).toEqual([fixture.discards[0], fixture.discards[0]])
  expect(fixture.deletes).toEqual(Array(3).fill(`/api/session/${sessionID}`))
  expect(fixture.requests).toEqual(["download"])
})

test("the wizard can retry cleanup when preparation and cleanup replies were lost", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const fixture = await open(page, "loginom")
  await loginomAccess(page)
  fixture.setPrepareOffline()
  fixture.setCleanupOffline("both")
  await page.getByRole("button", { name: "Разрешить и запустить" }).click()

  await expect(page.getByRole("heading", { name: "Очистка не подтверждена" })).toBeVisible()
  await expect(page.getByText("Агент не запущен.", { exact: false })).toBeVisible()
  await expect(page.getByRole("button", { name: "Проверить состояние" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Запустить ещё раз" })).toHaveCount(0)
  const retry = page.getByRole("button", { name: "Повторить очистку" })
  await expect(retry).toBeEnabled()
  const preparation = await fixture.preparing
  expect(fixture.discards).toEqual([{ input: { runID: expect.any(String), keep: false } }])
  expect(preparation).toMatchObject({ runID: fixture.discards[0]?.input.runID })
  await page.screenshot({ path: info.outputPath("loginom-prepare-offline-390.png") })

  fixture.setCleanupOffline()
  await retry.click()
  await expect(page.getByRole("heading", { name: "Не удалось подготовить пакет" })).toBeVisible()
  const again = page.getByRole("button", { name: "Запустить ещё раз" })
  await expect(again).toBeEnabled()
  expect(fixture.discards).toEqual([fixture.discards[0], fixture.discards[0]])
  expect(fixture.deletes).toEqual([])
  expect(fixture.requests).toEqual([])
  await again.click()
  await expect(page.getByText(`«${loginomFilename}» · Loginom · /user`)).toBeVisible()
  await expect(page.getByRole("checkbox", { name: "Word" })).toBeChecked()
})

async function access(page: Page) {
  await expect(page.getByRole("button", { name: "Далее" })).toBeDisabled()
  await page.getByLabel("Локальный пакет (.lgp)").fill(`/fixture/${filename}`)
  await page.getByRole("button", { name: "Далее" }).click()
  await expect(page.getByRole("heading", { name: "Сначала приложение" })).toBeVisible()
  await expect(page.getByText(/передаются|внешний сервис/i)).toHaveCount(0)
  await page.getByRole("combobox", { name: "Модель" }).selectOption("test/test-model")
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`stopping a Loginom download at width ${viewport.width} discards the unused run`, async ({ page }, info) => {
    await page.setViewportSize(viewport)
    const fixture = await open(page, "loginom")
    await loginomAccess(page)
    await page.getByRole("button", { name: "Разрешить и запустить" }).click()
    await fixture.downloading
    await page.getByRole("button", { name: "Остановить", exact: true }).click()
    fixture.failDownload("offline")

    await expect(page.getByRole("heading", { name: "Запуск остановлен" })).toBeVisible()
    await fixture.removed
    expect(await fixture.copyFinished).toMatchObject({ input: { keep: false } })
    expect(fixture.requests).toEqual(["download"])
    await page.screenshot({ path: info.outputPath(`cancelled-${viewport.width}.png`) })
  })

  test(`documents a package for a colleague at width ${viewport.width}`, async ({ page }, info) => {
    await page.setViewportSize(viewport)
    const fixture = await open(page, "ready")
    await page.getByRole("checkbox", { name: "PDF" }).uncheck()
    await page.getByLabel("Локальный пакет (.lgp)").fill(`/fixture/${filename}`)
    await expect(page.getByRole("button", { name: "Далее" })).toBeDisabled()
    await page.getByRole("checkbox", { name: "PDF" }).check()
    await expect(page.getByRole("radio", { name: "Кратко", exact: true })).toHaveAccessibleDescription(
      "Назначение и основные шаги",
    )
    await expect(page.getByRole("radio", { name: "Подробно", exact: true })).toHaveAccessibleDescription(
      "Каждый узел и поток данных",
    )
    const custom = page.getByRole("radio", { name: "Своё", exact: true })
    await expect(custom).toHaveAccessibleDescription("Агент напишет документ по вашему описанию")
    await custom.check()
    await expect(page.getByRole("button", { name: "Далее" })).toBeDisabled()
    const description = page.getByLabel("Какая документация нужна")
    await expect(description).toHaveAttribute("placeholder", /инструкцию для бизнес-пользователя/)
    await description.fill("Укажите, какие данные нужны на входе.")
    await page.getByRole("checkbox", { name: "Word" }).check()
    await page.getByRole("checkbox", { name: "Markdown" }).check()
    await page.screenshot({ path: info.outputPath(`formats-${viewport.width}.png`) })
    await page.getByRole("button", { name: "Далее" }).click()
    await expect(page.getByRole("listitem").filter({ hasText: / — описание\./ })).toHaveText([
      "Учебный — описание.pdf",
      "Учебный — описание.docx",
      "Учебный — описание.md",
    ])
    await page.getByRole("button", { name: "Назад" }).click()
    await page.getByRole("checkbox", { name: "Word" }).uncheck()
    await page.getByRole("checkbox", { name: "Markdown" }).uncheck()
    await page.getByRole("button", { name: "Далее" }).click()
    await expect(page.getByRole("listitem").filter({ hasText: / — описание\./ })).toHaveText(["Учебный — описание.pdf"])
    await expect(page.getByText(/ваше описание/)).toBeVisible()
    await expect(page.getByRole("heading", { name: "Агент сможет", exact: true })).toBeVisible()
    await expect(page.getByRole("heading", { name: "Агент не сможет", exact: true })).toBeVisible()
    await page.getByRole("combobox", { name: "Модель" }).selectOption("test/test-model")
    const start = page.getByRole("button", { name: "Разрешить и запустить" })
    await expect(start).toBeInViewport()
    await page.getByRole("heading", { name: "Что увидит модель" }).scrollIntoViewIfNeeded()
    await expect(start).toBeInViewport()
    await page.screenshot({ path: info.outputPath(`access-${viewport.width}.png`) })
    await start.click()
    expect(await fixture.admitted).toMatchObject({
      input: {
        sessionID,
        profile: "package-docs",
        documentationFile: filename,
        customDocumentation: true,
        text: expect.stringContaining("Укажите, какие данные нужны на входе."),
      },
    })
    await expect(page.getByRole("heading", { name: "Готово" })).toBeVisible()
    await expect(page.getByText(output, { exact: false })).toBeVisible()
    await expect(page.getByRole("heading", { name: "Что проверило приложение" })).toBeVisible()
    await page.screenshot({ path: info.outputPath(`result-${viewport.width}.png`) })
  })
}

for (const [mode, label] of [
  ["unconfirmed", "Результат не подтверждён"],
  ["failed", "Не удалось"],
  ["unknown", "Нужно проверить состояние"],
  ["stopped", "Запуск остановлен"],
] as const) {
  test(label, async ({ page }) => {
    const fixture = await open(page, mode)

    if (mode === "unconfirmed") {
      await page.getByRole("checkbox", { name: "Word" }).check()
      await page.getByRole("checkbox", { name: "Markdown" }).check()
    }

    await access(page)
    await page.getByRole("button", { name: "Разрешить и запустить" }).click()

    if (mode === "stopped") {
      await fixture.admitted
      await page.getByRole("button", { name: "Остановить", exact: true }).click()
      expect(await fixture.stopped).toBe("false")
    }

    await expect(page.getByRole("heading", { name: label, exact: true })).toBeVisible()

    if (mode === "unknown") {
      await expect(page.getByRole("button", { name: "Запустить ещё раз" })).toHaveCount(0)
      await page.getByRole("button", { name: "Проверить состояние", exact: true }).click()
      await expect(page.getByRole("heading", { name: "Готово", exact: true })).toBeVisible()
    } else if (mode === "unconfirmed") {
      expect(await fixture.admitted).toMatchObject({ input: { text: expect.stringContaining("pdf, docx, md") } })
      await expect(page.getByText(output, { exact: false })).toBeVisible()
      await expect(page.getByText(/описание\.docx|описание\.md/)).toHaveCount(0)
    } else {
      await expect(page.getByText("Нет подтверждённых файлов.")).toBeVisible()
    }
  })
}
