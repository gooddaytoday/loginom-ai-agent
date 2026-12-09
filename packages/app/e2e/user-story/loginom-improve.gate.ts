import { expect, test, type Page, type TestInfo } from "@playwright/test"
import { Schema } from "effect"
import { gateScreenshot, withLoginomGate } from "../utils/loginom-gate"

test.beforeEach(async ({ page }, info) => {
  if (info.project.name !== "390") await page.setViewportSize({ width: 1440, height: 900 })
})

const source = "/user/Продажи.lgp"

const copyQuestion = "Сделать копию «Продажи.lgp» в «Копии агента»?"

const copyFolder = "/user/Копии агента"

const copyName = "Продажи — правка агента.lgp"

const success = "Внёс правки в рабочую копию."

const exactPath = JSON.stringify(source)

const once = "Разрешить один раз"

const readAdmitted = Schema.decodeUnknownSync(Schema.Struct({
  data: Schema.Struct({ id: Schema.String, delivery: Schema.String }),
}))

const composer = (page: Page) => page.locator('[data-component="composer"]')

const editor = (page: Page) => composer(page).locator('[data-component="composer-editor"]')

const permission = (page: Page) => page.locator('[data-component="dock-prompt"][data-kind="permission"]')

const copyDock = (page: Page) => permission(page).filter({ hasText: copyQuestion })

const sales = (page: Page) => page.getByRole("dialog")
  .getByRole("group", { name: "Содержимое папки", exact: true })
  .getByRole("button", { name: /Продажи\.lgp/ })

async function openPage(page: Page, id: "packages" | "catalog") {
  await page.goto(new URL("/page/loginom-gui/" + id, page.url()).href)
}

async function fromPackage(page: Page, info?: TestInfo) {
  await openPage(page, "packages")
  await page.getByRole("button", { name: "Из Loginom", exact: true }).click()
  await sales(page).click()
  await expect(page.getByRole("heading", { name: "Продажи.lgp", exact: true })).toBeVisible()
  const improve = page.getByRole("button", { name: /^Улучшить/ })
  await expect(improve).toBeEnabled()
  await expect(page.getByRole("region", { name: "Схема пакета" }).getByRole("button", { name: /Строки продаж/ })).toBeVisible()

  if (info) {
    await improve.scrollIntoViewIfNeeded()
    await screenshot(page, info, "02-package")
  }

  await improve.click()
  await expect(editor(page)).toContainText(exactPath)
  await expect(page.getByRole("button", { name: "Убрать пакет Продажи.lgp", exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/session\//)
}

async function screenshot(page: Page, info: TestInfo, name: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width)
  await gateScreenshot(page, info, name)
}

async function turnWithReply(page: Page, promptID: string, text: string) {
  const turn = page.locator(`[data-message-id=${JSON.stringify(promptID)}]`)
  const answer = turn.getByText(text, { exact: true })
  const latest = page.getByRole("button", { name: "Перейти к последнему", exact: true })

  await expect(answer.or(latest).first()).toBeVisible()

  if (!(await answer.isVisible())) await latest.press("Enter")
  await expect(answer).toBeVisible()

  return turn
}

async function finishTurn(page: Page, promptID: string, allowSave: boolean) {
  if (allowSave) {
    await permission(page).filter({ hasNotText: copyQuestion }).getByRole("button", { name: once, exact: true }).click()
  }

  const turn = await turnWithReply(page, promptID, success)
  const card = turn.getByRole("region", { name: "Изменения пакета" })
  await expect(card).toContainText(`${copyFolder}/${copyName}`)
  await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
  await expect(card).toContainText("Выручка по городам")
  await expect(copyDock(page)).toHaveCount(0)
}

async function startTurn(page: Page) {
  const submitted = page.waitForResponse(
    (response) => response.request().method() === "POST" && /^\/api\/session\/[^/]+\/prompt$/.test(new URL(response.url()).pathname),
  )

  await page.locator('[data-action="composer-submit"]:visible').click()

  const response = await submitted

  expect(response.status()).toBe(200)

  return readAdmitted(await response.json()).data.id
}

test("Improve drafts from catalog, a package and its composer", async ({ page, baseURL }, info) => {
  if (!baseURL) throw Error("Missing Playwright app URL")
  test.setTimeout(120_000)

  await withLoginomGate({ page, baseURL, scenario: "improve", info }, async (gate) => {
    await fromPackage(page, info)
    const previous = page.url()
    const improve = page.getByRole("group", { name: "Что сделать с пакетом" }).getByRole("button", { name: "Улучшить", exact: true })
    await expect(improve).toBeVisible()
    await editor(page).fill("")
    await screenshot(page, info, "03-composer")
    await improve.click()
    await expect(editor(page)).toContainText(exactPath)
    await expect(page).toHaveURL(previous)

    await openPage(page, "catalog")
    const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Улучшить", exact: true }) })
    await card.scrollIntoViewIfNeeded()
    const run = card.getByRole("button", { name: "Запустить", exact: true })
    await expect(run).toBeEnabled()
    await screenshot(page, info, "01-catalog")
    await run.click()
    await page.getByRole("dialog", { name: "Улучшить" }).getByRole("button", { name: "Запустить", exact: true }).click()
    const folder = page.getByRole("dialog", { name: "Открыть проект", exact: true })
    await expect(editor(page).or(folder).first()).toBeVisible()

    if (await folder.isVisible()) await folder.getByRole("button", { name: "Выбрать папку", exact: true }).click()
    await expect(editor(page)).toContainText("Внеси улучшения в пакет Loginom")
    await expect(page).toHaveURL(/\/new-session\?/)
    const draft = page.url()
    await page.getByRole("button", { name: "Добавить изображения и файлы", exact: true }).click()
    await page.getByRole("menuitem", { name: "Выбрать пакет из Loginom…", exact: true }).click()
    await sales(page).click()
    await editor(page).fill("")
    await improve.click()
    await expect(editor(page)).toContainText(exactPath)
    await expect(page).toHaveURL(draft)
    expect((await gate.status()).improve).toBeUndefined()
  })
})

const refusedCopy = {
  declined: "Вы отклонили создание копии.",
  settings: "Запрещено в «Разрешениях». Чтобы изменить настройку, откройте «Разрешения».",
  policy: "Политика администратора запрещает создание копии.",
}

function conversationID(page: Page) {
  const session = new URL(page.url()).pathname.split("/").at(-1)

  if (!session) throw Error("Missing conversation ID")

  return session
}

for (const mode of ["declined", "settings", "policy"] as const) {
  test(`Improve leaves the source unchanged after the ${mode} copy refusal`, async ({ page, baseURL }, info) => {
    if (!baseURL) throw Error("Missing Playwright app URL")
    test.setTimeout(120_000)

    await withLoginomGate({ page, baseURL, scenario: "improve", info, denyCopy: mode === "policy" }, async (gate) => {
      if (mode === "settings") {
        await page.goto(new URL("/settings?tab=permissions", page.url()).href)
        const setting = page.getByRole("combobox", { name: "Сохранять пакеты в Loginom", exact: true })
        await expect(setting).toHaveValue("ask")
        await setting.selectOption({ label: "Запрещено" })
        await expect(setting).toBeEnabled()
        await expect(setting).toHaveValue("deny")
      }

      await fromPackage(page)
      const before = (await gate.status()).package
      expect(before).toMatchObject({ copyExists: false })
      const prompt = await startTurn(page)

      if (mode === "declined") {
        const decline = copyDock(page).getByRole("button", { name: "Отклонить", exact: true })
        await decline.click({ trial: true })
        await screenshot(page, info, "copy-question")
        await decline.click()
      }

      const session = conversationID(page)
      await gate.waitForConversation(session)

      const turn = await turnWithReply(page, prompt, refusedCopy[mode] + " Могу проверить исходный пакет без правок.")
      await expect(turn.getByRole("region", { name: "Изменения пакета" })).toHaveCount(0)
      await expect(copyDock(page)).toHaveCount(0)
      const openPermissions = turn.getByRole("button", { name: "Открыть «Разрешения»", exact: true })
      await expect(openPermissions).toHaveCount(mode === "settings" ? 1 : 0)
      await screenshot(page, info, "copy-" + mode)

      if (mode === "settings") {
        const conversation = page.url()
        await openPermissions.click()
        await expect(page).toHaveURL(/\/settings\?tab=permissions$/)
        await expect(page.getByRole("combobox", { name: "Сохранять пакеты в Loginom", exact: true })).toHaveValue("deny")
        await page.goBack()
        await expect(page).toHaveURL(conversation)
      }

      const after = await gate.status()
      expect(after.calls).toEqual([])
      expect(after.package).toMatchObject({
        remote: before?.remote,
        copyExists: false,
        storageCalls: before?.storageCalls,
      })
      await info.attach("copy-refusal.json", {
        body: JSON.stringify({
          session,
          prompt,
          originalBefore: before?.remote,
          originalAfter: after.package?.remote,
          copyExists: after.package?.copyExists,
        }),
        contentType: "application/json",
      })
    })
  })
}

for (const mode of ["declined", "approved", "settings", "policy"] as const) {
  test(`Comparison handles the ${mode} export decision`, async ({ page, baseURL }, info) => {
    if (!baseURL) throw Error("Missing Playwright app URL")
    test.setTimeout(120_000)

    await withLoginomGate({ page, baseURL, scenario: "improve", info, denyExports: mode === "policy" }, async (gate) => {
      if (mode !== "policy") {
        await page.goto(new URL("/settings?tab=permissions", page.url()).href)
        const setting = page.getByRole("combobox", { name: "Запускать сценарии с выгрузками", exact: true })
        const value = mode === "settings" ? "deny" : "allow"
        await setting.selectOption(value)
        await expect(setting).toBeEnabled()
        await expect(setting).toHaveValue(value)
      }

      await gate.controlImprove("compare-exports")
      await fromPackage(page)
      const prompt = await startTurn(page)
      await copyDock(page).getByRole("button", { name: once, exact: true }).click()

      await expect(copyDock(page)).toHaveCount(0)

      const questionText = "Запускать сценарии с выгрузками?"
      const question = permission(page).filter({ hasText: questionText })
      const checkpoint = permission(page).filter({ hasNotText: questionText })
      const allow = mode === "approved"

      if (mode === "approved" || mode === "declined") {
        await expect(question.or(checkpoint)).toBeVisible()
        const before = await gate.status()
        expect(before.package?.comparisonExport).toBe(false)
        expect(before.calls).toEqual(["dock_prepare"])
        await expect(question.getByRole("listitem")).toHaveText(["Выгрузка городов", "Выгрузка регионов"])
        await expect(question.getByRole("button", { name: "Разрешать в этом разговоре" })).toHaveCount(0)
        const decision = question.getByRole("button", { name: allow ? once : "Отклонить", exact: true })
        await decision.click({ trial: true })
        await screenshot(page, info, "export-question-" + mode)
        await decision.click()
      }

      await checkpoint.getByRole("button", { name: once, exact: true }).click()
      await expect(question).toHaveCount(0)
      await gate.waitForConversation(conversationID(page))
      const after = await gate.status()
      expect(after.package?.comparisonExport).toBe(allow)
      expect(after.calls).toEqual(allow
        ? ["dock_prepare", "dock_node_read", "dock_action_run"]
        : ["dock_prepare", "dock_action_run"])
      const turn = await turnWithReply(page, prompt, allow ? success : "Сверка запуском не выполнена.")
      const card = turn.getByRole("region", { name: "Изменения пакета" })
      await expect(card).toBeVisible()

      if (!allow) await expect(card.getByText("Проверено приложением", { exact: true })).toHaveCount(0)
    })
  })
}

for (const mode of ["conversation", "allowed"] as const) {
  test(`Improve honors the ${mode} copy permission`, async ({ page, baseURL }, info) => {
    if (!baseURL) throw Error("Missing Playwright app URL")
    test.setTimeout(120_000)

    await withLoginomGate({ page, baseURL, scenario: "improve", info }, async (gate) => {
      if (mode === "allowed") {
        await page.goto(new URL("/settings?tab=permissions", page.url()).href)
        const setting = page.getByRole("combobox", { name: "Сохранять пакеты в Loginom", exact: true })
        await expect(setting).toHaveValue("ask")
        await setting.selectOption({ label: "Разрешено" })
        await expect(setting).toBeEnabled()
        await expect(setting).toHaveValue("allow")
      }

      await fromPackage(page)
      const first = await startTurn(page)

      if (mode === "conversation") {
        await copyDock(page).getByRole("button", { name: "Разрешать в этом разговоре", exact: true }).click()
      }

      await finishTurn(page, first, mode === "conversation")

      await editor(page).fill("Улучши ещё раз пакет Loginom по исходному пути " + exactPath)
      const repeated = await startTurn(page)
      await finishTurn(page, repeated, mode === "conversation")
      expect((await gate.status()).improve?.calls).toEqual(["begin", "checkpoint", "begin", "checkpoint"])
    })
  })
}
