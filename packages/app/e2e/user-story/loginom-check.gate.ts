import { expect, test, type Page } from "@playwright/test"
import { rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { gateScreenshot, useGateModel, withLoginomGate } from "../utils/loginom-gate"

const checkTitle = "Проверить и улучшить"

const sales = "Продажи.lgp"

const clean = "Контроль.lgp"

async function openCheck(page: Page) {
  const tabs = page.locator('[data-slot="mobile-tabs-trigger"]')

  if (await tabs.isVisible()) await tabs.click()
  await page.getByRole("navigation").getByRole("button", { name: "Каталог", exact: true }).click()
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: checkTitle, exact: true }) })
  await card.getByRole("button", { name: "Запустить", exact: true }).click()
  const details = page.getByRole("dialog", { name: checkTitle })
  await details.getByRole("button", { name: "Запустить", exact: true }).click()
  await expect(page.getByRole("heading", { name: checkTitle, exact: true })).toBeVisible()
}

async function consent(page: Page, remote = false) {
  const next = page.getByRole("button", { name: "Далее", exact: true })
  await expect(next).toBeEnabled()
  await next.click()
  await expect(page.getByText(remote ? "Создать рабочую копию пакета в Loginom" : "Запускать узлы, менять пакет", { exact: false })).toBeVisible()
  await useGateModel(page)
}

async function runCheck(page: Page) {
  const started = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/rpc/loginom.runner/startCheck",
    { timeout: 35_000 },
  )

  await page.getByRole("button", { name: "Разрешить и запустить" }).click()
  const response = await started

  expect(response.status(), await response.text()).toBe(200)
}

test("Check reads local and Loginom packages and opens verified findings", async ({ page, baseURL }, info) => {
  test.setTimeout(120_000)

  if (!baseURL) throw Error("Missing Playwright app URL")

  if (info.project.name !== "390") await page.setViewportSize({ width: 1440, height: 900 })

  await withLoginomGate({ page, baseURL, scenario: "check", info }, async (gate) => {
    const before = (await gate.status()).check
    expect(before).toBeDefined()

    await openCheck(page)
    const localFile = path.join(gate.directory, sales)

    await page.getByLabel("С компьютера", { exact: true }).setInputFiles(localFile)
    await expect(page.getByLabel("На что обратить внимание").locator("option")).toHaveText([
      "Логика сценария и результаты",
      "Повторяющиеся преобразования",
      "Названия и организация",
    ])
    await page.getByLabel("На что обратить внимание").selectOption("repetition")
    await gateScreenshot(page, info, "check-parameters")
    await consent(page)
    await expect(page.getByText("Прочитает выбранный файл", { exact: false })).toBeVisible()
    await gateScreenshot(page, info, "check-access")
    await runCheck(page)
    await expect(page.getByRole("heading", { name: "Проверка завершена", exact: true })).toBeVisible({
      timeout: 35_000,
    })
    const report = page.getByRole("region", { name: "Результат", exact: true })
    await expect(report.getByRole("rowheader")).toHaveText([
      "Повторяющийся фильтр",
      "Неясное название",
      "Нет явной проверки пустых значений",
    ])
    await expect(report).toContainText("прочитано узлов: 5")
    await gateScreenshot(page, info, "check-report")
    const moved = localFile + ".aside"
    await rename(localFile, moved)

    try {
      await report
        .getByRole("row")
        .filter({ hasText: "Повторяющийся фильтр" })
        .getByRole("button", { name: "Показать на схеме" })
        .click()
      const diagram = page.getByRole("region", { name: "Схема пакета" })
      await expect(diagram.getByRole("button", { name: /Фильтр по дате/ })).toHaveCount(2)

      for (const filter of await diagram.getByRole("button", { name: /Фильтр по дате/ }).all())
        await expect(filter).toContainText("Замечание")
      await expect(page.getByText("2026-10-01", { exact: false }).first()).toBeVisible()
      await gateScreenshot(page, info, "check-finding")
    } finally {
      await rename(moved, localFile)
    }

    await page.getByRole("button", { name: "Вернуться к разговору" }).click()
    await expect(page.getByRole("heading", { name: "Проверка завершена", exact: true })).toBeVisible()
    const localStatus = await gate.status()
    await page.getByRole("button", { name: "Обсудить правки в чате" }).click()
    await expect(gate.editor).toContainText("Внести улучшения в сценарий «Продажи.lgp»")
    expect((await gate.status()).check?.modelRequests).toBe(localStatus.check?.modelRequests)

    await openCheck(page)
    await page.getByRole("button", { name: "Из Loginom", exact: true }).click()
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /Продажи\.lgp/ })
      .click()
    await consent(page, true)
    await expect(page.getByText("Прочитает сохранённый пакет", { exact: false })).toBeVisible()
    // A proxy can close a silent wait while the model continues in the same conversation.
    await page.route("**/api/experimental/session/*/wait", (route) => route.abort("connectionreset"), { times: 1 })
    await runCheck(page)
    await expect(report.getByRole("rowheader")).toHaveCount(3)
    await expect(report).toContainText("Из Loginom")

    await openCheck(page)
    await page.getByLabel("С компьютера", { exact: true }).setInputFiles(path.join(gate.directory, clean))
    await consent(page)
    await runCheck(page)
    await expect(page.getByRole("heading", { name: "Замечаний по прочитанным настройкам нет" })).toBeVisible({
      timeout: 35_000,
    })
    await expect(report.getByRole("button", { name: "Показать на схеме" })).toHaveCount(0)
    await gateScreenshot(page, info, "check-empty")

    const after = await gate.status()
    expect(after.calls).toEqual([])
    expect(after.saveBrowserCalls).toEqual([])
    expect(after.check).toEqual({
      ...before,
      storageCalls: ["packages.download"],
      modelRequests: 11,
      hostAcquisitions: before?.hostAcquisitions,
    })

    const evidence = info.outputPath(`check-reads-${page.viewportSize()?.width}.json`)
    await writeFile(evidence, JSON.stringify({ before, after: after.check }, null, 2) + "\n")
    await info.attach("package reads", { path: evidence, contentType: "application/json" })
  })
})

test("Check keeps its original wait open beyond one minute", async ({ page, baseURL }, info) => {
  test.skip(info.project.name !== "1280", "The request budget is independent of viewport size")
  test.setTimeout(120_000)

  if (!baseURL) throw Error("Missing Playwright app URL")

  await withLoginomGate({ page, baseURL, scenario: "check", info }, async (gate) => {
    const waiting = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const report = page.getByRole("region", { name: "Результат", exact: true })

    await page.route("**/api/experimental/session/*/wait", async (route) => {
      waiting.resolve()
      const response = await route.fetch()
      await release.promise
      await route.fulfill({ response }).catch(() => undefined)
    }, { times: 1 })

    try {
      await openCheck(page)
      await page.getByLabel("С компьютера", { exact: true }).setInputFiles(path.join(gate.directory, sales))
      await consent(page)
      await runCheck(page)
      await waiting.promise
      // Exercise the real renderer timer while the completed server response is held.
      await new Promise((resolve) => setTimeout(resolve, 65_000))
      await expect(page.getByRole("button", { name: "Остановить", exact: true })).toBeVisible()

      release.resolve()
      await expect(report.getByRole("rowheader")).toHaveCount(3)
    } finally {
      release.resolve()
    }
  })
})

test("Check opens its conversation after admission and sends one interrupt per stop", async ({ page, baseURL }, info) => {
  test.setTimeout(120_000)

  if (!baseURL) throw Error("Missing Playwright app URL")

  if (info.project.name !== "390") await page.setViewportSize({ width: 1440, height: 900 })

  await withLoginomGate({ page, baseURL, scenario: "check", info }, async (gate) => {
    const waiting = Promise.withResolvers<void>()
    const releaseWait = Promise.withResolvers<void>()
    const interrupt = Promise.withResolvers<void>()
    const releaseInterrupt = Promise.withResolvers<void>()
    let interrupts = 0

    await page.route("**/api/experimental/session/*/wait", async (route) => {
      waiting.resolve()
      await releaseWait.promise

      // The wizard may already have canceled the request when the delayed wait resolves.
      await route.fulfill({ status: 204 }).catch(() => undefined)
    }, { times: 1 })
    await page.route(/\/api\/session\/[^/]+\/interrupt(?:\?|$)/, async (route) => {
      interrupts += 1
      interrupt.resolve()
      await releaseInterrupt.promise
      await route.fulfill({ json: { interrupted: true } })
    })

    try {
      await openCheck(page)
      await page.getByLabel("С компьютера", { exact: true }).setInputFiles(path.join(gate.directory, sales))
      await consent(page)
      await runCheck(page)
      await waiting.promise
      await expect(page.getByRole("button", { name: "Открыть полный разговор" })).toBeVisible()
      await gateScreenshot(page, info, "check-running")

      const stop = page.getByRole("button", { name: "Остановить", exact: true })
      await stop.evaluate((button: HTMLButtonElement) => {
        button.click()
        button.click()
      })
      await interrupt.promise
      await expect(page.getByText("Останавливаем проверку…", { exact: true })).toBeVisible()
      await expect(stop).toHaveCount(0)
      await gateScreenshot(page, info, "check-stopping")

      releaseInterrupt.resolve()
      await expect(page.getByText("Проверка остановлена.", { exact: true })).toBeVisible()
      expect(interrupts).toBe(1)

      await page.getByRole("button", { name: "Назад", exact: true }).click()
      await consent(page)
      await runCheck(page)
      await expect(page.getByRole("heading", { name: "Проверка завершена", exact: true })).toBeVisible({
        timeout: 35_000,
      })
      expect(interrupts).toBe(1)
    } finally {
      releaseWait.resolve()
      releaseInterrupt.resolve()
    }
  })
})
