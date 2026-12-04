import assert from "node:assert/strict"
import { chromium, expect } from "../../../../packages/app/node_modules/@playwright/test"

const endpoint = process.env.GATE_C_TERRA_CDP
assert(endpoint, "Set GATE_C_TERRA_CDP to the local Desktop debugging origin")
const url = new URL(endpoint)
assert(url.protocol === "http:" && url.hostname === "127.0.0.1" && url.origin === endpoint)
const ready = { timeout: 30_000 }
let stage = "подключение к окну Desktop"

try {
  const browser = await chromium.connectOverCDP(endpoint, ready)
  const page = browser.contexts().flatMap((context) => context.pages()).find((target) => target.url().startsWith("oc://renderer/"))
  assert(page, "Окно установленного Desktop не найдено")
  const tabs = page.locator('[data-slot="mobile-tabs-trigger"]')
  if (await tabs.isVisible()) await tabs.click(ready)
  const settings = page.getByTestId("settings-screen")
  if (!(await settings.isVisible())) await page.getByRole("button", { name: /^(Настройки|Settings)$/ }).first().click(ready)

  stage = "открытие OpenAI в настройках провайдеров"
  const providerTab = settings.getByRole("tab", { name: /^(Провайдеры|Providers)$/ })
  const settingsMenu = settings.getByRole("button", { name: /^(Общие|General)$/ })
  await expect(providerTab.or(settingsMenu).first()).toBeVisible(ready)
  if (await providerTab.isVisible()) await providerTab.click(ready)
  else {
    await settingsMenu.click(ready)
    await page.getByRole("menuitemradio", { name: /^(Провайдеры|Providers)$/ }).click(ready)
  }
  await settings.getByRole("button", { name: /^(Показать больше провайдеров|Show more providers)$/ }).click(ready)
  await page.getByRole("dialog", { name: /^(Подключить провайдера|Connect provider)$/ })
    .locator('button[data-provider-id="openai"]').click(ready)

  stage = "получение кода устройства"
  const dialog = page.getByRole("dialog", { name: /^(Подключить|Connect) OpenAI$/ })
  await dialog.getByRole("button", { name: "Codex device code (legacy)", exact: true }).click(ready)
  await dialog.getByRole("textbox", { name: /^(Код подтверждения|Confirmation code)$/ }).waitFor(ready)
  console.log("Код показан в Desktop. Введите его на открывшейся странице ChatGPT. Desktop ждёт подтверждения.")

  stage = "ожидание подтверждения от владельца"
  await expect(page.getByText(/^(ChatGPT|OpenAI) (подключён|connected)$/, { exact: true }).first())
    .toBeVisible({ timeout: 10 * 60_000 })
  console.log("Desktop подтвердил вход OpenAI.")
  process.exit(0)
} catch {
  console.error("Вход остановился на этапе «" + stage + "». Подробности смотрите в окне Desktop.")
  process.exit(1)
}
