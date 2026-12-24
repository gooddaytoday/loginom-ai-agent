import { expect, test, type Locator, type Page } from "@playwright/test"
import type { NetworkConnections } from "../../../loginom-host/src/network-connections-rpc"
import { openNetworkSettings } from "../utils/loginom-settings"

const closed = {
  mode: "closed",
  saved: "closed",
  allowed: ["https://loginom.example"],
  managed: false,
  policyFile: "/etc/loginom-ai-agent/policy.json",
} as const

const cloud: NetworkConnections = {
  loginom: { address: "https://app.loginom.ai/app/", stand: true, contour: "leaves", administrator: false, signedIn: true },
  models: [{ providerID: "openai", name: "OpenAI", local: false, contour: "leaves", administrator: false }],
}

const company: NetworkConnections = {
  loginom: { address: "https://loginom.example/app/", stand: false, contour: "stays", administrator: true, signedIn: true },
  models: [
    { providerID: "own", name: "qwen3-32b", address: "http://model.example:8000/v1", local: false, contour: "stays", administrator: true },
  ],
  administrator: {
    loginom: "https://loginom.example/app/",
    models: [{ address: "http://model.example:8000/v1", ids: ["qwen3-32b"] }],
    allowed: [],
  },
}

const openai = ["https://api.openai.com", "https://chatgpt.com", "https://auth.openai.com"]

type Options = Partial<Parameters<typeof openNetworkSettings>[1]>

async function openWindow(page: Page, options: Options = {}) {
  const screen = await openNetworkSettings(page, { proxy: "direct", network: closed, lock: "done", connections: { models: [] }, ...options })
  await openNetwork(screen)
  await screen.getByRole("button", { name: /^(Настроить|Изменить)…$/ }).click()
  const window = page.getByRole("dialog", { name: "Настройка для всех на этом компьютере" })
  await expect(window).toBeVisible()

  return window
}

async function openNetwork(screen: Locator) {
  const tab = screen.getByRole("tab", { name: "Сеть", exact: true })
  const menu = screen.locator(".settings-mobile-menu-trigger")
  await expect(tab.or(menu.filter({ visible: true }))).toBeVisible({ timeout: 30_000 })

  if (!(await menu.isVisible())) return tab.press("Enter")
  await menu.press("Enter")
  await screen.page().getByRole("menuitemradio", { name: "Сеть", exact: true }).press("Enter")
}

const written = (page: Page) =>
  page.evaluate(() => (document.documentElement.dataset.lockCalls ?? "").split("\n").filter(Boolean).map((call) => JSON.parse(call)))

test("the administrator names Loginom and a model once and one password locks them for everybody", async ({ page }) => {
  const discovered: string[] = []
  const window = await openWindow(page, { discover: () => ["qwen3-32b", "llama"], discovered })
  await expect(window.getByRole("textbox", { name: "Адрес Loginom" })).toBeFocused()
  await page.keyboard.type("https://loginom.example/app/")
  await window.getByRole("textbox", { name: "Адрес модели" }).fill("http://model.example:8000/v1")
  await window.getByRole("button", { name: "Найти модели" }).click()
  await expect(window.getByRole("textbox", { name: "Название модели" })).toHaveValue("qwen3-32b, llama")
  await window.getByRole("textbox", { name: "Название модели" }).fill("qwen3-32b")
  await expect(window.getByRole("listitem")).toHaveText([
    "https://loginom.example",
    "http://model.example:8000",
    "программы на этом компьютере",
  ])
  await window.getByRole("textbox", { name: "Адрес модели" }).press("Enter")
  await expect(window).toHaveCount(0)
  await expect(page.getByText("Настройка действует для всех на этом компьютере", { exact: true })).toBeVisible()
  expect(await written(page)).toEqual([
    {
      mode: "closed",
      loginom: "https://loginom.example/app/",
      models: [{ address: "http://model.example:8000/v1", ids: ["qwen3-32b"] }],
      allowed: [],
    },
  ])
  expect(discovered).toEqual(["http://model.example:8000/v1"])
})

test("the public Loginom and a cloud model stay allowed by their names", async ({ page }) => {
  const window = await openWindow(page, { connections: cloud })
  await expect(window.getByRole("textbox", { name: "Адрес Loginom" })).toHaveValue("https://app.loginom.ai/app/")
  await expect(window.getByRole("textbox", { name: "Адрес модели" })).toHaveCount(0)
  await expect(window.getByText("адреса OpenAI: вход и модель", { exact: true })).toBeVisible()
  await window.getByRole("button", { name: "Разрешить ещё адрес или облачную модель" }).press("Enter")
  await expect(page.getByRole("menuitem", { name: "OpenAI", exact: true })).toHaveCount(0)
  await page.getByRole("menuitem", { name: "Другой адрес", exact: true }).press("Enter")
  await expect(window.getByRole("textbox", { name: "Ещё один адрес" })).toBeFocused()
  await page.keyboard.type("https://docs.example/start")
  await window.getByRole("button", { name: "Применить", exact: true }).click()
  await expect(window).toHaveCount(0)
  expect(await written(page)).toEqual([
    { mode: "closed", loginom: "https://app.loginom.ai/app/", models: [], allowed: ["https://docs.example", ...openai] },
  ])
})

test("a locked computer asks no new address before the password", async ({ page }) => {
  const discovered: string[] = []
  const window = await openWindow(page, { connections: company, network: { ...closed, managed: true }, discovered })
  await expect(window.getByRole("button", { name: "Найти модели" })).toHaveCount(0)
  await expect(window.getByText("Проверится после пароля.", { exact: true })).toHaveCount(0)
  await window.getByRole("textbox", { name: "Адрес модели" }).fill("http://moved.example:9000/v1")
  await expect(window.getByText("Проверится после пароля.", { exact: true })).toBeVisible()
  await window.getByRole("button", { name: "Применить", exact: true }).click()
  await expect(window).toHaveCount(0)
  expect(await written(page)).toEqual([
    {
      mode: "closed",
      loginom: "https://loginom.example/app/",
      models: [{ address: "http://moved.example:9000/v1", ids: ["qwen3-32b"] }],
      allowed: [],
    },
  ])
  expect(discovered).toEqual([])
})

test("employees get their choice back with one password", async ({ page }) => {
  const window = await openWindow(page, { connections: company, network: { ...closed, managed: true } })
  await window.getByRole("button", { name: "Вернуть выбор сотрудникам", exact: true }).click()
  await expect(window).toHaveCount(0)
  expect(await written(page)).toEqual([{ unlock: true }])
})

test("a setting the agent cannot work with asks first; wrong fields are named", async ({ page }) => {
  const window = await openWindow(page)
  await window.getByRole("textbox", { name: "Адрес Loginom" }).fill("loginom.example")
  await window.getByRole("button", { name: "Применить", exact: true }).click()
  await expect(window.getByRole("textbox", { name: "Адрес Loginom" })).toBeFocused()
  await expect(window.getByText("Укажите полный адрес, например https://server.example:8000.")).toBeVisible()
  await window.getByRole("textbox", { name: "Адрес Loginom" }).fill("")
  await window.getByRole("button", { name: "Применить", exact: true }).click()
  await expect(window.getByRole("alert")).toContainText("Агент не сможет работать: не указаны Loginom и модель.")
  await window.getByRole("button", { name: "Указать", exact: true }).click()
  await expect(window.getByRole("alert")).toHaveCount(0)
  expect(await written(page)).toEqual([])
  await window.getByRole("button", { name: "Применить", exact: true }).click()
  await window.getByRole("button", { name: "Всё равно применить", exact: true }).click()
  await expect(window).toHaveCount(0)
  expect(await written(page)).toEqual([{ mode: "closed", models: [], allowed: [] }])
})

for (const lock of ["cancelled", "failed", "manual"] as const) {
  test(`the fields survive a password window that ends with ${lock}`, async ({ page }) => {
    const window = await openWindow(page, { connections: company, lock })
    await window.getByRole("textbox", { name: "Адрес Loginom" }).fill("https://moved.example/app/")
    await window.getByRole("button", { name: "Применить", exact: true }).click()

    if (lock === "manual") {
      const manual = page.getByRole("dialog", { name: "Сохраните файл вручную" })
      await expect(manual.getByText("/etc/loginom-ai-agent/policy.json", { exact: true })).toBeVisible()
      await manual.getByRole("button", { name: "Закрыть", exact: true }).last().click()
    }

    await expect(window.getByRole("textbox", { name: "Адрес Loginom" })).toHaveValue("https://moved.example/app/")
    await expect(window.getByText("Не удалось применить настройку. Повторите попытку.")).toHaveCount(lock === "failed" ? 1 : 0)
    await expect(window.getByRole("button", { name: "Применить", exact: true })).toBeEnabled()
  })
}

test("nothing changes under an open password window, and Escape does not lose it", async ({ page }) => {
  const window = await openWindow(page, { connections: company, lock: "waiting" })
  await window.getByRole("button", { name: "Применить", exact: true }).click()
  await expect(window.getByText("Подтвердите действие в системном окне.", { exact: true })).toBeVisible()
  await expect(window.getByRole("textbox", { name: "Адрес Loginom" })).toBeDisabled()
  await expect(window.getByRole("button", { name: "Применить", exact: true })).toBeDisabled()
  await page.keyboard.press("Escape")
  await expect(window).toBeVisible()
  expect(await written(page)).toHaveLength(1)
})

test("a copy for other computers changes nothing here and says where it goes", async ({ page }) => {
  const window = await openWindow(page, { connections: company })
  await window.getByRole("button", { name: "Сохранить файл для других компьютеров…", exact: true }).click()
  await expect(window.getByText("C:\\ProgramData\\Loginom AI Agent\\policy.json", { exact: true })).toBeVisible()
  expect(await written(page)).toMatchObject([{ mode: "closed", export: true }])
})

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 390]) {
    test(`the administrator's window fits ${width} px in the ${theme} theme`, async ({ page }, info) => {
      await page.emulateMedia({ colorScheme: theme })
      await page.setViewportSize({ width, height: 900 })
      for (const [name, connections] of [["company", company], ["cloud", cloud]] as const) {
        const window = await openWindow(page, { connections, network: { ...closed, managed: name === "company" } })
        expect(await window.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0)
        await expect(window.getByRole("button", { name: "Применить", exact: true })).toBeInViewport()
        await page.screenshot({ path: info.outputPath(`administrator-${name}-${width}-${theme}.png`), animations: "disabled" })
      }
    })
  }
