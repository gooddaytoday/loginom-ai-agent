import { expectTargetSize, narrowViewports } from "../utils/narrow-layout"
import { mockWorkspace } from "../utils/workspace"
import { expect, test } from "@playwright/test"
import { NO_PROVIDER, REMOTE_SERVER, SERVER, project } from "../utils/app"
import { mockOpenCodeServer } from "../utils/mock-server"

// Use the fixture's Russian locale without the English preference seeded by the shared E2E config.
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1280, height: 900 } })

test("desktop settings offer WSL while SSH and pairing stay hidden", async ({ page }) => {
  await mockOpenCodeServer(page, {
    directory: "/repo",
    project: project({ id: "proj_no_remote", directory: "/repo", name: "Local project" }),
    provider: NO_PROVIDER,
    sessions: [],
    pageMessages: () => ({ items: [] }),
  })
  await page.goto(
    `/e2e/utils/settings-wsl.html?${new URLSearchParams({
      server: SERVER,
      mode: "stopped",
      locale: "ru",
      cli: "current",
      distros: "Ubuntu-24.04",
      ssh: REMOTE_SERVER,
    })}`,
  )
  const settings = page.getByTestId("settings-screen")
  const server = settings.getByRole("tab", { name: /^Серверы?$/ })

  await expect(settings).toBeVisible({ timeout: 30_000 })
  await expect(server).toBeVisible()
  await expect(settings.getByRole("tab", { name: "Общие", exact: true })).toBeVisible()
  await expect(settings.getByRole("tab", { name: "Сопряжение", exact: true })).toHaveCount(0)

  await server.click()
  await expect(settings.getByRole("region", { name: "Ubuntu", exact: true })).toBeVisible()
  await expect(settings.getByRole("region", { name: "box", exact: true })).toHaveCount(0)
  await expect(page.getByLabel("WSL actions")).toHaveText("")

  await settings.getByRole("button", { name: "Добавить сервер", exact: true }).click()
  await expect(page.getByRole("menuitem", { name: "Добавить сервер WSL" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /SSH/ })).toHaveCount(0)

  await settings.getByRole("button", { name: "Добавить сервер", exact: true }).click()
  const ubuntu = settings.getByRole("region", { name: "Ubuntu", exact: true })
  const rowMenu = ubuntu.getByRole("button", { name: "Дополнительные опции" })
  await rowMenu.click()
  await page.getByRole("menuitem", { name: "Запустить сервер" }).click()
  await expect(page.getByLabel("WSL actions")).toHaveText("start:wsl:Ubuntu")
  await rowMenu.click()
  await page.getByRole("menuitem", { name: "Переустановить Loginom AI Agent CLI" }).click()
  await expect(page.getByLabel("WSL actions")).toHaveText("start:wsl:Ubuntu,update:Ubuntu")
})

test("a narrow WSL row unlocks the setup command after stopping and lets the user start again", async ({ page, context }) => {
  await page.setViewportSize({ width: 500, height: 900 })
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await mockOpenCodeServer(page, {
    directory: "/repo",
    project: project({ id: "proj_no_remote", directory: "/repo", name: "Local project" }),
    provider: NO_PROVIDER,
    sessions: [],
    pageMessages: () => ({ items: [] }),
  })
  await page.goto(
    `/e2e/utils/settings-wsl.html?${new URLSearchParams({ server: SERVER, mode: "stopped", locale: "ru", cli: "missing" })}`,
  )
  const settings = page.getByTestId("settings-screen")
  await settings.getByRole("button", { name: "Общие", exact: true }).click()
  await page.getByRole("menuitemradio", { name: /^Серверы?$/ }).click()
  const ubuntu = settings.getByRole("region", { name: "Ubuntu", exact: true })
  const hint = ubuntu.getByText("Чтобы инструменты Loginom работали в WSL, выполните loginom setup в дистрибутиве")
  await expect(hint).toHaveCount(0)
  await ubuntu.getByRole("button", { name: "Установить Loginom AI Agent CLI" }).click()
  const copy = ubuntu.getByRole("button", { name: "Скопировать команду" })
  await expect(ubuntu.getByText(/Остановите сервер WSL перед выполнением loginom setup/)).toBeVisible()
  await expect(copy).toBeDisabled()

  const rowMenu = ubuntu.getByRole("button", { name: "Дополнительные опции" })
  await rowMenu.click()
  await page.getByRole("menuitem", { name: "Остановить сервер" }).click()
  await expect(hint).toBeVisible()
  await copy.click()
  await expect(page.getByText("Команда скопирована", { exact: true })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    'env -u LOGINOM_AI_AGENT_CLI_PROFILE -u XDG_CONFIG_HOME "$HOME/.local/share/loginom-ai-agent-wsl/current/bin/loginom-ai-agent-cli" loginom setup',
  )
  await rowMenu.click()
  await page.getByRole("menuitem", { name: "Запустить сервер" }).click()
  await expect(page.getByLabel("WSL actions")).toHaveText("update:Ubuntu,stop:wsl:Ubuntu,start:wsl:Ubuntu")
})

for (const scenario of [
  { width: 1280, locale: "en", section: "Servers", add: "Add server", wsl: "Add WSL server", hint: /approved offline installer/ },
  { width: 500, locale: "ru", section: "Серверы", add: "Добавить сервер", wsl: "Добавить сервер WSL", hint: /разрешённый автономный установщик/ },
]) {
  test(`WSL shows local options under a closed network policy at ${scenario.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: scenario.width, height: 900 })
    await mockWorkspace(page, { name: "WSL" })
    await page.goto(`/e2e/utils/settings-wsl.html?${new URLSearchParams({
      server: SERVER, mode: "stopped", locale: scenario.locale, distros: "Debian", offline: "",
    })}`)
    const settings = page.getByTestId("settings-screen")

    if (scenario.width === 500) {
      await settings.getByRole("button", { name: "Общие", exact: true }).click()
      await page.getByRole("menuitemradio", { name: scenario.section, exact: true }).click()
    } else {
      await settings.getByRole("tab", { name: scenario.section, exact: true }).click()
    }

    await settings.getByRole("button", { name: scenario.add, exact: true }).click()
    await page.getByRole("menuitem", { name: scenario.wsl, exact: true }).click()
    const dialog = page.getByRole("dialog")
    await expect(dialog.getByText(scenario.hint)).toBeVisible()
    await expect(dialog.getByRole("radio", { name: /Debian/ })).toBeVisible()
    await expect(dialog.getByRole("button", { name: /another distro|другой дистрибутив/i })).toHaveCount(0)
    const installer = dialog.getByRole("button", { name: /(?:Install|Установить) Loginom AI Agent CLI/ })
    await expect(installer).toBeVisible()
    expect(await installer.evaluate((button) => {
      const range = document.createRange()
      range.selectNodeContents(button)
      const content = range.getBoundingClientRect()
      const bounds = button.getBoundingClientRect()

      return content.left >= bounds.left && content.right <= bounds.right &&
        content.top >= bounds.top && content.bottom <= bounds.bottom
    })).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(`wsl-${scenario.width}.png`) })
  })
}

for (const scenario of [
  { width: 1280, locale: "en", section: "Servers", add: "Add server", wsl: "Add WSL server", install: "Install WSL", warning: /Windows may finish an installation it has already started/i },
  { width: 500, locale: "ru", section: "Серверы", add: "Добавить сервер", wsl: "Добавить сервер WSL", install: "Установить WSL", warning: "Если режим сети изменится, Windows может закончить уже начатую установку." },
]) {
  test(`WSL explains the Windows installation handoff at ${scenario.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: scenario.width, height: 900 })
    await mockWorkspace(page, { name: "WSL" })
    await page.goto(`/e2e/utils/settings-wsl.html?${new URLSearchParams({
      server: SERVER, mode: "stopped", locale: scenario.locale, "runtime-missing": "",
    })}`)
    const settings = page.getByTestId("settings-screen")

    if (scenario.width === 500) {
      await settings.getByRole("button", { name: "Общие", exact: true }).click()
      await page.getByRole("menuitemradio", { name: scenario.section, exact: true }).click()
    } else {
      await settings.getByRole("tab", { name: scenario.section, exact: true }).click()
    }

    await settings.getByRole("button", { name: scenario.add, exact: true }).click()
    await page.getByRole("menuitem", { name: scenario.wsl, exact: true }).click()

    const dialog = page.getByRole("dialog")
    await expect(dialog.getByText(scenario.warning)).toBeVisible()
    await expect(dialog.getByRole("button", { name: scenario.install })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`wsl-handoff-${scenario.width}.png`) })
  })
}

for (const scenario of [
  { width: 1280, locale: "en", section: "Servers", add: "Add server", wsl: "Add WSL server", catalog: /Need another distro/, heading: "Install distro", install: "Install distro", reason: "Requires WSL 2.4.4 or later.", firstRun: /open Ubuntu from the Windows Start menu/ },
  ...[1440, 390].map((width) => ({
    width, locale: "ru", section: "Серверы", add: "Добавить сервер", wsl: "Добавить сервер WSL",
    catalog: /другой дистрибутив/i, heading: "Установить дистрибутив", install: "Установить",
    reason: "Требуется WSL 2.4.4 или новее.", firstRun: /откройте Ubuntu через меню «Пуск»/,
  })),
]) {
  test(`WSL offers a compatible Ubuntu package and explains the update at ${scenario.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: scenario.width, height: 900 })
    await mockWorkspace(page, { name: "WSL" })
    await page.goto(`/e2e/utils/settings-wsl.html?${new URLSearchParams({
      server: SERVER, mode: "stopped", locale: scenario.locale, distros: "Debian", "legacy-wsl": "",
    })}`)
    const settings = page.getByTestId("settings-screen")

    if (scenario.width === 390) {
      await settings.getByRole("button", { name: "Общие", exact: true }).click()
      await page.getByRole("menuitemradio", { name: scenario.section, exact: true }).click()
    } else {
      await settings.getByRole("tab", { name: scenario.section, exact: true }).click()
    }

    await settings.getByRole("button", { name: scenario.add, exact: true }).click()
    await page.getByRole("menuitem", { name: scenario.wsl, exact: true }).click()

    const dialog = page.getByRole("dialog")
    await dialog.getByRole("button", { name: scenario.catalog }).click()
    await expect(dialog.getByRole("heading", { name: scenario.heading, exact: true })).toBeVisible()
    await expect(dialog.getByRole("radiogroup", { name: scenario.heading, exact: true })).toBeVisible()
    const search = dialog.getByRole("textbox")
    const install = dialog.getByRole("button", { name: scenario.install, exact: true })
    await expect(dialog.getByRole("radio", { name: "Ubuntu", exact: true })).toBeChecked()
    await expect(dialog.getByRole("radio", { name: /Ubuntu 24\.04/ })).toBeDisabled()
    await expect(dialog.getByText(scenario.reason)).toBeVisible()
    await expect(dialog.getByText(scenario.firstRun)).toBeVisible()
    await expect(install).toBeEnabled()
    expect(await install.evaluate((button) => {
      const label = document.createRange()
      label.selectNodeContents(button)
      const content = label.getBoundingClientRect()
      const bounds = button.getBoundingClientRect()

      return content.top > bounds.top && content.bottom < bounds.bottom
    })).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(`wsl-legacy-${scenario.width}.png`) })
    await search.fill("24.04")
    await expect(install).toBeDisabled()
  })
}

for (const viewport of narrowViewports) {
  test(`narrow layout: an update error clears the settings header at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await mockWorkspace(page, { name: "Обновления" })
    await page.goto(`/e2e/utils/settings-wsl.html?${new URLSearchParams({
      server: SERVER, mode: "stopped", updater: "Фикстура не может проверить обновления.", "grouped-settings": "", locale: "ru",
    })}`)
    const settings = page.getByTestId("settings-screen")
    const back = settings.getByRole("button", { name: "Назад в приложение", exact: true })
    const sections = settings.getByRole("button", { name: "Общие", exact: true })
    await settings.getByRole("button", { name: "Проверить сейчас", exact: true }).click()

    const notice = page.getByRole("listitem").filter({ hasText: "Запрос не выполнен" })
    const dismiss = notice.getByRole("button", { name: "Закрыть", exact: true })
    await dismiss.click({ trial: true })
    await expect(notice).toBeInViewport()

    const toast = await notice.boundingBox()

    if (!toast) throw new Error("Missing error notification bounds")

    for (const control of [back, sections]) {
      const header = await control.boundingBox()

      if (!header) throw new Error("Missing settings header control bounds")

      expect.soft(toast.y).toBeGreaterThanOrEqual(header.y + header.height)
    }

    await expectTargetSize(dismiss)
    await back.click({ trial: true })
    await sections.click({ trial: true })
  })
}
