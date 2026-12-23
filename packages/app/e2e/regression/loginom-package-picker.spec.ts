import { expect, test, type Page } from "@playwright/test"
import { provider, sessionHref } from "../utils/app"
import { loginomProductPlugin } from "../utils/loginom-settings"
import { MockRpcError } from "../utils/mock-api"
import { mockWorkspace, type WorkspaceInput } from "../utils/workspace"

// The desktop product with the Loginom field and sidebar. Every package is made up.
const file = (folder: string, name: string, modifiedAt: string) => ({
  kind: "package" as const,
  name: `${name}.lgp`,
  path: `${folder}/${name}.lgp`,
  modifiedAt,
  sizeBytes: 64_000,
})

const directory = (folder: string, name: string) => ({ kind: "folder" as const, name, path: `${folder}/${name}` })

const stored = {
  "/user": [
    directory("/user", "Архив"),
    directory("/user", "Закрытая"),
    file("/user", "Выручка", "2026-02-03T12:00:00Z"),
    file("/user", "Маржа", "2026-01-15T12:00:00Z"),
  ],
  "/user/Архив": [file("/user/Архив", "Маржа прошлого года", "2025-03-01T12:00:00Z")],
  "/common": [file("/common", "Общая маржа", "2026-01-20T12:00:00Z")],
}

const plus = (page: Page) => page.locator('[data-action="composer-attach"]').filter({ visible: true })

async function openProduct(
  page: Page,
  list: (folder: string) => Promise<void> | void = () => {},
  configEntries: WorkspaceInput["configEntries"] = [],
) {
  const onRpc: WorkspaceInput["onRpc"] = async ({ rpcID, method, body }) => {
    if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

    if (rpcID === "loginom.connection")
      return { output: { ok: true, value: {
        revision: 1, generation: 1, url: "https://loginom.example/", username: "analyst", folder: "/user",
        hasPassword: false, failed: false, state: "ready",
      } } }

    if (rpcID !== "loginom.packages" || method !== "list") return
    const folder = String(Object(Object(body).input).folder)
    await list(folder)
    const entries = Object.entries(stored).find(([path]) => path === folder)?.[1]

    return entries
      ? { output: { folder, slow: false, entries } }
      : new MockRpcError({ type: "unavailable", message: "No access" })
  }

  const view = await mockWorkspace(page, {
    name: "Reports",
    sessions: [{ id: "ses_picker", title: "Отчёт" }],
    seed: { locale: "ru", storage: { "opencode.e2e.loginom-composer": "1", "opencode.e2e.loginom-navigation": "1" } },
    plugins: [loginomProductPlugin],
    provider: provider({ id: "sol", name: "Sol", variants: { high: {} } }),
    onFileWrite: () => {},
    configEntries,
    onRpc,
  })

  await page.goto(`/e2e/utils/windows-menu.html?${new URLSearchParams({
    server: view.server, os: "macos", path: sessionHref("ses_picker", "sidecar"),
  })}`)
  await expect(plus(page)).toBeEnabled()
}

async function openPicker(page: Page) {
  await plus(page).click()
  await page.getByRole("menuitem", { name: "Пакет из Loginom", exact: true }).click()

  return page.getByRole("dialog", { name: "Пакет из Loginom" })
}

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
  await openProduct(page, undefined, [
    { type: "document", info: { permissions: [{ action: "shell", resource: "*", effect: "ask" }] } },
  ])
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
  await openProduct(page, () => held)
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
