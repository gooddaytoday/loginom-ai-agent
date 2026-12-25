import { expect, test } from "@playwright/test"
import { openLoginomProjects } from "../utils/loginom-projects"
import { connectionsReply, loginomAddress, loginomSettingsFixture } from "../utils/loginom-settings"

test.use({ locale: "ru-RU" })

test("a lost connection to Loginom is not called working anywhere, and comes back by itself", async ({ page }) => {
  const fixture = loginomSettingsFixture()
  let service: "works" | "starts" | "gone" = "works"
  let retried = 0

  await openLoginomProjects(page, {
    onRpc: (request) => {
      if (request.rpcID === "loginom.network")
        return {
          output: {
            proxy: { source: "none", hosts: [] },
            network: { mode: "closed", saved: "closed", managed: false, allowed: ["https://loginom.example"] },
          },
        }

      if (request.rpcID === "loginom.network-connections")
        return connectionsReply({
          loginom: { address: "https://loginom.example/", stand: false, contour: "stays", administrator: false, signedIn: true },
          models: [],
        })

      if (request.rpcID !== "loginom.connection" || request.method !== "status" || service === "works")
        return fixture.onRpc?.(request)

      if (service === "starts") return { output: { ok: true, state: "starting" } }

      if (JSON.stringify(request.body).includes("retryProfile")) {
        retried++
        service = "works"

        return { output: { ok: true, state: "starting" } }
      }

      return { output: { ok: false, issue: "unavailable", reason: "LOGINOM_HOST_CLOSED" } }
    },
  })

  const composer = page.locator('[data-component="composer"]')
  const lost = composer.getByText("Loginom не подключён", { exact: true })
  await expect(composer).toBeVisible()
  await expect(lost).toHaveCount(0)

  service = "gone"
  await expect(lost).toBeVisible()
  service = "works"
  await expect(lost).toHaveCount(0)

  await page.keyboard.press("Control+,")
  const settings = page.getByTestId("settings-screen")
  await settings.getByRole("tab", { name: "Сеть", exact: true }).click()
  const row = settings.locator('[data-component="settings-row"]', { hasText: "https://loginom.example" })
  await expect(row).toContainText("Работает")
  service = "starts"
  await expect(row).not.toContainText("Работает")
  await expect(row).toContainText("Проверяем…")
  service = "works"
  await expect(row).toContainText("Работает")
  service = "gone"
  await expect(row).toContainText("Нет связи")

  await settings.getByRole("tab", { name: "Loginom", exact: true }).click()
  await settings.getByRole("button", { name: "Обновить подключение", exact: true }).click()
  await expect(settings.getByLabel("Адрес", { exact: true })).toHaveValue(loginomAddress)
  expect(retried).toBe(1)
})
