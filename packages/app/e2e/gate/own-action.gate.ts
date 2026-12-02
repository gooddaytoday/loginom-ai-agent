import { expect, test } from "@playwright/test"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { draftHref } from "../utils/app"
import { gateScreenshot, withGate } from "../utils/gate"
import { gateLoginom, gateMessageContents, gateModelID, wizardDocumentation } from "../utils/gate-scenarios"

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
