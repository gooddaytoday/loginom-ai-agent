import { expect, test } from "@playwright/test"
import { loginomPackages, openPicker, openProduct, packageSkills, plus } from "../utils/loginom-packages"

test("the product's «+» menu says what each entry is for and shows the model", async ({ page }, testInfo) => {
  await openProduct(page)
  await plus(page).click()
  const menu = page.getByRole("menu")
  await expect(menu.getByRole("menuitem", { name: "Пакет из Loginom", exact: true })).toContainText("Проверить, исправить")
  await expect(menu.getByRole("menuitem", { name: "Файл с компьютера", exact: true })).toContainText("Excel, CSV")
  await expect(menu.getByRole("menuitem", { name: "Каталог", exact: true })).toContainText("Готовые задачи")
  await expect(menu.getByRole("menuitem", { name: "Быстрые команды", exact: true })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: "Упомянуть файл или разговор", exact: true })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: /^Модель/ })).toContainText("Sol")
  await page.screenshot({ path: testInfo.outputPath("menu.png"), animations: "disabled" })
  const effort = menu.getByRole("menuitem", { name: /^Усилие/ })
  await expect(effort).toContainText("По умолчанию")
  await effort.hover()
  await expect(page.getByRole("menuitemradio")).toHaveText(["По умолчанию", "high"])
  await page.getByRole("menuitemradio", { name: /high/i }).click()
  await plus(page).click()
  await expect(effort).toContainText(/high/i)
})

test("with the terminal on, the shell row lines up with the rows above it", async ({ page }) => {
  await openProduct(page, {
    configEntries: [{ type: "document", info: { permissions: [{ action: "shell", resource: "*", effect: "ask" }] } }],
  })
  await plus(page).click()
  const rows = page.getByRole("menu").getByRole("menuitem")
  const left = async (name: string) => (await rows.getByText(name, { exact: true }).boundingBox())?.x
  await expect(rows.filter({ hasText: "Команда оболочки" })).toContainText("!")
  expect(await left("Команда оболочки")).toBe(await left("Быстрые команды"))
  await rows.getByText("Команда оболочки", { exact: true }).click()
  await expect(page.locator('[data-action="composer-exit-shell"]')).toBeVisible()
})

test("one search finds packages in every folder and the keyboard picks one", async ({ page }) => {
  await openProduct(page)
  const picker = await openPicker(page)
  const search = picker.getByRole("combobox", { name: "Найти пакет во всех папках" })
  const rows = picker.getByRole("option")
  await expect(rows).toHaveText([/^Выручка/, /^Маржа/])
  await expect(search).toBeFocused()
  await page.keyboard.type("маржа")
  await expect(rows).toHaveText([/^Общая маржаОбщие папки/, /^МаржаМоя папка/, /^Маржа прошлого годаМоя папка \/ Архив/])
  // A folder without access does not hide what the others gave, and the search says it is not complete.
  await expect(picker.getByRole("alert")).toHaveCount(0)
  await expect(picker.getByRole("status")).toHaveText("Найдено: 3 · не прочитано папок: 1")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await expect(picker).toHaveCount(0)
  await expect(page.getByText("Маржа прошлого года.lgp", { exact: true })).toBeVisible()
})

test("a folder without access says so and leaves the rest of the picker working", async ({ page }) => {
  await openProduct(page)
  const picker = await openPicker(page)
  const folders = picker.getByRole("navigation", { name: "Папки Loginom" })
  await folders.getByRole("button", { name: "Закрытая" }).click()
  await expect(picker.getByRole("alert")).toHaveText("Не удалось прочитать папку Loginom. Проверьте подключение и права доступа.")
  await folders.getByRole("button", { name: "Архив" }).click()
  await expect(picker.getByRole("option")).toHaveText([/^Маржа прошлого года/])
  await expect(picker.getByRole("alert")).toHaveCount(0)
})

test("the picker opens with the folders it saw last while Loginom signs in again", async ({ page }) => {
  let held: Promise<void> | undefined
  await openProduct(page, { onRpc: loginomPackages(() => held).onRpc })
  const picker = await openPicker(page)
  await expect(picker.getByRole("option")).toHaveCount(2)
  await expect(picker.getByRole("button", { name: "Архив" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(picker).toHaveCount(0)

  const signIn = Promise.withResolvers<void>()
  held = signIn.promise
  await openPicker(page)
  await expect(picker.getByRole("option")).toHaveText([/^Выручка/, /^Маржа/])
  await expect(picker.getByRole("status")).toContainText("обновляем…")
  signIn.resolve()
  await expect(picker.getByRole("status")).not.toContainText("обновляем…")
})

test("the product's «/» list names what each command does, and an empty «@» says what to type", async ({ page }) => {
  await openProduct(page)
  await plus(page).click()
  await page.getByRole("menuitem", { name: "Быстрые команды", exact: true }).click()
  const suggestions = page.locator('[data-component="composer-suggestions"]')
  await expect(suggestions.getByRole("button", { name: "Новый разговор /new" })).toBeVisible()
  await page.keyboard.press("Escape")
  await plus(page).click()
  await page.getByRole("menuitem", { name: "Упомянуть файл или разговор", exact: true }).click()
  await expect(suggestions).toHaveText("Начните вводить имя файла или разговора")
})

for (const from of ["the field", "the packages page"])
  test(`«Проверить пакет» on ${from} sends the request at once`, async ({ page }) => {
    const prompts: unknown[] = []
    await openProduct(page, { skills: packageSkills, onPrompt: ({ body }) => void prompts.push(body) })
    const picker = await openPicker(page)
    await picker.getByRole("option", { name: /^Маржа/ }).click()
    const actions = page.getByRole("group", { name: "Что сделать с пакетом" })
    await expect(actions).toBeVisible()

    if (from === "the packages page") {
      await actions.getByRole("button", { name: "Ещё" }).click()
      await expect(page.getByRole("heading", { name: "Маржа.lgp" })).toBeVisible()
    }

    await page.getByRole("button", { name: /^Проверить пакет/ }).click()
    await expect.poll(() => prompts).toMatchObject([
      {
        text: '@package-review Проверь пакет по пути "/user/Маржа.lgp". В пакете ничего не меняй.',
        skills: [{ id: "package-review" }],
        metadata: { shownText: "Проверить пакет «Маржа.lgp»", comments: [] },
      },
    ])
    await expect(page.getByText("Проверить пакет «Маржа.lgp»", { exact: true })).toBeVisible()
    await expect(actions).toHaveCount(0)
    await expect(page.locator('[data-component="composer-editor"]')).toHaveText("")
  })
