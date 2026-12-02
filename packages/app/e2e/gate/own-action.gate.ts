import { expect, test } from "@playwright/test"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { draftHref, seed } from "../utils/app"
import { gateScreenshot, withGate } from "../utils/gate"
import { gateLoginom, gateMessageContents, gateModelID, gatePassword, wizardDocumentation } from "../utils/gate-scenarios"

const legacyStorage = {
  "opencode.global.dat:plugin.loginom-gui.ownActions": {
    actions: [
      {
        id: "8a65ecff-d5c0-4cd7-8460-f8643533a321",
        name: "Действие из предыдущей сборки",
        summary: "Прежнее описание",
        formats: ["docx"],
        instructions: "Перечисли модули.",
      },
    ],
  },
}

test("Своё действие использует сохранённые параметры и оставляет пакет без изменений", async ({
  page,
  baseURL,
}, info) => {
  if (info.project.name === "desktop") await page.setViewportSize({ width: 1440, height: 900 })

  await withGate(page, baseURL, "documentation", async ({ url, directory, requests }) => {
    const name = "Описание для отдела качества"
    const editedName = "Описание по шаблону отдела"
    const initialSummary = "Обзор данных"
    const initialInstructions = "Опиши входные данные пакета."
    const summary = "Источники и владелец"
    const prompt = "Опиши источники данных и владельца пакета."
    const packageName = path.basename(gateLoginom.documentationPath)
    const original = await readFile(path.join(directory, packageName))
    const catalogURL = new URL("/page/loginom-gui/catalog?tab=mine", url).href
    const packagesURL = new URL("/page/loginom-gui/packages", url).href
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    const heading = (name: string) => page.getByRole("heading", { name, exact: true })
    const card = (name: string) => page.getByRole("article").filter({ has: heading(name) })
    const format = (name: string) => page.getByRole("checkbox", { name, exact: true })
    const instructions = page.getByRole("textbox", { name: "Какая документация нужна", exact: true })
    const summaryField = page.getByRole("textbox", { name: "Что делает", exact: true })

    const packageRow = page
      .getByRole("dialog", { name: "Из Loginom", exact: true })
      .getByRole("group", { name: "Содержимое папки", exact: true })
      .getByRole("button")
      .filter({ has: page.getByText(packageName, { exact: true }) })

    const more = page.getByRole("dialog", { name: "Что сделать с пакетом", exact: true })
    const ownAction = more.getByRole("button", { name: `${editedName} ${summary}`, exact: true })
    const selectedPackage = page.getByText(`«${packageName}» · Loginom · /user`, { exact: true })

    async function selectPackage() {
      await page.goto(packagesURL)
      await button("Из Loginom").click()
      await packageRow.click()
      await expect(heading(packageName)).toBeVisible()
    }

    await page.goto(catalogURL)
    await button("Создать своё").click()
    await page.getByRole("button", { name: /^Своё действие/ }).click()
    await expect(heading("Новое действие")).toBeVisible()
    await expect(format("PDF")).toBeChecked()
    await page.getByRole("textbox", { name: "Название", exact: true }).fill(name)
    await summaryField.fill(initialSummary)
    await format("Markdown").check()
    await instructions.fill(initialInstructions)
    await gateScreenshot(page, info, "own-action-editor")
    await button("Сохранить действие").click()
    await expect(card(name).getByText(initialSummary, { exact: true })).toBeVisible()

    await card(name).getByRole("button", { name: "Запустить", exact: true }).click()
    await expect(heading(name)).toBeVisible()
    await expect(page.getByLabel("Локальный пакет (.lgp)", { exact: true })).toBeEmpty()
    await expect(instructions).toHaveValue(initialInstructions)
    await format("Markdown").uncheck()
    await page.goBack()

    await card(name).getByRole("button", { name: "Изменить", exact: true }).click()
    await expect(format("Markdown")).toBeChecked()
    await expect(instructions).toHaveValue(initialInstructions)
    await page.getByRole("textbox", { name: "Название", exact: true }).fill(editedName)
    await summaryField.fill(summary)
    await format("Markdown").uncheck()
    await format("Word").check()
    await instructions.fill(prompt)
    await button("Сохранить").click()
    await expect(page).toHaveURL(catalogURL)
    await page.reload()
    await expect(card(name)).toHaveCount(0)
    await expect(card(editedName).getByText(summary, { exact: true })).toBeVisible()
    await gateScreenshot(page, info, "own-action-catalog")

    await page.goto(new URL(draftHref("gate"), url).href)
    await page.locator('[data-action="composer-attach"]').click()
    await page.getByRole("menuitem", { name: "Пакет из Loginom…", exact: true }).click()
    await packageRow.click()
    await page
      .getByRole("group", { name: "Что сделать с пакетом", exact: true })
      .getByRole("button", { name: "Ещё", exact: true })
      .click()
    await expect(ownAction).toBeVisible()
    await gateScreenshot(page, info, "own-action-package")
    await ownAction.click()
    await expect(selectedPackage).toBeVisible()
    await expect(instructions).toHaveValue(prompt)

    await selectPackage()
    await button("Ещё").click()
    await ownAction.click()
    await expect(heading(editedName)).toBeVisible()
    await expect(selectedPackage).toBeVisible()
    await expect(instructions).toHaveValue(prompt)
    await expect(format("Word")).toBeChecked()
    await expect(format("PDF")).toBeChecked()
    await expect(format("Markdown")).not.toBeChecked()
    await gateScreenshot(page, info, "own-action-wizard")

    await button("Далее").click()
    await page.getByRole("combobox", { name: "Модель", exact: true }).selectOption(gateModelID)

    const created = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/session" && response.request().method() === "POST" && response.ok(),
    )

    await button("Разрешить и запустить").click()
    const { data: session }: { data: { location: { directory: string } } } = await (await created).json()
    const result = page.getByRole("status").filter({ has: heading("Что проверило приложение") })
    await expect(result.getByRole("heading", { level: 2 })).toHaveText("Готово", { timeout: 90_000 })
    await expect(result.getByRole("listitem")).toHaveCount(2)
    const reports = session.location.directory

    const [pdf, word] = await Promise.all([
      readFile(path.join(reports, wizardDocumentation.pdf)),
      readFile(path.join(reports, wizardDocumentation.word)),
    ])

    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-")
    expect(word.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
    expect(await readFile(path.join(reports, packageName))).toEqual(original)
    expect(await readFile(path.join(directory, packageName))).toEqual(original)

    const modelPrompt = requests
      .flatMap((request) => gateMessageContents(request, "user"))
      .find((text) => text.includes(wizardDocumentation.prompt))

    expect(modelPrompt).toContain(prompt)
    expect(modelPrompt).toContain("operation=extract")
    expect(modelPrompt).toContain("форматов: pdf, docx")
    expect(modelPrompt).not.toContain(editedName)
    expect(modelPrompt).not.toContain(summary)
    expect(JSON.stringify(requests)).not.toContain("loginom_dock_save")

    await page.goBack()
    await page.getByRole("button", { name: /^Документировать/ }).click()
    await expect(heading("Документировать пакет")).toBeVisible()
    await expect(format("PDF")).toBeChecked()
    await expect(format("Word")).not.toBeChecked()
    await expect(page.getByRole("radio", { name: "Кратко", exact: true })).toBeChecked()

    await page.goto(catalogURL)
    const remove = card(editedName).getByRole("button", { name: "Удалить", exact: true })
    const confirmation = page.getByRole("dialog", { name: `Удалить «${editedName}»?`, exact: true })
    await remove.click()
    await confirmation.getByRole("button", { name: "Отмена", exact: true }).click()
    await expect(card(editedName)).toHaveCount(1)
    await remove.click()
    await confirmation.getByRole("button", { name: "Удалить", exact: true }).click()
    await expect(card(editedName)).toHaveCount(0)
    await page.reload()
    await expect(heading("Каталог")).toBeVisible()
    await expect(card(editedName)).toHaveCount(0)
    await selectPackage()
    await expect(page.getByRole("button", { name: /^Документировать/ })).toBeVisible()
    await expect(button("Ещё")).toHaveCount(0)
  })
})

test("отдельный Web-клиент запускает своё действие в профиле сервера", async ({ page, baseURL }, info) => {
  const web = await page.context().newPage()
  const catalog = "/page/loginom-gui/catalog?tab=mine"
  const name = "Описание для отдельного Web-клиента"

  if (info.project.name === "desktop") await web.setViewportSize({ width: 1440, height: 900 })

  const openAction = async (tab: typeof page, file: string) => {
    const card = tab.getByRole("article").filter({ has: tab.getByRole("heading", { name, exact: true }) })
    await card.getByRole("button", { name: "Запустить", exact: true }).click()
    await tab.getByLabel("Локальный пакет (.lgp)", { exact: true }).fill(file)
    await tab.getByRole("button", { name: "Далее", exact: true }).click()
    const model = tab.getByRole("combobox", { name: "Модель", exact: true })

    await expect(model.locator("option").filter({ hasText: "Тестовая модель" })).toHaveAttribute("value", gateModelID)
    await model.selectOption(gateModelID)
    const start = tab.getByRole("button", { name: "Разрешить и запустить", exact: true })
    await expect(start).toBeEnabled()

    return start
  }

  await withGate(page, baseURL, "documentation", async ({ url, directory }) => {
    const file = path.join(directory, path.basename(gateLoginom.documentationPath))
    const original = await readFile(file)

    await seed(web, {
      locale: "ru",
      storage: {
        "opencode.global.dat:server": { list: [{ type: "http", http: { url, password: gatePassword } }] },
      },
    })
    await web.goto(catalog)
    expect(new URL(web.url()).origin).not.toBe(url)
    await web.getByRole("button", { name: "Создать своё", exact: true }).click()
    await web.getByRole("button", { name: /^Своё действие/ }).click()
    await web.getByRole("textbox", { name: "Название", exact: true }).fill(name)
    await web.getByRole("checkbox", { name: "Word", exact: true }).check()
    await web.getByRole("textbox", { name: "Какая документация нужна", exact: true }).fill(wizardDocumentation.prompt)
    await web.getByRole("button", { name: "Сохранить действие", exact: true }).click()
    await expect(web.getByRole("heading", { name, exact: true })).toBeVisible()

    await page.goto(new URL(catalog, url).href)
    await openAction(page, file)
    const start = await openAction(web, file)
    await gateScreenshot(web, info, "own-action-standalone-access")

    const created = web.waitForResponse((response) => {
      const target = new URL(response.url())

      return (
        target.origin === url &&
        target.pathname === "/api/session" &&
        response.request().method() === "POST" &&
        response.ok()
      )
    })

    await start.click()
    await created
    const result = web.getByRole("status").filter({ has: web.getByRole("heading", { name: "Что проверило приложение" }) })
    await expect(result.getByRole("heading", { level: 2 })).toHaveText("Готово", { timeout: 90_000 })
    await expect(result.getByRole("listitem")).toHaveCount(2)
    expect(await readFile(file)).toEqual(original)
  })
})

test("две вкладки сохраняют изменения в общем каталоге", async ({ page, baseURL }, info) => {
  const second = await page.context().newPage()
  const viewport = info.project.name === "desktop" ? { width: 1440, height: 900 } : { width: 390, height: 844 }
  await Promise.all([page.setViewportSize(viewport), second.setViewportSize(viewport)])
  await seed(page, { storage: legacyStorage })

  await withGate(page, baseURL, "first", async ({ url }) => {
    const catalog = new URL("/page/loginom-gui/catalog?tab=mine", url).href
    const title = (tab: typeof page) => tab.getByRole("textbox", { name: "Название", exact: true })

    const card = (tab: typeof page, name: string) =>
      tab.getByRole("article").filter({ has: tab.getByRole("heading", { name, exact: true }) })

    const newAction = async (tab: typeof page, name: string) => {
      await tab.goto(catalog)
      await tab.getByRole("button", { name: "Создать своё", exact: true }).click()
      await tab.getByRole("button", { name: /^Своё действие/ }).click()
      await title(tab).fill(name)
    }

    await newAction(page, "Действие А")
    await page.getByRole("checkbox", { name: "PDF", exact: true }).uncheck()
    await newAction(second, "Действие Б")
    await page.getByRole("button", { name: "Сохранить действие", exact: true }).click()
    await expect(card(page, "Действие А")).toBeVisible()
    await second.getByRole("button", { name: "Сохранить действие", exact: true }).click()
    await expect(card(second, "Действие Б")).toBeVisible()
    await second.reload()
    await expect(card(second, "Действие А")).toBeVisible()
    await expect(card(second, "Действие Б")).toBeVisible()
    const migrated = card(second, "Действие из предыдущей сборки")
    await expect(migrated.getByText("Прежнее описание", { exact: true })).toBeVisible()
    await gateScreenshot(second, info, "own-actions-two-tabs")

    await card(second, "Действие А").getByRole("button", { name: "Запустить" }).click()
    await expect(second.getByRole("heading", { name: "Действие А", exact: true })).toBeVisible()
    await expect(second.getByRole("checkbox", { name: "PDF", exact: true })).toBeChecked()
    await expect(second.getByRole("checkbox", { name: "Word", exact: true })).not.toBeChecked()
    await second.goBack()

    const author = second.getByRole("group", { name: "Кто подготовил", exact: true })
    await expect(author.getByRole("button", { name: "Мои", exact: true })).toBeVisible()

    await page.reload()
    await card(page, "Действие А").getByRole("button", { name: "Изменить" }).click()
    await expect(page.getByRole("checkbox", { name: "PDF", exact: true })).not.toBeChecked()
    await title(page).fill("Действие А · новая версия")
    await card(second, "Действие Б").getByRole("button", { name: "Удалить" }).click()
    await second.getByRole("dialog", { name: "Удалить «Действие Б»?" }).getByRole("button", { name: "Удалить" }).click()
    await expect(card(second, "Действие Б")).toHaveCount(0)
    await page.getByRole("button", { name: "Сохранить", exact: true }).click()
    await expect(card(page, "Действие А · новая версия")).toBeVisible()
    await page.reload()
    await expect(card(page, "Действие А · новая версия")).toBeVisible()
    await expect(card(page, "Действие Б")).toHaveCount(0)

    await second.reload()
    await migrated.getByRole("button", { name: "Удалить" }).click()
    await second
      .getByRole("dialog", { name: "Удалить «Действие из предыдущей сборки»?" })
      .getByRole("button", { name: "Удалить" })
      .click()
    await expect(migrated).toHaveCount(0)
    await page.reload()
    await expect(card(page, "Действие А · новая версия")).toBeVisible()
    await expect(card(page, "Действие из предыдущей сборки")).toHaveCount(0)

    await second.reload()
    await card(page, "Действие А · новая версия").getByRole("button", { name: "Изменить" }).click()
    await card(second, "Действие А · новая версия").getByRole("button", { name: "Изменить" }).click()
    await title(second).fill("Последняя версия")
    await second.getByRole("button", { name: "Сохранить", exact: true }).click()
    await expect(card(second, "Последняя версия")).toBeVisible()

    await title(page).fill("Устаревшая версия")
    await page.getByRole("button", { name: "Сохранить", exact: true }).click()
    await expect(page.getByRole("alert")).toContainText("Не удалось сохранить действие")
    await page.goto(catalog)
    await expect(card(page, "Последняя версия")).toBeVisible()
    await expect(card(page, "Устаревшая версия")).toHaveCount(0)
  })
})

test("отдельный Web-клиент не передаёт старое действие двум подключённым серверам", async ({
  page,
  baseURL,
}, info) => {
  if (info.project.name === "desktop") await page.setViewportSize({ width: 1440, height: 900 })
  const first = await page.context().newPage()
  const second = await page.context().newPage()
  const catalog = "/page/loginom-gui/catalog?tab=mine"
  const listPath = "/api/rpc/loginom.own-actions/list"
  const writes: string[] = []

  await seed(page, { locale: "ru", storage: legacyStorage })
  page.on("request", (request) => {
    const url = new URL(request.url())

    if (url.pathname === "/api/rpc/loginom.own-actions/change" && request.method() === "POST") writes.push(url.origin)
  })

  await withGate(first, baseURL, "first", (a) =>
    withGate(second, baseURL, "first", async (b) => {
      for (const { url } of [a, b]) {
        await seed(page, {
          storage: {
            "opencode.global.dat:server": { list: [{ type: "http", http: { url, password: gatePassword } }] },
          },
        })

        const listed = page.waitForResponse((response) => {
          const target = new URL(response.url())

          return target.origin === url && target.pathname === listPath && response.ok()
        })

        await page.goto(catalog)
        expect(await (await listed).json()).toEqual({ output: { enabled: true, actions: [] } })
        await page.getByRole("button", { name: "Создать своё", exact: true }).click()
        await expect(page.getByRole("button", { name: /^Своё действие/ })).toBeVisible()
      }

      expect(writes).toEqual([])

      for (const { tab, url } of [{ tab: first, url: a.url }, { tab: second, url: b.url }]) {
        const listed = tab.waitForResponse((response) => new URL(response.url()).pathname === listPath && response.ok())
        await tab.goto(new URL(catalog, url).href)
        expect(await (await listed).json()).toEqual({ output: { enabled: true, actions: [] } })
      }
    }),
  )
})

test("выключенный флаг оставляет прежний вход в создание навыка", async ({ page, baseURL }, info) => {
  if (info.project.name === "desktop") await page.setViewportSize({ width: 1440, height: 900 })
  const previous = process.env.LOGINOM_AI_AGENT_FLAGS
  process.env.LOGINOM_AI_AGENT_FLAGS = "-loginom_own_actions"

  try {
    await withGate(page, baseURL, "first", async ({ url }) => {
      const inventory = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/rpc/loginom.own-actions/list" && response.ok(),
      )

      await page.goto(new URL("/page/loginom-gui/catalog", url).href)
      const listed = await inventory
      expect(await listed.json()).toEqual({ output: { enabled: false, actions: [] } })

      const endpoint = new URL(listed.url())
      endpoint.pathname = "/api/rpc/loginom.own-actions/change"
      const authorization = await listed.request().headerValue("authorization")

      const refused = await page.request.post(endpoint.href, {
        headers: authorization ? { authorization } : undefined,
        data: { input: { type: "delete", id: "8a65ecff-d5c0-4cd7-8460-f8643533a321" } },
      })

      expect(refused.ok()).toBe(false)
      expect(await refused.json()).toMatchObject({ type: "disabled" })
      await page.getByRole("button", { name: "Создать своё", exact: true }).click()
      await expect(page).toHaveURL(/\/page\/loginom-gui\/new-skill$/)
      await expect(page.getByRole("heading", { name: "New skill", exact: true })).toBeVisible()
      await gateScreenshot(page, info, "own-actions-flag-off")

      for (const route of ["create-own", "own-action"]) {
        await page.goto(new URL(`/page/loginom-gui/${route}`, url).href)
        await expect(page.getByRole("heading", { name: "Страница расширения недоступна", exact: true })).toBeVisible()
      }
    })
  } finally {
    if (previous === undefined) delete process.env.LOGINOM_AI_AGENT_FLAGS
    else process.env.LOGINOM_AI_AGENT_FLAGS = previous
  }
})
