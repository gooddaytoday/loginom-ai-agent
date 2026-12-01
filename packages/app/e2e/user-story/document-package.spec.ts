import { expect, test, type Page } from "@playwright/test"
import { filename, mockDocumentPackage, output, sessionID } from "../utils/document-package"
import { expectAppVisible } from "../utils/waits"

async function open(page: Page, mode: Parameters<typeof mockDocumentPackage>[1]) {
  const fixture = await mockDocumentPackage(page, mode)
  await page.goto("/page/loginom-gui/document-package")
  await expectAppVisible(page.getByRole("heading", { name: "Документировать пакет" }))

  return fixture
}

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

test("Document on the Packages page opens the wizard and asks for the local copy of a Loginom package", async ({
  page,
}) => {
  await mockDocumentPackage(page, "ready")
  const sales = { kind: "package", name: "Продажи.lgp", path: "/user/Продажи.lgp", modifiedAt: "2026-11-25T12:00:00Z", sizeBytes: 24576 }
  await page.route(/\/api\/rpc\/loginom\.(?:connection|packages)\//, (route) => {
    const method = new URL(route.request().url()).pathname.split("/").at(-1)

    if (method === "status") {
      const connection = { revision: 1, generation: 1, url: "https://loginom.test/", username: "analyst", folder: "/user" }

      return route.fulfill({
        json: { output: { ok: true, value: { ...connection, hasPassword: false, state: "ready", failed: false } } },
      })
    }

    if (method === "list") return route.fulfill({ json: { output: { folder: "/user", entries: [sales], slow: false } } })

    return route.fallback()
  })
  await page.goto("/page/loginom-gui/packages")
  await page.getByRole("button", { name: "Из Loginom" }).click()
  await page.getByRole("dialog", { name: "Из Loginom" }).getByRole("button", { name: /Продажи\.lgp/ }).click()
  await expect(page.getByRole("heading", { name: "Продажи.lgp" })).toBeVisible()
  await page.getByRole("button", { name: /^Документировать/ }).click()
  await expect(page).toHaveURL(/\/page\/loginom-gui\/document-package$/)
  await expect(page.getByRole("heading", { name: "Документировать пакет" })).toBeVisible()
  await expect(page.getByText("«Продажи.lgp» — пакет из Loginom", { exact: false })).toBeVisible()
  await expect(page.getByLabel("Локальный пакет (.lgp)")).toHaveValue("")
  await page.getByLabel("Локальный пакет (.lgp)").fill(`/fixture/${filename}`)
  await expect(page.getByText("«Продажи.lgp» — пакет из Loginom", { exact: false })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Далее" })).toBeEnabled()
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
  test(`documents a package for a colleague at width ${viewport.width}`, async ({ page }, info) => {
    await page.setViewportSize(viewport)
    const fixture = await open(page, "ready")
    await page.getByRole("checkbox", { name: "PDF" }).uncheck()
    await page.getByLabel("Локальный пакет (.lgp)").fill(`/fixture/${filename}`)
    await expect(page.getByRole("button", { name: "Далее" })).toBeDisabled()
    await page.getByRole("checkbox", { name: "PDF" }).check()
    await page.getByRole("radio", { name: "Своё" }).check()
    await expect(page.getByRole("button", { name: "Далее" })).toBeDisabled()
    await page.getByLabel("Какая документация нужна").fill("Укажите, какие данные нужны на входе.")
    await page.getByRole("button", { name: "Далее" }).click()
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
