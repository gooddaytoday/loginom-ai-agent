import { expectTargetSize, expectTextToFit, narrowViewports } from "../utils/narrow-layout"
import { readFile } from "node:fs/promises"
import { expect, test, type Locator, type Page } from "@playwright/test"
import type { UpdaterState } from "@opencode/plugin/gui/updater"
import type { NetworkConnections } from "../../../loginom-host/src/network-connections-rpc"
import type { Network } from "../../../loginom-host/src/network-settings-rpc"
import { Schema } from "effect"
import type {
  ConfigEntry,
  ConnectionInfo,
  IntegrationInfo,
  McpServer,
  OpenCodeEvent,
  PermissionRequest,
  PermissionRule,
  SessionMessageInfo,
  WorktreeDirectory,
} from "@opencode/client/promise"
import { NO_PROVIDER, REMOTE_SERVER, SERVER, expectPath, holdRoute, project, provider, seed, session, sessionHref } from "../utils/app"
import { mockMissingLocation, mockOpenCodeServer } from "../utils/mock-server"
import { mockRemoteServer, mockWorkspace, openDraft, openSession, openSettings, type WorkspaceInput } from "../utils/workspace"
import { CONSOLE_URL, consoleGateway, consoleSignIn } from "../utils/console"
import { recordNotifications } from "../utils/notifications"
import { installSseTransport } from "../utils/sse-transport"
import { assistantMessage, inboxDelivered, inboxEnqueued, toolPart, userMessage, validateTimelineMessages } from "../utils/timeline"
import { APP_READY_TIMEOUT } from "../utils/waits"
import {
  loginomAddress,
  loginomDiagnosticKey,
  loginomProductPlugin,
  loginomSettingsFixture,
  openLoginomSettings,
  openNetworkSettings,
} from "../utils/loginom-settings"

const directory = "C:/Projects/settings-demo"

const projectID = "proj_settings_demo"

const sandboxes = Array.from({ length: 12 }, (_, index) => `${directory}/workspace-${index + 1}`)

const override =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16'%3E%3Crect width='16' height='16' fill='red'/%3E%3C/svg%3E"

const contributors = "https://api.github.com/repos/anomalyco/opencode/contributors?anon=1&per_page=1"

test.use({ serviceWorkers: "block" })

function settingsMenuTrigger(settings: Locator) {
  return settings.locator(".settings-mobile-menu-trigger")
}

function settingsMenu(settings: Locator) {
  return settings.page().getByRole("menu").and(settings.page().locator(".settings-mobile-menu"))
}

/** Proxy, port and updates are folded: few people need them. */
const openNetworkDetails = (panel: Locator) => panel.getByRole("button", { name: /^Прокси/ }).press("Enter")

async function openSettingsSection(settings: Locator, name: string, key?: "Enter") {
  const tab = settings.getByRole("tab", { name, exact: true })
  const trigger = settingsMenuTrigger(settings)
  const activate = (item: Locator) => (key ? item.press(key) : item.click())

  await expect(tab.or(trigger.filter({ visible: true }))).toBeVisible({ timeout: APP_READY_TIMEOUT })

  if (!(await trigger.isVisible())) return activate(tab)

  await activate(trigger)
  await activate(settingsMenu(settings).getByRole("menuitemradio", { name, exact: true }))
  await expect(trigger).toHaveAccessibleName(name)
}

for (const { locale, width, version } of [
  { locale: "ru", width: 1440, version: undefined },
  { locale: "ru", width: 390, version: undefined },
  { locale: "en", width: 1440, version: undefined },
  ...[360, 390, 1440].map((width) => ({ locale: "ru", width, version: "0.0.0-dev-202612031234-dev" })),
  { locale: "ru", width: 360, version: "0.5.0-beta.202612031234.123456" },
]) {
  const expectedVersion = version ?? "0.5.0"

  test(`desktop updates show the entire version ${expectedVersion} (${locale}, ${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 })
    await mockWorkspace(page, { name: "Desktop Updates", sessions: [], seed: { locale } })

    const query = new URLSearchParams({
      server: SERVER,
      mode: "stopped",
      locale,
      "updater-state": JSON.stringify({ status: "idle" }),
      "updater-check-result": JSON.stringify({ status: "up-to-date" }),
    })

    if (version) query.set("updater-version", version)

    await page.goto(`/e2e/utils/settings-wsl.html?${query}`)

    const russian = locale === "ru"
    const updates = page.getByRole("region", { name: russian ? "Обновления" : "Updates", exact: true })

    await expect(updates.getByText(expectedVersion, { exact: true })).toBeVisible()
    await updates.getByRole("button", { name: russian ? "Проверить сейчас" : "Check now", exact: true }).click()

    const toast = page.getByTestId(/^toast-v2-/).filter({
      hasText: russian ? "У вас последняя версия" : "You have the latest version",
    })

    const versionText = toast.getByText(expectedVersion)

    await expect(versionText).toBeVisible()

    const overflow = await versionText.evaluate((text) => {
      const toast = text.closest('[data-testid^="toast-v2-"]')

      if (!toast) throw new Error("Missing update toast")

      const card = toast.getBoundingClientRect()
      const label = text.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(text)
      const content = range.getBoundingClientRect()

      return Math.max(
        Math.max(card.left, label.left) - content.left,
        content.right - Math.min(card.right, label.right),
        Math.max(card.top, label.top) - content.top,
        content.bottom - Math.min(card.bottom, label.bottom),
      )
    })

    expect(overflow, "version text extends outside the visible toast").toBeLessThanOrEqual(1)
  })
}

for (const width of [1440, 390]) {
  test(`Russian detailed timeline setting fits at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    await mockWorkspace(page, { name: "Timeline settings", seed: { locale: "ru" } })
    await page.goto("/settings?tab=general")

    const timeline = page.getByRole("region", { name: "Хронология" })
    const slider = timeline.getByRole("slider", { name: "Подробности временной шкалы" })
    await slider.press("End")
    await slider.press("ArrowLeft")
    await expect(slider).toHaveAttribute("aria-valuetext", "Подробно")

    const description = timeline.getByText(
      "Подробно: Разворачивать вывод терминала и правки. Показывать помощников отдельно, остальные действия группировать.",
      { exact: true },
    )

    await description.scrollIntoViewIfNeeded()
    await expectTextToFit(description)
    await page.screenshot({ animations: "disabled", path: testInfo.outputPath(`settings-ru-${width}.png`) })
  })
}

test("diagnostics finds no problem in a working app and treats a starting Loginom Host as neutral", async ({ page }, testInfo) => {
  const checks: unknown[] = []
  await mockWorkspace(page, {
    name: "Starting Loginom Host",
    directory,
    sessions: [],
    seed: { locale: "ru" },
    onRpc: ({ rpcID, method, body }) => {
      if (rpcID !== "loginom.diagnostics" || method !== "status") return
      checks.push(body)

      return {
        output: {
          loginom: "starting",
          address: "",
          model: { id: "test/test-model", available: true },
          help: true,
          catalog: { bundled: true, source: "notConnected" },
          policy: { state: "absent" },
          policyFile: "policy.json",
          network: "online",
        },
      }
    },
  })

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/settings")
  const screen = page.getByTestId("settings-screen")
  const application = screen.locator(".settings-nav-group").filter({ has: page.getByText("Приложение", { exact: true }) })
  const diagnostics = application.getByRole("tab", { name: "Диагностика", exact: true })

  await expect(application.getByRole("tab", { name: "Справка", exact: true })).toBeVisible({ timeout: APP_READY_TIMEOUT })
  await expect(application.getByRole("tab", { name: "Loginom", exact: true })).toHaveCount(0)
  await diagnostics.click({ timeout: APP_READY_TIMEOUT })
  const settings = screen.getByRole("tabpanel", { name: "Диагностика" })

  const loginom = settings.locator('[data-component="settings-row"]').filter({
    has: page.getByText("Loginom", { exact: true }),
  })

  const check = settings.getByRole("button", { name: "Проверить всё", exact: true })
  const starting = loginom.getByText("Служба запускается", { exact: true })
  const attention = loginom.getByText("Нужно внимание", { exact: true })
  const hint = loginom.getByText("Проверьте адрес и данные для входа.", { exact: true })
  const openLoginom = loginom.getByRole("button", { name: "Открыть «Loginom»" })

  await expect(starting).toBeVisible()
  await expect(attention).toHaveCount(0)
  await expect(hint).toHaveCount(0)
  await expect(openLoginom).toHaveCount(0)
  await expect(settings.locator('[data-slot="settings-row-title"]')).toHaveText([
    "Loginom",
    "Модель",
    "Справка Loginom",
    "Политика администратора",
    "Сеть",
    "Служба агента",
  ])
  await expect(settings.getByText("Нужно внимание", { exact: true })).toHaveCount(0)
  // A browser has no logs of the app to export.
  await expect(settings.getByRole("button", { name: "Экспортировать журналы", exact: true })).toHaveCount(0)
  expect(checks).toEqual([{ input: { check: false } }])

  await check.click()
  await expect(settings.getByText("В выполненных проверках проблем нет.", { exact: true })).toBeVisible()
  await expect(check).toBeEnabled()
  await expect(starting).toBeVisible()
  await expect(attention).toHaveCount(0)
  await expect(hint).toHaveCount(0)
  await expect(openLoginom).toHaveCount(0)
  expect(checks).toEqual([{ input: { check: false } }, { input: { check: true } }])
  await page.screenshot({ path: testInfo.outputPath("diagnostics-desktop.png") })
  await page.setViewportSize({ width: 390, height: 844 })
  await check.scrollIntoViewIfNeeded()
  await expect(check).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath("diagnostics-narrow.png") })
})

test("diagnostics does not alarm before a check and names a lost Loginom connection", async ({ page }, testInfo) => {
  let loginom = "unchecked"
  await mockWorkspace(page, {
    name: "Unchecked Loginom",
    directory,
    sessions: [],
    seed: { locale: "ru" },
    onRpc: ({ rpcID, method }) => {
      if (rpcID !== "loginom.diagnostics" || method !== "status") return

      return {
        output: {
          loginom,
          address: loginom === "unchecked" ? "https://loginom.example/" : "",
          model: { id: "test/test-model", available: true },
          help: true,
          catalog: { bundled: true, source: "notConnected" },
          policy: { state: "absent" },
          policyFile: "policy.json",
          network: "closed",
        },
      }
    },
  })
  await page.goto("/settings")
  const screen = page.getByTestId("settings-screen")
  await screen.getByRole("tab", { name: "Диагностика", exact: true }).click({ timeout: APP_READY_TIMEOUT })
  const settings = screen.getByRole("tabpanel", { name: "Диагностика" })
  const row = settings.locator('[data-component="settings-row"]').filter({ has: page.getByText("Loginom", { exact: true }) })

  await expect(row.getByText("Ещё не проверено", { exact: true })).toBeVisible()
  await expect(row.getByText("https://loginom.example/", { exact: true })).toBeVisible()
  await expect(settings.getByText("Нужно внимание")).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("diagnostics-unchecked.png") })

  loginom = "unavailable"
  await settings.getByRole("button", { name: "Проверить всё", exact: true }).click()
  await expect(row.getByText("Нужно внимание", { exact: true })).toBeVisible()
  await expect(row.getByText("Связи с Loginom нет. Откройте раздел «Loginom» и обновите подключение.", { exact: true })).toBeVisible()
  await expect(row.getByRole("button", { name: "Открыть «Loginom»" })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath("diagnostics-unavailable.png") })
})

test("diagnostics keeps the unsent composer model for status and download and explains the policy error", async ({ page }, testInfo) => {
  const sessionID = "ses_diagnostics_model"
  const saved = { providerID: "opencode", modelID: "review-a" }
  const selected = { providerID: "opencode", modelID: "review-b" }
  const model = "opencode/review-b"
  const policyFile = "/fixture/policy.json"
  const policyFallback = "Из-за ошибки политики действует «Закрытый контур» без разрешённых адресов."
  const address = "https://loginom.example.test"
  const calls: { method: string; directory: string | null; body: unknown }[] = []
  const report = { network: "closed", policy: "invalid", loginom: address, model }
  const sent: unknown[] = []

  const withModel = Schema.is(
    Schema.Struct({ input: Schema.Struct({ model: Schema.Struct({ providerID: Schema.String, modelID: Schema.String }) }) }),
  )

  await page.setViewportSize({ width: 1440, height: 900 })
  await openSession(page, {
    name: "Диагностика разговора",
    directory,
    sessions: [{ id: sessionID, title: "Проверяемый разговор", model: { providerID: saved.providerID, id: saved.modelID } }],
    provider: provider({ id: "review-a", name: "Review A" }, { id: "review-b", name: "Review B" }),
    seed: { locale: "ru" },
    onPrompt: ({ body }) => void sent.push(body),
    onRpc: ({ rpcID, method, body, directory }) => {
      if (rpcID !== "loginom.diagnostics") return
      calls.push({ method, directory, body })
      const choice = withModel(body) ? body.input.model : saved
      const id = `${choice.providerID}/${choice.modelID}`

      if (method === "report") return { output: JSON.stringify({ ...report, model: id }) }

      return {
        output: {
          loginom: "ready",
          address,
          model: { id, available: true },
          help: true,
          catalog: { bundled: true, source: "notConnected" },
          policy: { state: "invalid", issue: calls.length > 1 ? "channel" : "syntax" },
          policyFile,
          network: "closed",
        },
      }
    },
  })

  const composer = page.locator('[data-action="composer-model"]')
  await expect(composer).toHaveText("Review A")
  await composer.click()
  await page.getByRole("dialog").getByRole("button", { name: /Review B/ }).click()
  await expect(composer).toHaveText("Review B")

  const sessionHeaders: (string | undefined)[] = []
  await page.route((url) => url.pathname.startsWith("/api/rpc/loginom.diagnostics/"), async (route) => {
    sessionHeaders.push(route.request().headers()["x-opencode-session"])
    await route.fallback()
  })
  await page.keyboard.press("Control+,")
  const screen = page.getByTestId("settings-screen")
  await screen.getByRole("tab", { name: "Диагностика", exact: true }).click({ timeout: APP_READY_TIMEOUT })
  const settings = screen.getByRole("tabpanel", { name: "Диагностика" })
  await expect(settings.getByText(model, { exact: true })).toBeVisible()
  await expect(settings.getByText(`${policyFallback} В файле политики ошибка синтаксиса JSON. Попросите администратора проверить файл ${policyFile}`)).toBeVisible()

  await settings.getByRole("button", { name: "Проверить всё", exact: true }).click()
  const reason = settings.getByText(`${policyFallback} Укажите в channel значение stable или unstable. Попросите администратора проверить файл ${policyFile}`)
  await expect(reason).toBeVisible()
  const downloaded = page.waitForEvent("download")
  await settings.getByRole("button", { name: "Сохранить отчёт для администратора", exact: true }).click()
  expect(JSON.parse(await readFile(await (await downloaded).path(), "utf8"))).toEqual(report)
  expect(sent).toEqual([])
  expect(sessionHeaders).toEqual([sessionID, sessionID, sessionID])
  expect(calls).toEqual([
    { method: "status", directory, body: { input: { sessionID, model: selected, check: false } } },
    { method: "status", directory, body: { input: { sessionID, model: selected, check: true } } },
    { method: "report", directory, body: { input: { sessionID, model: selected } } },
  ])

  await page.screenshot({ path: testInfo.outputPath("diagnostics-session-desktop.png") })
  await page.setViewportSize({ width: 390, height: 844 })
  await reason.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath("diagnostics-session-narrow.png") })
})

for (const width of [1440, 390]) {
  test(`appearance offers a theme selector without upstream documentation (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockWorkspace(page, { name: "Appearance", seed: { locale: "ru" } })
    await page.goto("/settings")

    const settings = page.getByTestId("settings-screen")

    if (width === 390) {
      await settings.getByRole("button", { name: "Общие", exact: true }).click()
      await page.getByRole("menuitemradio", { name: "Внешний вид", exact: true }).click()
    } else {
      await settings.getByRole("tab", { name: "Внешний вид", exact: true }).click()
    }

    await expect(settings.getByRole("heading", { name: "Внешний вид", exact: true })).toBeVisible()
    await expect(settings.locator('[data-action="settings-theme"]')).toBeEnabled()
    await expect(settings.locator('a[href*="opencode.ai"]')).toHaveCount(0)
  })
}

for (const { width, height, mode, scenario } of [
  { width: 1440, height: 900, mode: "resume", scenario: "resumes the original session (1440)" },
  { width: 390, height: 844, mode: "resume", scenario: "resumes the original session (390)" },
  { width: 1440, height: 900, mode: "cancel", scenario: "can cancel task continuation" },
  { width: 1440, height: 900, mode: "settings-cancel", scenario: "returns from settings after cancelling task continuation" },
  { width: 1440, height: 900, mode: "superseded", scenario: "does not interrupt a new prompt in the original tab" },
  { width: 1440, height: 900, mode: "background", scenario: "does not interrupt a new prompt in the background tab" },
  { width: 1440, height: 900, mode: "failed", scenario: "can retry or change the server after failed activation" },
  { width: 1440, height: 900, mode: "failed-then-independent", scenario: "does not resume a failed attempt from independent settings" },
  { width: 1440, height: 900, mode: "chip", scenario: "resumes the visible card when connecting from the status chip" },
  { width: 1440, height: 900, mode: "recover-ready", scenario: "resumes the original turn after recovery reports ready" },
  { width: 1440, height: 900, mode: "recover-starting", scenario: "resumes the original turn after recovery reports starting" },
  { width: 1440, height: 900, mode: "recover-cancel", scenario: "can cancel continuation during recovery" },
]) {

  test(`Loginom setup ${scenario}`, async ({ page }, testInfo) => {
    test.setTimeout(90_000)
    await page.setViewportSize({ width, height })
    const id = "ses_loginom_setup"
    const other = "ses_loginom_other"
    const request = "Открой пакет из Loginom"
    const cancelInSettings = mode === "settings-cancel"
    const own = width === 390 || cancelInSettings
    const superseded = mode === "superseded" || mode === "background"
    const cancel = mode === "cancel"
    const independent = mode === "failed-then-independent"
    const next = { id: "msg_loginom_new_task", type: "user", text: "Новая задача", time: { created: 6 } } satisfies SessionMessageInfo
    const recovering = mode.startsWith("recover-")
    const address = own || independent || recovering ? "https://loginom.example.test/" : "https://app.loginom.ai/"
    const username = own || independent || recovering ? "analyst" : "user"
    const captures: { sessionID: string; body: Schema.Json }[] = []
    const checks: unknown[] = []
    const saves: unknown[] = []
    const recoveries: unknown[] = []
    let prompted = false
    let newTask = false
    let saved = false
    let ready = false
    let allowLateReady = false
    let activationFailed = false
    let disconnected = false
    let recoveryPending = recovering
    let recoveryStarting = false
    let reads = 0
    let readsAtSave = 0

    const task: SessionMessageInfo[] = [
      { id: "msg_loginom_user", type: "user", text: request, time: { created: 3 } },
      {
        id: "msg_loginom_assistant",
        type: "assistant",
        agent: "build",
        model: { id: "test", providerID: "opencode" },
        content: [
          {
            type: "tool",
            id: "call_loginom_connect",
            name: "loginom_connection_required",
            state: {
              status: "completed",
              input: {},
              content: [{ type: "text", text: "Loginom is not connected." }],
              metadata: { connectionRequired: true },
            },
            time: { created: 4, completed: 5 },
          },
        ],
        time: { created: 4 },
      },
    ]

    const previous: SessionMessageInfo[] = task.map((message) =>
      message.type === "assistant"
        ? {
            ...message,
            id: "msg_loginom_previous_assistant",
            time: { created: 2 },
            content: message.content.map((part) =>
              part.type === "tool"
                ? { ...part, id: "call_loginom_previous", time: { created: 2, completed: 3 } }
                : part,
            ),
          }
        : { ...message, id: "msg_loginom_previous_user", time: { created: 1 } },
    )

    const view = () => {
      const status = {
        revision: recovering ? 1 : saves.length,
        generation: ready || recovering ? 1 : 0,
        url: ready || recovering ? address : "https://app.loginom.ai/",
        username: ready || recovering ? username : "user",
        folder: ready || recovering ? `/${username}` : "/user",
        hasPassword: false,
        failed: disconnected || activationFailed,
        recoveryPending,
        state: recoveryPending || activationFailed ? "recoverable-error"
          : ready ? "ready" : recoveryStarting ? "starting" : saved ? "pending" : "unconfigured",
      }

      const value = disconnected ? { ...status, browserFailed: true } : status

      return { ok: true, value: recoveryPending ? { ...value, recoveryToken: "confirmed-fixture" } : value }
    }

    const { editor, push, directory: location } = await openSession(page, {
      name: "Loginom setup",
      sessions: [{ id, title: "Loginom setup" }, ...(own ? [] : [{ id: other, title: "Other conversation" }])],
      seed: { locale: "ru", storage: { "opencode.e2e.loginom-composer": "1" } },
      plugins: [loginomProductPlugin],
      pageMessages: (sessionID) => ({
        items: prompted && sessionID === id ? [...previous, ...task, ...(newTask ? [next] : [])] : [],
      }),
      onPrompt: ({ sessionID, body }) => {
        prompted = sessionID === id && body.text === request
      },
      onRpc: ({ rpcID, method, body }) => {
        if (rpcID !== "loginom.connection") return

        if (method === "probe") return { output: { reachable: true } }

        if (method === "status") {
          if (++reads === 1) return { unavailable: true }

          if (saved && (allowLateReady || (own && !cancelInSettings && reads > readsAtSave + 1))) ready = true

          return { output: view() }
        }

        if (method === "check") {
          checks.push(body)

          return { output: { ok: true, value: { validationId: "fixture-check", expiresAt: Date.now() + 60_000 } } }
        }

        if (method === "save") {
          saves.push(body)
          saved = true
          readsAtSave = reads

          if (independent && saves.length === 2) {
            activationFailed = false
            ready = true
          }

          return own ? { unavailable: true } : { output: view() }
        }

        if (method === "recover") {
          recoveries.push(body)
          recoveryPending = false

          if (recovering) {
            ready = mode === "recover-ready"
            recoveryStarting = !ready
          }

          return { output: view() }
        }
      },
      onSynthetic: (input) => {
        captures.push(input)

        return {
          id: "inb_loginom_resume",
          sessionID: id,
          type: "synthetic",
          delivery: "steer",
          time: { created: 4 },
          payload: { text: "Loginom подключён. Продолжи предыдущую задачу пользователя." },
        }
      },
    })

    const pill = page.getByRole("button", { name: "Подключение Loginom", exact: true })
    const toolbar = page.locator('[data-slot="composer-controls"]').filter({ has: pill })
    const card = page.getByRole("region", { name: "Подключиться к Loginom" })
    await expect(card).toHaveCount(0)
    await expect(toolbar.locator('[data-action="composer-model"]')).toBeVisible()
    await expect(pill.getByText("Loginom не подключён", { exact: true })).toBeInViewport({ ratio: 1 })
    await pill.click()
    const connection = page.getByRole("dialog", { name: "Loginom", exact: true })
    await expect(connection.getByText(recovering ? address : "https://app.loginom.ai/", { exact: true })).toBeVisible()
    await expect(connection.getByText(recovering ? username : "user", { exact: true })).toBeVisible()
    await expect(connection.getByText(recovering ? `/${username}` : "/user", { exact: true })).toBeVisible()
    await page.keyboard.press("Escape")
    await editor.fill(request)
    await editor.press("Enter")
    await expect.poll(() => prompted).toBe(true)
    await page.reload()
    await expect(card).toHaveCount(1)
    await expect(card).toBeVisible()
    await expect(pill).toBeVisible()
    const tab = (sessionID: string) => page.locator(`[data-titlebar-tab-link][href="${sessionHref(sessionID)}"]`)

    const continuation = [{
      sessionID: id,
      body: {
        resume: true,
        text: "Loginom подключён. Продолжи предыдущую задачу пользователя.",
        ifLastInput: "msg_loginom_user",
      },
    }]

    if (recovering) {
      await card.getByRole("button", { name: "Завершить восстановление" }).click()
      expect(recoveries).toEqual([])
      await page.getByRole("dialog", { name: "Завершить восстановление" })
        .getByRole("button", { name: "Завершить восстановление" }).click()
      await expect.poll(() => recoveries).toEqual([{ input: { revision: 1, token: "confirmed-fixture" } }])

      if (mode !== "recover-ready") {
        await expect(card.getByRole("status")).toHaveText("Применяем подключение…")
        expect(captures).toEqual([])

        if (mode === "recover-cancel") {
          await card.getByRole("button", { name: "Отменить продолжение задачи" }).click()
          await expect(card.getByRole("button", { name: "Отменить продолжение задачи" })).toHaveCount(0)
        }

        await tab(other).click()
        await expectPath(page, sessionHref(other))
        ready = true
        await push([{
          id: "evt_loginom_recovery_ready", created: 7, type: "rpc.loginom.connection.ready",
          location: { directory: location }, data: { revision: 1, generation: 1 },
        }])
        await expect(page.getByText(`Подключено к ${address}`, { exact: true })).toBeVisible()
        await tab(id).click()
      }

      await expect(page.getByText("Подключено", { exact: true })).toHaveCount(2)
      await expect.poll(() => captures).toEqual(mode === "recover-cancel" ? [] : continuation)
      expect(checks).toEqual([])
      expect(saves).toEqual([])

      return
    }

    await expect(
      card.getByText(
        "app.loginom.ai — публичный стенд Loginom: вход под user без пароля. Для рабочих данных подключите свой сервер.",
        { exact: true },
      ),
    ).toBeVisible()
    await expect(card.getByText("https://app.loginom.ai/", { exact: true })).toBeVisible()
    await expect(card.getByText("user", { exact: true })).toBeVisible()

    if (mode === "resume") await page.screenshot({ path: testInfo.outputPath(`loginom-card-${width}.png`) })

    if (own) {
      await card.getByRole("button", { name: "Свой сервер Loginom" }).click()
      await expect(page).toHaveURL(/\/settings/)
      const url = page.getByRole("textbox", { name: "Адрес", exact: true })
      const user = page.getByRole("textbox", { name: "Пользователь", exact: true })
      await expect(url).toHaveValue("")
      await expect(user).toHaveValue("")

      if (!cancelInSettings) {
        await page.getByRole("button", { name: "Сохранить", exact: true }).click()
        await expect(url).toHaveAttribute("aria-invalid", "true")
      }

      await url.fill(address)
      await user.fill(username)
      const noPassword = page.getByRole("checkbox", { name: "Пароль не нужен" })
      await page.getByText("Пароль не нужен", { exact: true }).click()
      await expect(noPassword).toBeChecked()
      await page.getByRole("button", { name: "Сохранить", exact: true }).click()

      if (cancelInSettings) {
        await expect.poll(() => saves.length).toBe(1)
        const cancelContinue = page.getByRole("button", { name: "Отменить продолжение задачи" })
        await cancelContinue.click()
        await expect(cancelContinue).toHaveCount(0)
        await expect(page).toHaveURL(/\/settings\?tab=loginom/)
        allowLateReady = true
        await expect.poll(() => ready).toBe(true)
      }

      await expect(page).toHaveURL(new RegExp(id))
    } else {
      const connect = card.getByRole("button", { name: "Подключить публичный стенд" })

      if (mode === "chip") {
        await pill.click()
        await connection.getByRole("button", { name: "Подключить", exact: true }).click()
        await expect.poll(() => saves.length).toBe(1)
      } else {
        await connect.click()
      }

      if (mode === "failed" || independent) {
        const changeServer = card.getByRole("button", { name: "Свой сервер Loginom" })
        await expect(changeServer).toBeDisabled()
        await expect.poll(() => saves.length).toBe(1)
        activationFailed = true
        await expect(connect).toBeEnabled()
        await expect(changeServer).toBeEnabled()
        expect(captures).toEqual([])

        if (independent) {
          await tab(other).click()
          await expect(page).toHaveURL(sessionHref(other))
          await page.keyboard.press("Control+,")
          const settings = page.getByTestId("settings-screen")
          await settings.getByRole("tab", { name: "Loginom", exact: true }).click()
          const form = settings.getByRole("tabpanel", { name: "Loginom", exact: true })
          await form.getByRole("textbox", { name: "Адрес", exact: true }).fill(address)
          await form.getByRole("textbox", { name: "Пользователь", exact: true }).fill(username)
          await form.getByRole("button", { name: "Сохранить", exact: true }).click()
          await expect(form.getByRole("status")).toContainText(username)
          await expect(form.getByRole("textbox", { name: "Адрес", exact: true })).toHaveValue(address)
          expect(saves).toHaveLength(2)
          expect(captures).toEqual([])
        } else {
          await changeServer.click()
          await expect(page).toHaveURL(/\/settings/)
        }

        return
      }

      if (cancel) await card.getByRole("button", { name: "Отменить продолжение задачи" }).click()
      else if (superseded || mode === "chip") await expect.poll(() => saved).toBe(true)
      else await expect(card.getByRole("status")).toHaveText(/Подключение ещё не применено/, { timeout: 22_000 })
      expect(captures).toEqual([])

      if (mode !== "superseded") {
        await tab(other).click()
        await expect(page).toHaveURL(sessionHref(other))
      }

      if (superseded) {
        newTask = true
        await push([
          inboxEnqueued({
            sessionID: id, inboxID: next.id, item: { type: "user", payload: { text: next.text }, delivery: "steer" },
          }),
          inboxDelivered({ sessionID: id, inboxID: next.id }),
        ])

        if (mode === "superseded") {
          await expect(page.getByText(next.text, { exact: true })).toBeVisible()
          await expect(card).toHaveCount(0)
        }
      }

      const history = superseded ? page.waitForResponse((response) => {
        const url = new URL(response.url())

        return url.pathname.endsWith(`/${id}/message`) && url.searchParams.get("order") === "desc"
      }) : undefined

      allowLateReady = true
      await expect.poll(() => ready).toBe(true)

      if (superseded) {
        expect((await history)?.ok()).toBe(true)
        await expect(page.getByText(`Подключено к ${address}`, { exact: true })).toBeVisible()

        if (mode === "background") await tab(id).click()
        await expect(page.getByText(next.text, { exact: true })).toBeVisible()
        expect(captures).toEqual([])

        return
      }

      if (!cancel) {
        await expect.poll(() => captures.map(({ sessionID }) => sessionID)).toEqual([id])
        await expect(page).toHaveURL(sessionHref(other))
      }

      await push((["applied", "ready"] as const).map((outcome) => ({
        id: `evt_loginom_${outcome}`, created: 7, type: `rpc.loginom.connection.${outcome}` as const,
        location: { directory: location }, data: { revision: 1, generation: 1 },
      })))
      await tab(id).click()
      await expect(page).toHaveURL(sessionHref(id))
    }

    if (cancel || cancelInSettings) {
      await expect(page.getByText(`Подключено к ${address}`, { exact: true })).toBeVisible()
      await expect(page.getByText("Подключено", { exact: true })).toHaveCount(2)
      await expect(card).toHaveCount(0)
      expect(captures).toEqual([])

      return
    }

    await expect(page.getByText(`Подключено к ${address}`, { exact: true })).toBeVisible()
    await expect(card).toHaveCount(0)
    await expect(page.getByText("Подключено", { exact: true })).toHaveCount(2)
    await expect(pill).toBeVisible()
    await expect(pill.getByText("Loginom не подключён", { exact: true })).toHaveCount(0)
    await expect.poll(() => captures).toEqual(continuation)
    expect(checks).toEqual([
      {
        input: {
          url: address,
          username,
          revision: 0,
          password: { operation: "empty" },
        },
      },
    ])
    expect(saves).toEqual([{ input: { revision: 0, validationId: "fixture-check" } }])
    disconnected = true
    recoveryPending = own
    await expect(card).toBeVisible({ timeout: 8_000 })

    if (own) {
      const checkStatus = card.getByRole("button", { name: "Проверить состояние" })
      await expect(checkStatus).toBeVisible()
      await expect(card.getByRole("button", { name: "Подключить", exact: true })).toHaveCount(0)
      await expect(card.getByRole("button", { name: "Изменить", exact: true })).toHaveCount(0)

      const statusResponse = page.waitForResponse((response) =>
        new URL(response.url()).pathname.endsWith("/loginom.connection/status"),
      )

      await checkStatus.click()
      await statusResponse
      await expect(checkStatus).toBeVisible()
      expect(checks).toHaveLength(1)
      expect(saves).toHaveLength(1)

      await page.reload()
      const finishRecovery = card.getByRole("button", { name: "Завершить восстановление" })
      await finishRecovery.click()
      const dialog = page.getByRole("dialog", { name: "Завершить восстановление" })
      await expect(dialog).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(dialog).toHaveCount(0)
      expect(recoveries).toEqual([])
      await finishRecovery.click()
      await dialog.getByRole("button", { name: "Завершить восстановление" }).click()
      await expect.poll(() => recoveries).toEqual([{ input: { revision: 1, token: "confirmed-fixture" } }])
      await expect(card.getByText(address, { exact: true })).toBeVisible({ timeout: 8_000 })
      await expect(card.getByText(username, { exact: true })).toBeVisible()
      await expect(card.getByRole("button", { name: "Подключить", exact: true })).toBeEnabled()
      await card.getByRole("button", { name: "Изменить", exact: true }).click()
      await expect(page.getByRole("textbox", { name: "Адрес", exact: true })).toHaveValue(address)
      await expect(page.getByRole("textbox", { name: "Пользователь", exact: true })).toHaveValue(username)
    } else {
      await expect(pill.getByText("Loginom не подключён", { exact: true })).toBeVisible()
    }
  })
}

for (const width of [1440, 390]) {
  test(`focus after actions: holds focus through the Loginom connection card actions at ${width}px`, async ({ page }) => {
    const { status, onRpc } = loginomSettingsFixture()
    const refresh = Promise.withResolvers<void>()
    const backgroundRead = Promise.withResolvers<void>()
    const releaseBackgroundRead = Promise.withResolvers<void>()
    const recover = Promise.withResolvers<void>()
    const connect = Promise.withResolvers<void>()
    let holdRefresh = false
    let holdBackgroundRead = false
    let recovered = false
    let connected = false

    const messages = validateTimelineMessages([
      userMessage(),
      assistantMessage([
        toolPart("call_loginom_connection_card", "loginom_connection_required", "completed", {}, {
          metadata: { connectionRequired: true },
        }),
      ]),
    ])

    await page.setViewportSize({ width, height: 900 })

    const { editor } = await openSession(page, {
      name: "Loginom connection card",
      seed: { locale: "ru" },
      plugins: [loginomProductPlugin],
      pageMessages: () => ({ items: messages }),
      async onRpc(request) {
        if (request.rpcID !== "loginom.connection") return

        switch (request.method) {
          case "status":
            if (holdRefresh) await refresh.promise

            if (holdBackgroundRead) {
              holdBackgroundRead = false
              backgroundRead.resolve()
              await releaseBackgroundRead.promise
            }

            return { output: { ok: true, value: connected ? status : {
              ...status,
              state: recovered ? "unconfigured" : "recoverable-error",
              failed: !recovered,
              recoveryPending: !recovered,
              recoveryToken: recovered ? undefined : "fixture-recovery",
            } } }
          case "recover":
            await recover.promise
            recovered = true

            return { output: { ok: true, value: { ...status, state: "unconfigured" } } }
          case "check":
            await connect.promise

            return onRpc(request)
          case "save":
            connected = true

            return onRpc(request)
          default:
            return onRpc(request)
        }
      },
      onSynthetic: ({ sessionID }) => ({
        id: "inb_loginom_connection_card",
        sessionID,
        type: "synthetic",
        delivery: "steer",
        time: { created: 4 },
        payload: { text: "Loginom подключён. Продолжи предыдущую задачу пользователя." },
      }),
    })

    const card = page.getByRole("region", { name: "Подключиться к Loginom", exact: true })
    const check = card.getByRole("button", { name: "Проверить состояние", exact: true })
    const finish = card.getByRole("button", { name: "Завершить восстановление", exact: true })
    const connectButton = card.getByRole("button", { name: "Подключить", exact: true })

    try {
      await expect(check).toBeEnabled()
      holdRefresh = true
      await check.press("Enter")
      await expect(check).toBeDisabled()
      expect.soft(await card.evaluate((element) => element === document.activeElement)).toBe(true)
      refresh.resolve()
      await expect(check).toBeEnabled()
      await expect.soft(check).toBeFocused()

      holdBackgroundRead = true
      await page.evaluate(() => window.dispatchEvent(new Event("focus")))
      await backgroundRead.promise
      await expect(finish).toBeEnabled()
      await finish.press("Enter")
      const confirmation = page.getByRole("dialog", { name: "Завершить восстановление", exact: true })
      await confirmation.getByRole("button", { name: "Завершить восстановление", exact: true }).press("Enter")
      await expect(finish).toBeDisabled()
      expect.soft(await card.evaluate((element) => element === document.activeElement)).toBe(true)
      recover.resolve()
      await expect(connectButton).toBeEnabled()
      await expect.soft(connectButton).toBeFocused()

      await connectButton.press("Enter")
      await expect(card.getByRole("button", { name: "Проверяем…", exact: true })).toBeDisabled()
      expect.soft(await card.evaluate((element) => element === document.activeElement)).toBe(true)
      connect.resolve()
      await expect(card).toHaveCount(0)
      await expect(editor).toBeFocused()
    } finally {
      refresh.resolve()
      releaseBackgroundRead.resolve()
      recover.resolve()
      connect.resolve()
    }
  })
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`Loginom status follows the composer and general settings at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)

    const { editor } = await openDraft(page, {
      name: "Loginom connection status",
      seed: { locale: "ru", storage: { "opencode.e2e.loginom-composer": "1" } },
      plugins: [loginomProductPlugin],
      onRpc: ({ rpcID, method }) => {
        if (rpcID === "loginom.connection" && method === "status")
          return { output: { ok: true, value: {
            revision: 0, generation: 0, url: "https://app.loginom.ai/", username: "user", folder: "/user",
            hasPassword: false, failed: false, state: "unconfigured",
          } } }
      },
    })

    const chip = page.getByRole("button", { name: "Подключение Loginom", exact: true })
    const controls = page.locator('[data-slot="composer-controls"]')
    const model = controls.locator('[data-action="composer-model"]')
    await expect(chip).toHaveCount(1)
    await expect(controls.getByRole("button", { name: "Подключение Loginom", exact: true })).toBeVisible()
    await expect.poll(async () => {
      const [loginom, selector] = await Promise.all([chip.boundingBox(), model.boundingBox()])

      return !!loginom && !!selector && loginom.x + loginom.width <= selector.x
    }).toBe(true)

    await model.press("Shift+Tab")
    await expect(chip).toBeFocused()

    await page.goto("/settings")
    const settings = page.getByTestId("settings-screen")
    await expect(settings).toBeVisible()
    await expect(editor).toHaveCount(0)
    await expect(chip).toHaveCount(1)
    await expect(chip.getByText("Loginom не подключён", { exact: true })).toBeInViewport({ ratio: 1 })
    await expect.poll(async () => {
      const [loginom, screen] = await Promise.all([chip.boundingBox(), settings.boundingBox()])

      return !!loginom && !!screen && loginom.y < screen.y && loginom.x + loginom.width >= screen.x + screen.width - 24
    }).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(`loginom-settings-${viewport.width}.png`) })
    await chip.click()
    const connection = page.getByRole("dialog", { name: "Loginom", exact: true })
    await expect(connection.getByText("https://app.loginom.ai/", { exact: true })).toBeVisible()
    await expect(connection.getByText("/user", { exact: true })).toBeVisible()
    await page.goBack()
    await expect(controls.getByRole("button", { name: "Подключение Loginom", exact: true })).toBeVisible()
    await expect(chip).toHaveCount(1)
  })
}

for (const [width, height, pending] of [
  [1440, 900, "Host"],
  [390, 844, "Host"],
  [1440, 900, "RPC"],
  [390, 844, "RPC"],
] as const) {
  const stage = pending === "RPC" ? "RPC registration" : "a cold Host starts"

  test(`Loginom package picker shows the connection card after ${stage} at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height })
    let pendingReads = 0
    let settled = false
    const packageRequests: string[] = []

    await openDraft(page, {
      name: "Loginom cold Host",
      seed: { locale: "ru" },
      plugins: [loginomProductPlugin],
      onRpc: ({ rpcID, method }) => {
        if (rpcID === "loginom.packages") packageRequests.push(method)

        if (rpcID !== "loginom.connection" || method !== "status") return

        if (!settled) {
          pendingReads++

          return pending === "RPC" ? { unavailable: "rpc" } : { output: { ok: true, state: "starting" } }
        }

        return { output: { ok: true, value: {
          revision: 0, generation: 0, url: "https://app.loginom.ai/", username: "user",
          folder: "/user", hasPassword: false, failed: false, state: "unconfigured",
        } } }
      },
    })

    await page.locator('[data-action="composer-attach"], [data-action="composer-attach-file"]').filter({ visible: true }).click()
    const before = pendingReads
    await page.getByRole("menuitem", { name: "Пакет из Loginom", exact: true }).click()
    const picker = page.getByRole("dialog", { name: "Пакет из Loginom" })
    const card = picker.getByRole("region", { name: "Подключиться к Loginom" })
    await expect(picker).toBeVisible()
    await expect.poll(() => pendingReads).toBeGreaterThan(before)
    await expect(card).toHaveCount(0)
    settled = true

    await expect(card).toBeVisible()
    await expect(card.getByRole("button", { name: "Подключить публичный стенд" })).toBeEnabled()
    await expect(picker.getByRole("alert")).toHaveCount(0)
    expect(packageRequests).toEqual([])
    await page.screenshot({ path: testInfo.outputPath(`loginom-picker-${pending.toLowerCase()}-${width}.png`), animations: "disabled" })
  })
}

test("Loginom package picker offers only server settings on a fresh device profile", async ({ page }, testInfo) => {
  const { status } = loginomSettingsFixture()
  const calls: string[] = []
  await openDraft(page, {
    name: "Loginom device profile",
    seed: { locale: "ru" },
    plugins: [loginomProductPlugin],
    onRpc: ({ rpcID, method }) => {
      if (rpcID === "loginom.packages" && method === "list") calls.push(method)

      if (rpcID !== "loginom.connection") return

      if (method === "check") calls.push(method)

      if (method !== "status") return

      return { output: { ok: true, value: {
        ...status,
        revision: 0,
        generation: 0,
        url: "https://app.loginom.ai/",
        username: "user",
        folder: "/user",
        hasPassword: false,
        state: "unconfigured",
        publicStandDisabled: true,
      } } }
    },
  })

  await page.locator('[data-action="composer-attach"], [data-action="composer-attach-file"]').filter({ visible: true }).click()
  await page.getByRole("menuitem", { name: "Пакет из Loginom", exact: true }).click()
  const picker = page.getByRole("dialog", { name: "Пакет из Loginom" })
  const card = picker.getByRole("region", { name: "Подключиться к Loginom" })
  const ownServer = card.getByRole("button", { name: "Свой сервер Loginom" })
  await expect(ownServer).toBeEnabled()
  await expect(card.getByRole("button", { name: "Подключить публичный стенд" })).toHaveCount(0)
  await expect(card.getByText("https://app.loginom.ai/", { exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("loginom-device-picker.png"), animations: "disabled" })
  await ownServer.click()
  await expect(page.getByRole("textbox", { name: "Адрес", exact: true })).toHaveValue("")
  expect(calls).toEqual([])
})

test("Loginom package picker connects before listing packages and keeps the selection in the draft", async ({ page }) => {
  let ready = false
  const calls: string[] = []

  const { editor } = await openDraft(page, {
    name: "Loginom picker setup",
    seed: { locale: "ru", storage: { "opencode.e2e.loginom-composer": "1" } },
    plugins: [loginomProductPlugin],
    onRpc: ({ rpcID, method }) => {
      if (rpcID === "loginom.connection") {
        calls.push(method)

        if (method === "probe") return { output: { reachable: true } }

        if (method === "check")
          return { output: { ok: true, value: { validationId: "picker-check", expiresAt: Date.now() + 60_000 } } }

        if (method === "save") ready = true

        return { output: { ok: true, value: {
          revision: ready ? 1 : 0, generation: ready ? 1 : 0, url: "https://app.loginom.ai/", username: "user",
          folder: "/user", hasPassword: false, failed: false, state: ready ? "ready" : "unconfigured",
        } } }
      }

      if (rpcID === "loginom.packages" && method === "list") {
        // The other folders follow in the background.
        if (!calls.includes(method)) calls.push(method)

        return { output: { folder: "/user", slow: false, entries: [
          { kind: "package", name: "Выручка.lgp", path: "/user/Выручка.lgp", modifiedAt: "2026-11-25T12:00:00Z", sizeBytes: 64 },
        ] } }
      }
    },
  })

  const chip = page.getByRole("button", { name: "Подключение Loginom", exact: true })
  await expect(chip.getByText("Loginom не подключён", { exact: true })).toBeVisible()
  await editor.fill("Проверь пакет")
  await page.locator('[data-action="composer-attach"], [data-action="composer-attach-file"]').filter({ visible: true }).click()
  await page.getByRole("menuitem", { name: "Пакет из Loginom", exact: true }).click()
  const picker = page.getByRole("dialog", { name: "Пакет из Loginom" })
  const card = picker.getByRole("region", { name: "Подключиться к Loginom" })
  await expect(card.getByRole("button", { name: "Свой сервер Loginom" })).toBeEnabled()
  expect(calls).not.toContain("list")
  await card.getByRole("button", { name: "Подключить публичный стенд" }).click()
  await picker.getByRole("option", { name: /Выручка/ }).click()
  await expect(picker).toHaveCount(0)
  await expect(page.getByText("Выручка.lgp", { exact: true })).toBeVisible()
  await expect(editor).toHaveText("Проверь пакет")
  // Only a ready status read starts the probe, so it follows the save; the package list does not wait for it.
  expect(calls.filter((method) => method !== "status" && method !== "probe")).toEqual(["check", "save", "list"])
  await expect.poll(() => calls.indexOf("probe")).toBeGreaterThan(calls.indexOf("save"))
})

async function openLoginomConnection(page: Page, options: {
  activity?: "package" | "operation"
  reachable?: boolean
  onRpc?: WorkspaceInput["onRpc"]
  onProbe?: (reachable: boolean) => Promise<void>
} = {}) {
  const { onRpc } = loginomSettingsFixture()
  const time = Date.now()
  await page.clock.install({ time })
  await page.clock.pauseAt(time + 10_000)

  let probes = 0
  let reachable = options.reachable ?? true
  const composerMounted = Promise.withResolvers<void>()
  const packagePath = "/analyst/Example.lgp"

  const active = options.activity && page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith(
      options.activity === "package" ? "/loginom.package-state/snapshot" : "/loginom.work/busy",
    ),
  )

  await openSession(page, {
    name: "Loginom connection",
    seed: { locale: "ru", storage: { "opencode.e2e.loginom-composer": "1" } },
    plugins: [loginomProductPlugin],
    async onRpc(request) {
      if (request.rpcID === "loginom.package-state" && request.method === "snapshot") {
        const open = options.activity === "package"

        return { output: {
          open, path: open ? packagePath : null, modified: open ? false : null,
          modifiedDetectedAt: null, lastSave: null, staleForSeconds: null,
        } }
      }

      if (request.rpcID === "loginom.work" && request.method === "busy" && options.activity === "operation") {
        return { output: { busy: {
          version: 1, active: true, operationId: "execute-1", windowId: "11111111-1111-4111-8111-111111111111",
        } } }
      }

      if (request.rpcID === "loginom.connection" && request.method === "probe") {
        probes += 1
        const reply = { output: { reachable } }
        await composerMounted.promise
        await options.onProbe?.(reply.output.reachable)

        return reply
      }

      return (await options.onRpc?.(request)) ?? onRpc(request)
    },
  })

  const chip = page.locator('[data-slot="composer-controls"]').getByRole("button", { name: "Подключение Loginom", exact: true })
  const disconnected = chip.getByText("Loginom не подключён", { exact: true })
  await expect(chip).toBeVisible()
  // Mount the composer chip while the startup probe is still in flight.
  composerMounted.resolve()

  // In the message field a working connection is only its green dot.
  const connected = () => expect(chip).toHaveAccessibleDescription("")

  if (reachable) await connected()
  else await expect(disconnected).toBeVisible()

  await active

  return {
    chip,
    connected,
    disconnected,
    probes: () => probes,
    setReachable: (value: boolean) => {
      reachable = value
    },
    setHidden: (hidden: boolean) => page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { configurable: true, value })
      Object.defineProperty(document, "visibilityState", { configurable: true, value: value ? "hidden" : "visible" })
      document.dispatchEvent(new Event("visibilitychange"))
    }, hidden),
  }
}

for (const activity of ["package", "operation"] as const) {
  test(`Loginom connection polls while hidden with an active ${activity}`, async ({ page }) => {
    const startupProbe = page.waitForResponse((response) =>
      response.request().method() === "POST" && /\/loginom\.connection\/probe(?:\?|$)/.test(response.url()),
    )

    const connection = await openLoginomConnection(page, { activity, reachable: false })
    expect(await (await startupProbe).json()).toEqual({ output: { reachable: false } })

    await connection.setHidden(true)

    for (const reachable of [true, false]) {
      connection.setReachable(reachable)

      await expect.poll(async () => {
        await page.clock.fastForward(3_100)

        return connection.disconnected.isVisible()
      }, { intervals: [250, 500, 1_000] }).toBe(!reachable)
    }
  })
}

test("Loginom connection refreshes on visibility return and focus before the next tick", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const connection = await openLoginomConnection(page, { activity: "package" })
  await connection.setHidden(true)
  connection.setReachable(false)

  await connection.setHidden(false)
  await expect(connection.disconnected).toBeVisible()

  await connection.setHidden(true)
  connection.setReachable(true)
  // Windows can deliver focus while still reporting the document as occluded.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await connection.connected()

  connection.setReachable(false)
  await connection.setHidden(false)
  await expect(connection.disconnected).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath("loginom-disconnected-desktop.png"), animations: "disabled" })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(connection.disconnected).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath("loginom-disconnected-narrow.png"), animations: "disabled" })
})

test("Loginom connection skips hidden polls when no package or operation is active", async ({ page }) => {
  const connection = await openLoginomConnection(page)
  const calls: string[] = []
  page.on("request", (request) => {
    const method = new URL(request.url()).pathname.match(/\/loginom\.connection\/([^/]+)$/)?.[1]

    if (method) calls.push(method)
  })

  await connection.setHidden(true)
  connection.setReachable(false)

  const snapshot = page.waitForResponse((response) =>
    response.request().method() === "POST" && /\/loginom\.package-state\/snapshot(?:\?|$)/.test(response.url()),
  )

  await page.clock.fastForward(3_100)
  await snapshot
  expect(calls).toEqual([])

  await connection.setHidden(false)
  await expect(connection.disconnected).toBeVisible()
  expect(calls).toEqual(["status", "probe"])
})

for (const trigger of ["visibility return", "focus"] as const) {
  test(`Loginom connection refreshes after an in-flight probe on ${trigger}`, async ({ page }) => {
    const started = Promise.withResolvers<boolean>()
    const release = Promise.withResolvers<void>()
    let hold = false

    const connection = await openLoginomConnection(page, {
      activity: "package",
      async onProbe(reachable) {
        if (!hold) return

        hold = false
        started.resolve(reachable)
        await release.promise
      },
    })

    await connection.setHidden(true)
    const before = connection.probes()
    hold = true

    try {
      await page.clock.fastForward(3_100)
      expect(await started.promise).toBe(true)
      connection.setReachable(false)

      if (trigger === "visibility return") await connection.setHidden(false)
      else await page.evaluate(() => window.dispatchEvent(new Event("focus")))

      release.resolve()
      await expect(connection.disconnected).toBeVisible()
      expect(connection.probes()).toBe(before + 2)
    } finally {
      release.resolve()
    }
  })
}

test("Loginom connection skips hidden polls while recovery awaits confirmation", async ({ page }) => {
  const { status, onRpc } = loginomSettingsFixture()
  const savedAccount = { ...status, hasPassword: false, state: "recoverable-error", failed: true } satisfies typeof status
  const awaitingRecovery = { ...savedAccount, revision: status.revision + 1, recoveryPending: true, recoveryToken: "fixture-recovery" }
  let saved = false
  let statusReads = 0

  const connection = await openLoginomConnection(page, {
    reachable: false,
    onRpc(request) {
      if (request.rpcID !== "loginom.connection") return

      if (request.method === "status") {
        statusReads += 1

        return { output: { ok: true, value: saved ? awaitingRecovery : savedAccount } }
      }

      if (request.method === "save") {
        saved = true

        return { output: { ok: true, value: awaitingRecovery } }
      }

      return onRpc(request)
    },
  })

  await connection.chip.click()
  await page.getByRole("button", { name: "Подключить", exact: true }).click()
  await connection.chip.click()
  await expect(page.getByRole("button", { name: "Завершить восстановление", exact: true })).toBeEnabled()
  await connection.setHidden(true)
  const before = statusReads

  for (const elapsed of [3_100, 3_100]) {
    const snapshot = page.waitForResponse((response) =>
      response.request().method() === "POST" && /\/loginom\.package-state\/snapshot(?:\?|$)/.test(response.url()),
    )

    await page.clock.fastForward(elapsed)
    await snapshot
  }

  expect(statusReads).toBe(before)

  const refresh = page.waitForResponse((response) =>
    response.request().method() === "POST" && /\/loginom\.connection\/status(?:\?|$)/.test(response.url()),
  )

  await connection.setHidden(false)
  await refresh
})

for (const response of ["ready", "starting"] as const) {
  test(`Loginom package picker lists packages after recovery reports ${response}`, async ({ page }) => {
    const { status } = loginomSettingsFixture()
    const calls: string[] = []
    let acknowledged = false
    let ready = false

    const { editor, push, directory: location } = await openDraft(page, {
      name: "Loginom picker recovery",
      seed: { locale: "ru", storage: { "opencode.e2e.loginom-composer": "1" } },
      plugins: [loginomProductPlugin],
      onRpc: ({ rpcID, method, body }) => {
        if (rpcID === "loginom.connection") {
          if (method === "probe") return { output: { reachable: true } }

          if (method === "recover") {
            expect(body).toEqual({ input: { revision: status.revision, token: "picker-recovery" } })
            calls.push(method)
            acknowledged = true
            ready = response === "ready"
          } else if (method !== "status") return

          return { output: { ok: true, value: {
            ...status,
            state: !acknowledged ? "recoverable-error" : ready ? "ready" : "starting",
            failed: !acknowledged,
            recoveryPending: !acknowledged,
            ...(!acknowledged && { recoveryToken: "picker-recovery" }),
          } } }
        }

        if (rpcID === "loginom.packages" && method === "list") {
          expect(body).toMatchObject({ input: { generation: status.generation } })

          // The other folders follow in the background.
          if (calls.at(-1) !== method) calls.push(method)

          return { output: { folder: status.folder, slow: false, entries: [
            { kind: "package", name: "Выручка.lgp", path: `${status.folder}/Выручка.lgp`, modifiedAt: "2026-11-25T12:00:00Z", sizeBytes: 64 },
          ] } }
        }
      },
    })

    await editor.fill("Продолжи с пакетом")
    await page.locator('[data-action="composer-attach"], [data-action="composer-attach-file"]').filter({ visible: true }).click()
    await page.getByRole("menuitem", { name: "Пакет из Loginom", exact: true }).click()
    const picker = page.getByRole("dialog", { name: "Пакет из Loginom" })
    const card = picker.getByRole("region", { name: "Подключиться к Loginom" })
    await card.getByRole("button", { name: "Завершить восстановление" }).click()
    expect(calls).toEqual([])
    await page.getByRole("dialog", { name: "Завершить восстановление" })
      .getByRole("button", { name: "Завершить восстановление" }).click()

    if (response === "starting") {
      await expect(card.getByRole("status")).toHaveText("Применяем подключение…")
      expect(calls).toEqual(["recover"])
      ready = true
      await push([{
        id: "evt_loginom_picker_ready", created: 1, type: "rpc.loginom.connection.ready",
        location: { directory: location }, data: { revision: status.revision, generation: status.generation },
      }])
    }

    await expect.poll(() => calls).toEqual(["recover", "list"])
    await expect(card).toHaveCount(0)
    await picker.getByRole("option", { name: /Выручка/ }).click()
    await expect(picker).toHaveCount(0)
    await expect(page.getByText("Выручка.lgp", { exact: true })).toBeVisible()
    await expect(editor).toHaveText("Продолжи с пакетом")
  })
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`Loginom status follows a conversation on the second server at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    const local = { id: "ses_loginom_local", title: "Local Loginom conversation" }
    const remote = session({ id: "ses_loginom_remote", title: "Remote conversation", directory: "/remote/loginom" })
    const { status, onRpc } = loginomSettingsFixture()
    await mockRemoteServer(page, {
      directory: "/remote/loginom",
      sessions: [remote],
      provider: provider({ id: "remote-test", name: "Remote test model" }),
    })

    const { editor } = await openSession(page, {
      name: "Loginom local server",
      sessions: [local],
      plugins: [loginomProductPlugin],
      seed: {
        tabs: [local.id, { session: remote.id, server: REMOTE_SERVER }],
        storage: { "opencode.e2e.loginom-composer": "1" },
      },
      onRpc,
    })

    const chip = page.getByRole("button", { name: "Loginom connection", exact: true })
    const controls = page.locator('[data-slot="composer-controls"]')
    const composerChip = controls.getByRole("button", { name: "Loginom connection", exact: true })

    const tab = async (href: string) => {
      if (viewport.width === 390) await page.locator('[data-slot="mobile-tabs-trigger"]').click()

      await page.locator(`[data-titlebar-tab-link][href="${href}"]`).filter({ visible: true }).click()
      await expectPath(page, href)
      await expect(page.locator('[data-slot="mobile-tabs-drawer"]')).toBeHidden()
    }

    await expect(composerChip).toBeVisible()
    await tab(sessionHref(remote.id, REMOTE_SERVER))
    await expect(editor).toBeEditable()
    await expect(controls.locator('[data-action="composer-model"]')).toContainText("Remote test model")
    await expect(chip).toHaveCount(1)
    await expect(chip).toBeVisible()
    await expect(composerChip).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath(`loginom-second-server-${viewport.width}.png`), animations: "disabled" })
    await chip.click()
    const details = page.getByRole("dialog", { name: "Loginom", exact: true })
    await expect(details.getByText(status.url, { exact: true })).toBeVisible()
    await expect(details.getByText(status.username, { exact: true })).toBeVisible()
    await page.keyboard.press("Escape")
    await tab(sessionHref(local.id))
    await expect(composerChip).toBeVisible()
    await expect(chip).toHaveCount(1)
  })
}

test("network settings show sanitized proxy details and save only an available port", async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 1040 })
  const screen = await openNetworkSettings(page, { proxy: "explicit" })
  await screen.getByRole("tab", { name: "Сеть", exact: true }).press("Enter")
  const panel = screen.getByRole("tabpanel")
  await expect(panel.getByRole("radio")).toHaveCount(0)
  await openNetworkDetails(panel)
  await expect(panel.getByText("Обновления", { exact: true })).toBeVisible()
  await expect(panel.getByText("Проверка обновлений недоступна.", { exact: true })).toBeVisible()
  await expect(panel.getByText("Каталог", { exact: true })).toHaveCount(0)
  await expect(panel.getByText("Задан явно · переменные окружения")).toBeVisible()
  await expect(panel.getByText("proxy.example:8080", { exact: true })).toBeVisible()
  await expect(panel.getByText(/sample-user|sample-pass|@proxy\.example/)).toHaveCount(0)

  const port = panel.getByRole("textbox", { name: "Новый порт" })
  const save = panel.getByRole("button", { name: "Сохранить", exact: true })
  await port.fill("32768")
  await save.click()
  await expect(panel.getByRole("alert")).toHaveText("Введите целое число от 1 до 32767.")
  await port.fill("28289")
  await save.click()
  await expect(panel.getByRole("alert")).toHaveText("Этот порт уже занят. Выберите другой порт.")
  await expect(panel.getByText("Текущий порт — 28288")).toBeVisible()
  await port.fill("28291")
  await save.click()
  await expect(
    panel.getByText("Порт 28291 сохранён. Служба начнёт использовать его после перезапуска приложения.", { exact: true }),
  ).toBeVisible()
  await expect(panel.getByText("Текущий порт — 28288")).toBeVisible()

  await screen.getByRole("tab", { name: /^(Предпочтения|Общие)$/ }).press("Enter")
  await screen.getByRole("tab", { name: "Сеть", exact: true }).press("Enter")
  await openNetworkDetails(panel)
  await expect(port).toHaveValue("28291")
  await page.screenshot({ path: info.outputPath("network-1280.png"), animations: "disabled" })
})

test("network settings fit a 390 px window and show the default port fallback", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 1000 })
  const screen = await openNetworkSettings(page, { proxy: "system", fallback: true })
  await screen.getByRole("button", { name: /^(Предпочтения|Общие)$/ }).click()
  await page
    .getByRole("group", { name: "Работа", exact: true })
    .getByRole("menuitemradio", { name: "Сеть", exact: true })
    .click()
  await expect(screen.getByText("Системный · настройки Windows")).toBeVisible()
  await expect(screen.getByText("Текущий порт — 28288")).toBeVisible()
  const status = screen.getByText("Сохранённый порт 28289 недоступен. Служба использует порт по умолчанию 28288.")
  await expect(status).toBeVisible()
  expect(await status.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(12)
  const panel = screen.getByRole("tabpanel")
  await expect
    .poll(() =>
      panel.evaluate((element) =>
        Math.max(element.scrollWidth - element.clientWidth, document.documentElement.scrollWidth - window.innerWidth),
      ),
    )
    .toBe(0)
  await expect(screen.getByRole("textbox", { name: "Новый порт" })).toBeInViewport()
  await page.screenshot({ path: info.outputPath("network-390.png"), animations: "disabled" })
})

test("network settings use the canonical service connection in the web app", async ({ page }) => {
  const screen = await openNetworkSettings(page, { proxy: "direct", web: true })
  await openSettingsSection(screen, "Сеть", "Enter")
  await openNetworkDetails(screen.getByRole("tabpanel"))
  await expect(screen.getByText("Без прокси · прямое подключение")).toBeVisible()
  await expect(screen.getByText("Текущий порт — 28288")).toBeVisible()
})

test("the closed contour says that the configured proxy is not used", async ({ page }) => {
  const network: Network = { ...closedNetwork, mode: "closed", saved: "closed" }
  const screen = await openNetworkSettings(page, { proxy: "explicit", network })
  await screen.getByRole("tab", { name: "Сеть", exact: true }).press("Enter")
  const panel = screen.getByRole("tabpanel")
  await openNetworkDetails(panel)
  await expect(panel.locator('[data-action="network-proxy"]')).toContainText("Не используется в закрытом контуре")
  const system = panel.locator('[data-action="settings-system-proxy"]')
  await expect(system).toContainText("Не используется в закрытом контуре")
  await expect(system.getByRole("switch")).toBeDisabled()
  await expect(panel.getByText("proxy.example:8080", { exact: true })).toHaveCount(0)
})

test("network settings show the configured proxy address and report a full bypass", async ({ page }) => {
  const screen = await openNetworkSettings(page, { proxy: "bypassed" })
  await openSettingsSection(screen, "Сеть", "Enter")
  const panel = screen.getByRole("tabpanel")
  await openNetworkDetails(panel)
  await expect(panel.getByText("Прямое подключение · заданный прокси обходится (NO_PROXY=*)")).toBeVisible()
  await expect(panel.getByText("proxy.example:8080", { exact: true })).toBeVisible()
  await expect(panel.getByText(/sample-user|sample-pass|@proxy\.example/)).toHaveCount(0)
})

test("network settings confirm a saved port using status after the save request times out", async ({ page }) => {
  const stall = Promise.withResolvers<void>()

  try {
    const screen = await openNetworkSettings(page, { proxy: "direct", stallSave: stall.promise })
    await openSettingsSection(screen, "Сеть", "Enter")
    await openNetworkDetails(screen.getByRole("tabpanel"))
    const port = screen.getByRole("textbox", { name: "Новый порт" })
    const save = screen.getByRole("button", { name: "Сохранить", exact: true })
    await port.fill("28290")
    await save.click()
    await expect(save).toBeDisabled()
    await expect(
      screen.getByText("Порт 28290 сохранён. Служба начнёт использовать его после перезапуска приложения.", { exact: true }),
    ).toBeVisible({
      timeout: 18_000,
    })
    await expect(screen.getByRole("alert")).toHaveCount(0)
    await expect(port).toBeEnabled()
    await expect(port).toHaveValue("28290")
    await expect(save).toBeDisabled()
  } finally {
    stall.resolve()
  }
})

const closedNetwork = {
  mode: "online",
  saved: "online",
  allowed: ["https://loginom.example", "http://model.example:8000"],
  managed: false,
  policyFile: "/etc/loginom-ai-agent/policy.json",
} satisfies Network

const companyConnections = {
  loginom: {
    address: "http://loginom.example/app/",
    stand: false,
    contour: "stays",
    administrator: false,
    signedIn: true,
  },
  models: [
    {
      providerID: "own",
      name: "qwen3-32b",
      address: "http://model.example:8000/v1",
      local: false,
      contour: "stays",
      administrator: false,
    },
    {
      providerID: "local",
      name: "llama-4",
      address: "http://127.0.0.1:1234/v1",
      local: true,
      contour: "stays",
      administrator: false,
    },
    { providerID: "openai", name: "OpenAI", local: false, contour: "leaves", administrator: false },
  ],
} satisfies NetworkConnections

const internetConnections = {
  loginom: { ...companyConnections.loginom, address: "https://app.loginom.ai/", stand: true, contour: "leaves" },
  models: companyConnections.models.slice(2),
} satisfies NetworkConnections

const noSideways = (panel: Locator) =>
  expect
    .poll(() =>
      panel.evaluate((element) =>
        Math.max(element.scrollWidth - element.clientWidth, document.documentElement.scrollWidth - window.innerWidth),
      ),
    )
    .toBe(0)

for (const width of [1440, 390]) {
  test(`the network page lists what is allowed only in the closed network, which closes and opens at once (${width}px)`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1100 })

    const screen = await openNetworkSettings(page, {
      proxy: "direct",
      network: closedNetwork,
      connections: companyConnections,
      lock: "done",
    })

    await openSettingsSection(screen, "Сеть", "Enter")
    const panel = screen.getByRole("tabpanel")
    const online = panel.getByRole("radio", { name: /^Интернет/ })
    const closed = panel.getByRole("radio", { name: /^Закрытый контур/ })
    await expect(online).toBeChecked()
    // Nothing is limited on the Internet, so there is nothing to list; «Loginom» and «Провайдеры» hold the connections.
    await expect(panel.getByRole("button", { name: "Настроить…", exact: true })).toBeEnabled()
    const allowed = panel.getByRole("heading", { name: "Разрешено в закрытом контуре", exact: true })
    await expect(allowed).toHaveCount(0)
    await expect(panel.getByText("qwen3-32b", { exact: true })).toHaveCount(0)
    await noSideways(panel)
    await page.screenshot({ path: info.outputPath(`network-page-online-${width}.png`), animations: "disabled" })

    // Loginom and two models stay, so there is nothing to warn about.
    await panel.getByText("Закрытый контур", { exact: true }).click()
    await expect(closed).toBeChecked()
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(allowed).toBeVisible()
    await expect(panel.getByText("Работает", { exact: true })).toHaveCount(1)
    // A saved model has not been asked, so the page does not claim that it works.
    await expect(panel.getByText("Подключена", { exact: true })).toHaveCount(2)
    await expect(panel.getByText("http://model.example:8000/v1", { exact: true })).toBeVisible()
    await expect(panel.getByText("Этот компьютер", { exact: true })).toBeVisible()
    await expect(panel.getByText("Отключено закрытым контуром: OpenAI.", { exact: true })).toBeVisible()
    await expect(panel.getByText("Выключено всё остальное: облачные модели, сайты, терминал, обновления.", { exact: true })).toBeVisible()
    // Nothing is missing, so nothing asks to be pressed.
    await expect(panel.getByRole("button", { name: /Изменить|Подключить|Войти|Указать/ })).toHaveCount(0)
    await noSideways(panel)
    await page.screenshot({ path: info.outputPath(`network-page-closed-${width}.png`), animations: "disabled" })

    // The app started on the Internet, so it goes back there without a restart.
    await panel.getByText("Интернет", { exact: true }).click()
    await expect(online).toBeChecked()
    await expect(allowed).toHaveCount(0)
    await expect(panel.getByText(/Сеть пока закрыта/)).toHaveCount(0)
  })

  test(`an app that started in the closed network opens it after a restart (${width}px)`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1100 })

    const screen = await openNetworkSettings(page, {
      proxy: "direct",
      network: { ...closedNetwork, mode: "closed", saved: "closed" },
      connections: companyConnections,
      lock: "done",
    })

    await openSettingsSection(screen, "Сеть", "Enter")
    const panel = screen.getByRole("tabpanel")
    await expect(panel.getByRole("radio", { name: /^Закрытый контур/ })).toBeChecked()
    await expect(panel.getByRole("button", { name: "Перезапустить", exact: true })).toHaveCount(0)
    await panel.getByText("Интернет", { exact: true }).click()
    await expect(panel.getByRole("radio", { name: /^Интернет/ })).toBeChecked()
    await expect(panel.getByText("Сеть пока закрыта. «Интернет» включится после перезапуска приложения.")).toBeVisible()
    await expect(panel.getByText("Отключено закрытым контуром: OpenAI.", { exact: true })).toBeVisible()
    await noSideways(panel)
    await page.screenshot({ path: info.outputPath(`network-page-restart-${width}.png`), animations: "disabled" })
    await panel.getByRole("button", { name: "Перезапустить", exact: true }).click()
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.restarted)).toBe("true")
  })

  test(`closing the network says first what the agent loses (${width}px)`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1100 })

    const screen = await openNetworkSettings(page, {
      proxy: "direct",
      network: closedNetwork,
      connections: internetConnections,
      activeSession: true,
    })

    await openSettingsSection(screen, "Сеть", "Enter")
    const panel = screen.getByRole("tabpanel")
    const online = panel.getByRole("radio", { name: /^Интернет/ })
    await expect(online).toBeChecked()
    await online.focus()
    await page.keyboard.press("ArrowDown")
    const warning = page.getByRole("dialog", { name: "В закрытом контуре агент не сможет работать", exact: true })
    await expect(warning.getByRole("listitem")).toHaveText([/Loginom.*app\.loginom\.ai.*Отключится/, /OpenAI.*Облачная модель.*Отключится/])
    // One window tells both: the running conversation is in it, too.
    await expect(warning).toContainText("Агент сейчас работает.")
    await expect(warning).toContainText("Вернуть «Интернет» можно на этой же странице.")
    await expect(warning.getByRole("button", { name: "Указать адреса", exact: true })).toBeFocused()
    await page.screenshot({ path: info.outputPath(`network-page-warning-${width}.png`), animations: "disabled" })
    await page.keyboard.press("Escape")
    await expect(warning).toHaveCount(0)
    await expect(online).toBeChecked()

    await panel.getByText("Закрытый контур", { exact: true }).click()
    await warning.getByRole("button", { name: "Всё равно включить", exact: true }).click()
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(panel.getByRole("radio", { name: /^Закрытый контур/ })).toBeChecked()
    // Both are missing now, and each row has the one button that helps.
    await expect(panel.getByRole("button", { name: "Указать адрес", exact: true })).toBeVisible()
    await expect(panel.getByText("Агент не ответит, пока нет модели.", { exact: true })).toBeVisible()
    await expect(panel.getByText("Отключено закрытым контуром: OpenAI.", { exact: true })).toBeVisible()
    await page.screenshot({ path: info.outputPath(`network-page-empty-${width}.png`), animations: "disabled" })
    await panel.getByRole("button", { name: "Подключить", exact: true }).click()
    await expect(page.getByRole("dialog").getByRole("textbox", { name: "Адрес", exact: true })).toBeVisible()
    await page.keyboard.press("Escape")
    await panel.getByRole("button", { name: "Указать адрес", exact: true }).click()
    await expect(screen.getByRole("tab", { name: "Loginom", exact: true, includeHidden: true })).toHaveAttribute("aria-selected", "true")
  })

  test(`the administrator's network leaves the employee only the sign-in, and its broken file names the path (${width}px)`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1100 })
    let network: Network = { ...closedNetwork, mode: "closed", saved: "closed", managed: true }

    let connections: NetworkConnections = {
      loginom: { ...companyConnections.loginom, administrator: true, signedIn: false },
      models: [{ ...companyConnections.models[0], administrator: true, withoutKey: true }],
      administrator: {
        loginom: "http://loginom.example/app/",
        models: [{ address: "http://model.example:8000/v1", ids: ["qwen3-32b"] }],
        allowed: ["https://extra.example"],
      },
    }

    const screen = await openNetworkSettings(page, {
      proxy: "direct",
      network,
      onStatus: () => network,
      connections: () => connections,
      lock: "done",
    })

    await openSettingsSection(screen, "Сеть", "Enter")
    const panel = screen.getByRole("tabpanel")
    await expect(panel.getByText("Закрытый контур настроил администратор этого компьютера. Менять режим и адреса нельзя.")).toBeVisible()
    await expect(panel.getByRole("radio")).toHaveCount(0)
    await expect(panel.getByText("Осталось войти", { exact: true })).toBeVisible()
    await expect(panel.getByRole("button", { name: "Войти", exact: true })).toBeVisible()
    await expect(panel.getByRole("button", { name: "Ввести ключ", exact: true })).toBeVisible()
    await expect(panel.getByRole("button", { name: /Подключить/ })).toHaveCount(0)
    await expect(panel.getByText("Администратор разрешил ещё: https://extra.example.", { exact: true })).toBeVisible()
    await expect(panel.getByText("Нужен другой адрес? Обратитесь к администратору.", { exact: true })).toBeVisible()
    await noSideways(panel)
    await page.screenshot({ path: info.outputPath(`network-page-managed-${width}.png`), animations: "disabled" })

    network = { ...network, allowed: [], issue: { file: network.policyFile, reason: "allowed" } }
    connections = {
      loginom: { ...companyConnections.loginom, contour: "leaves" },
      models: companyConnections.models.map((model) => ({ ...model, contour: model.local ? "stays" : "leaves" })),
    }
    const alert = panel.getByRole("alert")
    await expect(alert).toContainText(network.policyFile)
    await expect(alert).toContainText("Настройка администратора повреждена, сеть закрыта.")
    await expect(alert).toContainText("Покажите это сообщение администратору: исправить файл может только он.")
    // Nothing is allowed until the file is repaired, so there is no list.
    await expect(panel.getByRole("heading", { name: "Разрешено в закрытом контуре", exact: true })).toHaveCount(0)
    expect(await alert.evaluate((element) => getComputedStyle(element).color)).not.toBe(
      await panel.getByText("Для администратора", { exact: true }).evaluate((element) => getComputedStyle(element).color),
    )
    await page.screenshot({ path: info.outputPath(`network-page-broken-${width}.png`), animations: "disabled" })
  })
}

test("the administrator can keep the computer on the Internet, and then nothing says that it will turn off", async ({ page }) => {
  const screen = await openNetworkSettings(page, {
    proxy: "direct",
    network: { ...closedNetwork, managed: true },
    connections: internetConnections,
  })

  await openSettingsSection(screen, "Сеть", "Enter")
  const panel = screen.getByRole("tabpanel")
  await expect(panel.getByText("Режим «Интернет» закрепил администратор этого компьютера. Менять режим и адреса нельзя.")).toBeVisible()
  await expect(panel.getByRole("radio")).toHaveCount(0)
  await expect(panel.getByRole("heading", { name: "Разрешено в закрытом контуре", exact: true })).toHaveCount(0)
})

test("the closing window leads to the form that is missing", async ({ page }) => {
  let connections: NetworkConnections = internetConnections

  const screen = await openNetworkSettings(page, {
    proxy: "direct",
    network: closedNetwork,
    connections: () => connections,
  })

  const panel = screen.getByRole("tabpanel")
  const connect = page.getByRole("dialog").getByRole("button", { name: "Указать адреса", exact: true })
  await openSettingsSection(screen, "Сеть", "Enter")
  await panel.getByText("Закрытый контур", { exact: true }).click()
  await connect.click()
  await expect(screen.getByRole("tab", { name: "Loginom", exact: true })).toHaveAttribute("aria-selected", "true")

  connections = { ...companyConnections, models: internetConnections.models }
  await openSettingsSection(screen, "Сеть", "Enter")
  await panel.getByText("Закрытый контур", { exact: true }).click()
  await expect(page.getByRole("dialog").getByRole("listitem")).toHaveText([/OpenAI/])
  await connect.click()
  const address = page.getByRole("dialog").getByRole("textbox", { name: "Адрес", exact: true })
  await expect(address).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(address).toHaveCount(0)
})

for (const query of ["закрытый контур", "адреса", "разрешённые адреса", "интернет"]) {
  test(`settings search finds the network page by «${query}»`, async ({ page }) => {
    const screen = await openNetworkSettings(page, { proxy: "direct", network: closedNetwork })
    await screen.locator(".settings-search input").fill(query)
    await expect(screen.getByText("Режим сети", { exact: true })).toBeVisible()
  })
}

test("the network page waits for a service that is still loading its folder", async ({ page }) => {
  const screen = await openNetworkSettings(page, {
    proxy: "direct",
    network: { ...closedNetwork, mode: "closed", saved: "closed" },
    connections: companyConnections,
    loading: 3,
  })

  await openSettingsSection(screen, "Сеть", "Enter")
  const panel = screen.getByRole("tabpanel")
  await expect(panel.getByRole("radio", { name: /^Интернет/ })).toBeVisible()
  await expect(panel.getByText("qwen3-32b", { exact: true })).toBeVisible()
  await expect(panel.getByRole("button", { name: "Повторить", exact: true })).toHaveCount(0)
})

test("a service that does not name its connections leaves the mode usable and says so", async ({ page }) => {
  const screen = await openNetworkSettings(page, { proxy: "direct", network: closedNetwork })
  await openSettingsSection(screen, "Сеть", "Enter")
  const panel = screen.getByRole("tabpanel")
  await panel.getByText("Закрытый контур", { exact: true }).click()
  await expect(panel.getByRole("radio", { name: /^Закрытый контур/ })).toBeChecked()
  await expect(panel.getByText("Не удалось узнать, к чему подключён агент. Проверяем снова…", { exact: true })).toBeVisible()
})

test("an open network page follows the administrator's file and the connections", async ({ page }) => {
  let network: Network = { ...closedNetwork, mode: "closed", saved: "closed" }
  let connections: NetworkConnections = companyConnections

  const screen = await openNetworkSettings(page, {
    proxy: "direct",
    network,
    onStatus: () => network,
    connections: () => connections,
  })

  await openSettingsSection(screen, "Сеть", "Enter")
  const panel = screen.getByRole("tabpanel")
  await openNetworkDetails(panel)
  await panel.getByRole("textbox").fill("28290")
  await expect(panel.getByText("llama-4", { exact: true })).toBeVisible()
  connections = { ...companyConnections, models: companyConnections.models.slice(0, 1) }
  await expect(panel.getByText("llama-4", { exact: true })).toHaveCount(0)
  network = { ...closedNetwork, mode: "closed", saved: "closed", managed: true }
  await expect(panel.getByText(/^Закрытый контур настроил администратор/)).toBeVisible()
  await expect(panel.getByRole("textbox")).toHaveValue("28290")
})

test("closing the network under a running agent asks first", async ({ page }) => {
  const screen = await openNetworkSettings(page, {
    proxy: "direct",
    network: closedNetwork,
    connections: companyConnections,
    activeSession: true,
  })

  await openSettingsSection(screen, "Сеть", "Enter")
  const panel = screen.getByRole("tabpanel")
  const online = panel.getByRole("radio", { name: /^Интернет/ })
  const closed = panel.getByRole("radio", { name: /^Закрытый контур/ })
  const question = page.getByRole("dialog", { name: "Включить «Закрытый контур»?", exact: true })
  await panel.getByText("Закрытый контур", { exact: true }).click()
  await expect(question).toContainText("Агент сейчас работает.")
  await page.keyboard.press("Escape")
  await expect(question).toHaveCount(0)
  await expect(online).toBeChecked()
  await panel.getByText("Закрытый контур", { exact: true }).click()
  await question.getByRole("button", { name: "Включить", exact: true }).click()
  await expect(closed).toBeChecked()
})

test("the Loginom form names the administrator's addresses when it refuses another", async ({ page }) => {
  const fixture = loginomSettingsFixture("addressNotAllowed")
  fixture.status.allowedAddresses = closedNetwork.allowed
  const form = await openLoginomSettings(page, fixture.onRpc)
  await form.getByRole("textbox", { name: "Address", exact: true }).fill("https://other.example/app/")
  await form.getByLabel("Password", { exact: true }).fill(loginomPassword)
  await form.getByRole("button", { name: "Save", exact: true }).click()
  await expect(form).toContainText(
    "The closed network does not let the app reach https://other.example. Allowed: https://loginom.example, http://model.example:8000. Only an administrator can change the list.",
  )
  expect(fixture.saves).toEqual([])
})

test("opening settings from a conversation focuses its first field", async ({ page }) => {
  await openSession(page, { name: "Settings from conversation" })
  await page.keyboard.press("Control+,")
  const settings = page.getByTestId("settings-screen")
  const layout = settings.getByRole("group", { name: "Interface layout" })
  await expect(layout.getByRole("radio", { checked: true })).toBeFocused()
})

test("Escape clears a section search and closes each settings tab when there is no query", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.route("https://api.github.com/**", (route) => route.fulfill({ json: [] }))
  const { session } = await openSession(page, { name: "Settings shortcut session" })
  const settings = page.getByTestId("settings-screen")
  const tabs = settings.locator(".settings-nav-groups").getByRole("tab")

  await page.keyboard.press("Control+,")
  await expect(settings.getByRole("tab", { name: "Diagnostics", exact: true })).toBeVisible()
  const tabNames = (await tabs.allTextContents()).map((name) => name.trim())

  for (const name of tabNames) {
    await test.step(name, async () => {
      await tabs.and(settings.getByRole("tab", { name, exact: true })).click()
      const panel = settings.getByRole("tabpanel", { name, exact: true })
      await expect(panel).toBeVisible()

      if (name === "Models" || name === "Shortcuts") {
        const search = panel.getByRole("searchbox", { name: name === "Models" ? "Search models" : "Search shortcuts" })
        await search.fill("missing")
        await page.keyboard.press("Escape")
        await expect(search).toHaveValue("")
        await expect(search).toBeFocused()
      }

      await page.keyboard.press("Escape")
      await expect(settings).toBeHidden()

      if (name === "Models") await page.screenshot({ path: testInfo.outputPath("models-after-empty-escape.png") })

      await expect(page.getByRole("heading", { name: session.title, exact: true })).toBeVisible()
      await page.keyboard.press("Control+,")
    })
  }
})

test("Escape closes Models from its empty search at narrow widths", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.setViewportSize({ width: 390, height: 844 })
  await openSession(page, { name: "Settings shortcut session" })
  await page.keyboard.press("Control+,")
  const settings = page.getByTestId("settings-screen")
  await settings.getByRole("button", { name: "General", exact: true }).click()
  await page.getByRole("menuitemradio", { name: "Models", exact: true }).click()
  const search = settings.getByRole("searchbox", { name: "Search models", exact: true })
  await expect(search).toHaveValue("")
  await search.press("Escape")
  await expect(settings).toBeHidden()
  await page.screenshot({ path: testInfo.outputPath("models-narrow-after-empty-escape.png") })
})

test("profile instructions retain an unsaved draft after a failed save and enforce the UTF-8 limit", async ({ page }, testInfo) => {
  const draft = "Новые инструкции"
  const serviceDirectory = "/service"
  let saved = "Исходные инструкции"
  let rejectRead = true
  let reject = true
  await mockWorkspace(page, {
    name: "Profile instructions",
    directory: serviceDirectory,
    sessions: [],
    seed: { locale: "ru" },
    onRpc: ({ rpcID, method, body, directory }) => {
      if (rpcID !== "loginom.instructions") return
      expect(directory).toBe(serviceDirectory)

      if (method === "read") return rejectRead ? { unavailable: true } : { output: { text: saved } }

      if (method !== "save") return
      expect(body).toEqual({ input: { text: draft } })

      if (reject) return { unavailable: true }
      saved = draft

      return { output: { text: saved } }
    },
  })
  const loading = await holdRoute(page, (url) => url.pathname === "/api/rpc/loginom.instructions/read", { method: "POST" })
  await page.goto("/settings")
  const settings = page.getByTestId("settings-screen")
  await openSettingsSection(settings, "Инструкции")

  try {
    await expect(settings.getByRole("status", { name: "", exact: true }).filter({ hasText: "Загружаем инструкции…" })).toBeVisible()
  } finally {
    loading.release()
  }

  await expect(settings.getByRole("alert").filter({ hasText: "Не удалось загрузить инструкции." })).toBeVisible()
  rejectRead = false
  await settings.getByRole("button", { name: "Повторить", exact: true }).click()
  const text = settings.getByRole("textbox", { name: "Инструкции", exact: true })
  const save = settings.getByRole("button", { name: "Сохранить", exact: true })
  const unsaved = settings.getByText("Не сохранено", { exact: true })
  await expect(text).toHaveValue(saved)
  await expect(save).toBeDisabled()
  await text.fill("я".repeat(8192) + "a")
  await expect(settings.getByText("16385 / 16384 байт (UTF-8)", { exact: false })).toBeVisible()
  await expect(settings.getByText("Чтобы сохранить инструкции, сократите их до 16 КиБ.")).toBeVisible()
  await expect(save).toBeDisabled()

  await text.fill(draft)
  await expect(unsaved).toBeVisible()
  await save.click()
  const failure = settings.getByRole("alert").filter({ hasText: "Не удалось сохранить инструкции" })
  await expect(failure).toBeVisible()
  await expect(text).toHaveValue(draft)
  await expect(unsaved).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath("instructions-desktop.png") })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(save).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath("instructions-narrow.png") })

  reject = false
  await save.click()
  await expect(failure).toBeHidden()
  await expect(unsaved).toBeHidden()
  await expect(save).toBeDisabled()
  await page.reload()
  await expect(text).toHaveValue(draft)
})

// One project with 12 worktrees, each with one session, and a configured zsh shell.
function open(page: Page, input: Partial<WorkspaceInput> = {}) {
  return openSettings(page, {
    name: "Settings demo",
    directory,
    project: { icon: { color: "orange", override }, commands: { start: "echo setup" }, sandboxes },
    provider: NO_PROVIDER,
    configEntries: [
      { type: "document", path: "/home/test/.config/opencode/loginom-ai-agent.jsonc", info: { shell: "/bin/zsh" } },
      { type: "directory", path: "/home/test/.config/opencode" },
    ],
    shells: [
      { path: "/bin/zsh", name: "zsh", acceptable: true },
      { path: "/bin/bash", name: "bash", acceptable: true },
    ],
    sessions: sandboxes.map((item, index) => ({
      id: `ses_settings_${index + 1}`,
      title: `Workspace ${index + 1} session`,
      directory: item,
    })),
    ...input,
    seed: { tabs: [], ...input.seed },
  })
}

const loginomPassword = "fixture-wrong-password"

test("Loginom saves a new account after a slow check and ignores the superseded Save", async ({ page }) => {
  const fixture = loginomSettingsFixture()
  await page.clock.install()

  const form = await openLoginomSettings(page, (request) => {
    const reply = fixture.onRpc?.(request)

    if (request.rpcID !== "loginom.connection" || request.method !== "save") return reply

    return {
      output: {
        ok: true,
        value: { ...fixture.status, revision: 8, generation: 5, username: "reviewer", folder: "/reviewer", hasPassword: false },
      },
    }
  })

  await expect(form.getByText("Connected as analyst · folder /analyst", { exact: true })).toBeVisible()
  const checkPath = /\/api\/rpc\/loginom\.connection\/check(?:\?|$)/
  const held = await holdRoute(page, checkPath, { method: "POST" })

  try {
    const save = form.getByRole("button", { name: "Save", exact: true })
    await form.getByText("No password required", { exact: true }).click()
    await save.click()
    const previous = await held.arrived
    const canceled = page.waitForEvent("requestfailed", { predicate: (request) => request === previous })
    await form.getByRole("textbox", { name: "Username", exact: true }).fill("reviewer")
    await canceled
    await expect(form.getByRole("alert")).toHaveCount(0)

    const replacement = page.waitForRequest((request) => request.method() === "POST" && checkPath.test(request.url()))
    await save.click()
    await replacement
    await page.clock.fastForward(61_000)
    await expect(form.getByRole("button", { name: "Saving…", exact: true })).toBeDisabled()
  } finally {
    held.release()
  }

  await expect(form.getByText("Connected as reviewer · folder /reviewer", { exact: true })).toBeVisible()
  await expect(form.getByRole("alert")).toHaveCount(0)
  expect(fixture.checks).toContainEqual({
    input: { revision: 7, url: loginomAddress, username: "reviewer", password: { operation: "empty" } },
  })
  expect(fixture.saves).toEqual([{ input: { revision: 7, validationId: "fixture-validation" } }])
})

test("Loginom settings recover from a cold Location, a slow Host and one dropped status request", async ({ page }) => {
  let registered = false
  let host: "handshake" | "catalog" | "ready" = "handshake"
  let earlyStatusCalls = 0
  const fixture = loginomSettingsFixture()

  await mockWorkspace(page, {
    name: "Loginom first start",
    directory,
    sessions: [],
    provider: NO_PROVIDER,
    seed: { locale: "ru" },
    plugins: () => (registered ? [loginomProductPlugin] : []),
    onRpc(request) {
      if (request.rpcID === "loginom.connection" && request.method === "probe") return fixture.onRpc?.(request)

      if (request.rpcID !== "loginom.connection" || request.method !== "status") return

      if (!registered) {
        earlyStatusCalls++

        return { unavailable: true }
      }

      if (host === "handshake") return { output: { ok: true, state: "starting" } }

      if (host === "catalog")
        return { output: { ok: true, value: { ...fixture.status, state: "starting" } } }

      return fixture.onRpc?.(request)
    },
  })

  await page.clock.install()
  await page.goto("/settings?tab=loginom")
  const settings = page.getByRole("tabpanel").filter({ has: page.getByRole("heading", { name: "Loginom", exact: true }) })
  const notice = settings.getByRole("status")
  await expect(notice).toHaveText("Запускаем службу…")
  expect(earlyStatusCalls).toBe(0)

  const now = await page.evaluate(() => Date.now())
  await page.clock.pauseAt(now + 1_000)
  await page.clock.fastForward(36_000)
  await page.clock.resume()

  const statusPath = "/api/rpc/loginom.connection/status"

  const nextStatus = () =>
    page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === statusPath,
    )

  const handshakeStatus = nextStatus()
  registered = true
  expect((await handshakeStatus).status()).toBe(200)
  await expect(notice).toHaveText("Запускаем службу…")

  const interrupted = page.waitForEvent("requestfailed", {
    predicate: (request) => new URL(request.url()).pathname === statusPath,
  })

  await page.route((url) => url.pathname === statusPath, (route) => route.abort("connectionreset"), { times: 1 })
  await interrupted
  await expect(notice).toHaveText("Запускаем службу…")

  const catalogStatus = nextStatus()
  host = "catalog"
  expect((await catalogStatus).status()).toBe(200)
  await expect(notice).toHaveText("Запускаем службу…")

  host = "ready"
  await expect(notice).toHaveText("Подключён как analyst · папка /analyst")
  await expect(settings.getByRole("textbox", { name: "Адрес" })).toHaveValue(loginomAddress)
})

for (const [issue, text, address] of [
  ["knowledgeAuthFailed", "The knowledge service rejected its access key.", loginomAddress],
  [
    "loginUnavailable",
    "The Loginom sign-in page is unavailable. Check the address and network.",
    "https://offline.example/app/",
  ],
  ["credentialsRejected", "Loginom rejected the sign-in. Check the username and password.", loginomAddress],
] as const) {
  test(`Loginom shows ${issue} without exposing credentials or saving`, async ({ page }) => {
    const fixture = loginomSettingsFixture(issue)
    const journal: string[] = []
    page.on("console", (message) => journal.push(message.text()))
    page.on("pageerror", (error) => journal.push(error.message))
    const form = await openLoginomSettings(page, fixture.onRpc)
    const connected = form.getByText("Connected as analyst · folder /analyst", { exact: true })
    await expect(connected).toBeVisible()
    await form.getByLabel("Address", { exact: true }).fill(address)
    await form.getByLabel("Password", { exact: true }).fill(loginomPassword)
    await form.getByRole("button", { name: "Save", exact: true }).click()
    await expect(form.getByText(text, { exact: true })).toBeVisible()
    await expect(form.getByRole("status")).toHaveText("Not saved.The agent keeps working as analyst.")
    expect(fixture.checks).toEqual([
      {
        input: {
          revision: 7,
          url: address,
          username: "analyst",
          password: { operation: "replace", value: loginomPassword },
        },
      },
    ])
    expect(fixture.saves).toEqual([])

    for (const secret of [loginomPassword, loginomDiagnosticKey]) {
      await expect(form).not.toContainText(secret)
      expect(journal.join("\n")).not.toContain(secret)
    }
  })
}

test("Loginom offers one button, Save, and saves a passwordless sign-in", async ({ page }) => {
  const fixture = loginomSettingsFixture()
  const form = await openLoginomSettings(page, fixture.onRpc)
  const status = form.getByRole("status")
  const save = form.getByRole("button", { name: "Save", exact: true })
  const password = form.getByLabel("Password", { exact: true })
  await expect(password).toHaveAttribute("placeholder", "Password saved")
  await expect(password).toHaveValue("")
  await expect(form.getByRole("button")).toHaveText(["Save"])
  await expect(save).toBeDisabled()
  await form.getByText("No password required", { exact: true }).click()
  await expect(form.getByRole("checkbox", { name: "No password required", exact: true })).toBeChecked()
  await expect(password).toBeDisabled()
  await save.click()
  await expect(status).toHaveText("Saved.Connected as analyst · folder /analyst")
  await expect(save).toBeDisabled()

  expect(fixture.checks).toEqual([
    { input: { revision: 7, url: loginomAddress, username: "analyst", password: { operation: "empty" } } },
  ])
  expect(fixture.saves).toEqual([{ input: { revision: 7, validationId: "fixture-validation" } }])
})

test("Loginom keeps changes left unsaved, and Stop and Discard return to them and to the saved connection", async ({
  page,
}) => {
  const fixture = loginomSettingsFixture()
  const form = await openLoginomSettings(page, fixture.onRpc)
  const status = form.getByRole("status")
  const username = form.getByRole("textbox", { name: "Username", exact: true })
  const password = form.getByLabel("Password", { exact: true })
  const button = (name: string) => form.getByRole("button", { name, exact: true })
  const unsaved = "Changes are not saved.The agent still works as analyst."
  await username.fill("reviewer")
  await password.fill("fixture-password")
  await expect(status).toHaveText(unsaved)

  await page.getByRole("tab", { name: "Network", exact: true }).click()
  await expect(form).toHaveCount(0)
  await page.getByRole("tab", { name: "Loginom", exact: true }).click()
  await expect(username).toHaveValue("reviewer")
  await expect(password).toHaveValue("fixture-password")
  await expect(status).toHaveText(unsaved)

  const held = await holdRoute(page, /\/api\/rpc\/loginom\.connection\/check(?:\?|$)/, { method: "POST" })

  try {
    await button("Save").click()
    await held.arrived
    await expect(status).toHaveText("Checking the sign-in as reviewer…")
    await button("Stop").click()
    await expect(status).toHaveText(unsaved)
    await expect(username).toHaveValue("reviewer")
  } finally {
    held.release()
  }

  await button("Discard changes").click()
  await expect(status).toHaveText("Connected as analyst · folder /analyst")
  await expect(username).toHaveValue("analyst")
  await expect(password).toHaveValue("")
  await expect(button("Save")).toBeDisabled()
  expect(fixture.saves).toEqual([])
})

test("a connection saved after its settings were left does not come back as unsaved changes", async ({ page }) => {
  const fixture = loginomSettingsFixture()
  const saved = { ...fixture.status, revision: 8, generation: 5, username: "reviewer", folder: "/reviewer" }
  let current = fixture.status

  const form = await openLoginomSettings(page, (request) => {
    if (request.rpcID !== "loginom.connection") return

    if (request.method === "save") current = saved

    if (request.method === "save" || request.method === "status") return { output: { ok: true, value: current } }

    return fixture.onRpc?.(request)
  })

  await form.getByRole("textbox", { name: "Username", exact: true }).fill("reviewer")
  await form.getByLabel("Password", { exact: true }).fill("fixture-password")
  const held = await holdRoute(page, /\/api\/rpc\/loginom\.connection\/check(?:\?|$)/, { method: "POST" })

  try {
    await form.getByRole("button", { name: "Save", exact: true }).click()
    await held.arrived
    await page.getByRole("tab", { name: "Network", exact: true }).click()
    await expect(form).toHaveCount(0)
  } finally {
    held.release()
  }

  await expect.poll(() => current.username).toBe("reviewer")
  await page.getByRole("tab", { name: "Loginom", exact: true }).click()
  await expect(form.getByText("Connected as reviewer · folder /reviewer", { exact: true })).toBeVisible()
  await expect(form.getByRole("button", { name: "Save", exact: true })).toBeDisabled()
})

test("connecting from the status chip keeps a password left unsaved in the settings", async ({ page }) => {
  const fixture = loginomSettingsFixture()
  const ready = { ...fixture.status, revision: 8, generation: 5 }
  fixture.status.state = "recoverable-error"
  let saved = false
  await mockWorkspace(page, {
    name: "Loginom reconnect",
    directory: "/test/loginom",
    provider: NO_PROVIDER,
    plugins: [loginomProductPlugin],
    seed: { storage: { "opencode.e2e.loginom-composer": "1" } },
    onRpc: (request) => {
      if (request.rpcID !== "loginom.connection") return

      if (request.method === "save") saved = true

      if (saved && (request.method === "save" || request.method === "status")) return { output: { ok: true, value: ready } }

      return fixture.onRpc?.(request)
    },
  })
  await page.goto("/settings?tab=loginom")
  const password = page.getByLabel("Password", { exact: true })
  await password.fill("fixture-next-password")
  await page.getByRole("tab", { name: "Network", exact: true }).click()
  await expect(password).toHaveCount(0)

  // The chip signs in with the saved password, not with the one that waits in the form.
  await page.getByRole("button", { name: "Loginom connection", exact: true }).click()
  await page.getByRole("button", { name: "Connect", exact: true }).click()
  await expect(page.getByText(`Connected to ${loginomAddress}`)).toBeVisible()
  expect(fixture.checks).toMatchObject([{ input: { password: { operation: "preserve" } } }])

  await page.getByRole("tab", { name: "Loginom", exact: true }).click()
  await expect(password).toHaveValue("fixture-next-password")
})

async function openProject(page: Page) {
  const settings = page.getByTestId("settings-screen")
  await settings.getByRole("combobox", { name: "Search", exact: true }).fill("Settings demo")
  await settings.getByRole("option", { name: /^Settings demo,/ }).click()
  await expect(settings.getByRole("button", { name: "Back to settings", exact: true })).toBeVisible()
}

const patched = (page: Page) =>
  page.waitForRequest(
    (request) => request.method() === "PATCH" && new URL(request.url()).pathname === `/api/project/${projectID}`,
  )

test("Loginom settings use the service Location and recover an unconfirmed Save", async ({ page }) => {
  const serviceDirectory = "/service"
  const loginom = "https://loginom.example/app/"
  let username = "user"
  let revision = 0
  const checks: unknown[] = []
  const saves: unknown[] = []
  await mockWorkspace(page, {
    name: "Loginom",
    sessions: [],
    directory: serviceDirectory,
    provider: NO_PROVIDER,
    plugins: [loginomProductPlugin],
    onRpc: (request) => {
      if (request.rpcID !== "loginom.connection") return

      expect(request.directory).toBe(serviceDirectory)

      switch (request.method) {
        case "probe":
          return { output: { reachable: true } }
        case "status":
          return {
            output: {
              ok: true,
              value: {
                revision,
                generation: revision,
                url: loginom,
                username,
                folder: `/${username}`,
                hasPassword: false,
                failed: false,
                recoveryPending: false,
                state: revision ? "ready" : "unconfigured",
              },
            },
          }
        case "check":
          checks.push(request.body)

          return { output: { ok: true, value: { validationId: "checked", expiresAt: 4102444800000 } } }
        case "save":
          saves.push(request.body)
          username = saves.length === 1 ? "analyst" : "reviewer"
          revision = saves.length

          return { unavailable: true }
      }
    },
  })
  await page.goto("/settings?tab=loginom")
  const settings = page.getByRole("tabpanel", { name: "Loginom", exact: true })
  const user = settings.getByRole("textbox", { name: "Username" })
  await expect(user).toHaveValue("user")
  await user.fill("analyst")
  await settings.getByRole("button", { name: "Save", exact: true }).click()
  await expect(settings.getByText("Connected as analyst · folder /analyst")).toBeVisible()
  await user.fill("reviewer")
  await settings.getByRole("button", { name: "Save", exact: true }).click()
  await expect(settings.getByText("Connected as reviewer · folder /reviewer")).toBeVisible()
  expect(checks).toMatchObject([
    { input: { revision: 0, url: loginom, username: "analyst" } },
    { input: { revision: 1, url: loginom, username: "reviewer" } },
  ])
  expect(saves).toMatchObject([
    { input: { revision: 0, validationId: "checked" } },
    { input: { revision: 1, validationId: "checked" } },
  ])
})

for (const outcome of ["applied", "failed"] as const) {
  test(`Loginom settings count draining tasks and refresh on ${outcome}`, ({ page }) =>
    loginomApplication(page, outcome),
  )
}

async function loginomApplication(page: Page, outcome: "applied" | "failed") {
  const directory = "/service"
  const oldUrl = "https://old.example/app/"
  const newUrl = "https://new.example/app/"
  let generation = 1
  let revision = 1
  let tasks = 2
  let state: "ready" | "pending" | "starting" | "recoverable-error" = "ready"

  function status() {
    return {
      revision,
      generation,
      url: generation === 1 ? oldUrl : newUrl,
      username: "analyst",
      folder: "/analyst",
      hasPassword: false,
      failed: state === "recoverable-error",
      state,
      ...(state === "pending" && { application: { state: "pending", tasks } }),
      ...(state === "ready" && generation === 2 && { application: { state: "applied" } }),
    }
  }

  const { push } = await mockWorkspace(page, {
    name: "Loginom",
    sessions: [],
    directory,
    provider: NO_PROVIDER,
    plugins: [loginomProductPlugin],
    seed: { locale: "ru" },
    onRpc: (request) => {
      if (request.rpcID !== "loginom.connection") return

      switch (request.method) {
        case "status":
          return { output: { ok: true, value: status() } }
        case "probe":
          return { output: { reachable: true } }
        case "check":
          expect(request.body).toMatchObject({ input: { url: newUrl, revision: 1 } })

          return { output: { ok: true, value: { validationId: "checked", expiresAt: 4102444800000 } } }
        case "save":
          expect(request.body).toMatchObject({ input: { revision: 1, validationId: "checked" } })
          revision = 2
          state = "pending"

          return { output: { ok: true, value: status() } }
      }
    },
  })

  await page.clock.install()
  await page.goto("/settings?tab=loginom")
  const settings = page.getByRole("tabpanel", { name: "Loginom", exact: true })
  const address = settings.getByRole("textbox", { name: "Адрес" })
  const notice = settings.getByRole("status")
  await expect(address).toHaveValue(oldUrl)
  await address.fill(newUrl)

  // Freeze before Save so each clock step starts exactly one status poll.
  const now = await page.evaluate(() => Date.now())
  await page.clock.pauseAt(now + 1_000)
  await settings.getByRole("button", { name: "Сохранить", exact: true }).click()
  await expect(notice).toHaveText("Новые параметры применятся после завершения 2 задач")

  async function pollStatus(duration: number) {
    const [response] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === "/api/rpc/loginom.connection/status"),
      page.clock.fastForward(duration),
    ])

    expect(response.ok()).toBe(true)
  }

  tasks = 1
  await pollStatus(16_000)
  await expect(notice).toHaveText("Новые параметры применятся после завершения 1 задачи")

  generation = 2
  state = "starting"
  await pollStatus(1_000)
  await expect(notice).toHaveText("Применяем подключение…")

  // Leave the clock frozen. The event must refresh the status for the same generation.
  state = outcome === "applied" ? "ready" : "recoverable-error"
  await push([
    {
      id: `evt_loginom_connection_${outcome}`,
      created: 1,
      type: `rpc.loginom.connection.${outcome}`,
      location: { directory },
      data: { revision, generation },
    },
  ])

  if (outcome === "failed") {
    await expect(notice).toHaveText("Служба не применила подключение. Проверьте настройки и попробуйте снова.")
    await expect(notice.getByText("Сохранено.", { exact: true })).toHaveCount(0)
  } else {
    await expect(notice).toHaveText("Сохранено.Подключён как analyst · папка /analyst")
    await expect(address).toHaveValue(newUrl)
  }
}

for (const width of [1280, 390]) {
  test(`Loginom replaces a lost Secret Service key after Retry at width ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 800 })
    let unlocked = false
    const replacement = "replacement-password"
    const identity = { url: loginomAddress, username: "analyst", folder: "/analyst" }

    const form = await openLoginomSettings(page, ({ rpcID, method, body }) => {
      if (rpcID !== "loginom.connection") return

      if (method === "status") {
        if (!unlocked || JSON.stringify(body) !== '{"input":{"retryProfile":true}}')
          return { output: { ok: false, issue: "secretServiceUnavailable" } }

        return { output: { ok: true, value: {
          ...identity, revision: 7, generation: 0, hasPassword: false, state: "recoverable-error",
          failed: true, secretServiceKeyMissing: true,
        } } }
      }

      if (method === "check") {
        expect(body).toEqual({
          input: { revision: 7, url: loginomAddress, username: "analyst", password: { operation: "replace", value: replacement } },
        })

        return { output: { ok: true, value: { validationId: "replacement-verified", expiresAt: Date.now() + 60_000 } } }
      }

      if (method === "save") {
        expect(body).toEqual({ input: { revision: 7, validationId: "replacement-verified" } })

        return { output: { ok: true, value: {
          ...identity, revision: 8, generation: 5, hasPassword: true, state: "ready", failed: false,
        } } }
      }
    })

    const password = form.getByLabel("Password", { exact: true })
    const save = form.getByRole("button", { name: "Save", exact: true })
    await expect(form.getByRole("alert")).toContainText("unlock your session’s keyring, then click Reload connection.")
    await expect(form.getByText("Loginom service unavailable", { exact: true })).toHaveCount(0)
    await expect(save).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath("keyring-locked.png"), animations: "disabled" })

    unlocked = true
    await form.getByRole("button", { name: "Reload connection", exact: true }).click()
    await expect(form.getByRole("status")).toContainText("Enter your password again and save the connection.")
    await expect(form.getByRole("textbox", { name: "Address" })).toHaveValue(loginomAddress)
    await expect(password).toBeEditable()
    await expect(password).toHaveValue("")
    await page.screenshot({ path: testInfo.outputPath("keyring-key-missing.png"), animations: "disabled" })
    await password.fill(replacement)
    await save.click()
    await expect(form.getByRole("status")).toContainText("Connected as analyst")
    await expect(password).toHaveValue("")
  })

  test(`Loginom keeps polling with a saved warning and acknowledges it at width ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 800 })
    const directory = "/test/loginom"
    let reads = 0
    let ready = false
    let acknowledged = false

    const current = {
      revision: 1,
      generation: 1,
      url: loginomAddress,
      username: "analyst",
      folder: "/analyst",
      hasPassword: true,
    }

    const { push } = await mockWorkspace(page, {
      directory, name: "Loginom demo", provider: NO_PROVIDER,
      plugins: [loginomProductPlugin],
      onRpc: ({ rpcID, method, body }) => {
        if (rpcID !== "loginom.connection") return

        if (method === "probe") return { output: { reachable: true } }

        if (method === "acknowledgePendingNotice") {
          expect(body).toMatchObject({ input: { id: "notice" } })
          acknowledged = true
        }

        if (method !== "status" && method !== "acknowledgePendingNotice") return

        if (method === "status" && ++reads === 2) return { unavailable: true }

        const status = { ...current, state: ready ? "ready" : "starting", failed: !acknowledged }
        const value = acknowledged ? status : { ...status, pendingOutcome: "pendingNotApplied", pendingNotice: "notice" }

        return { output: { ok: true, value } }
      },
    })

    await page.goto("/settings?tab=loginom")
    const form = page.getByRole("tabpanel", { name: "Loginom", exact: true }).locator("form")
    const warning = form.getByText("The new settings were not applied. Save them again.")
    const connected = form.getByRole("status").getByText(/Connected as analyst/)
    await expect(warning).toBeVisible()
    // The failed response must reach the client before it schedules another poll.
    await expect.poll(() => reads).toBeGreaterThanOrEqual(3)

    ready = true
    await push([{
      id: "evt_loginom_connection_ready", created: 1, type: "rpc.loginom.connection.ready",
      location: { directory }, data: { revision: current.revision, generation: current.generation },
    }])
    await expect(connected).toBeVisible()
    await expect(warning).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath("connection-warning.png"), animations: "disabled" })
    await form.getByRole("button", { name: "Dismiss", exact: true }).click()
    await expect(warning).toHaveCount(0)
    await expect(connected).toBeVisible()
    await page.reload()
    await expect(connected).toBeVisible()
    await expect(warning).toHaveCount(0)
  })
}

async function openMobileTabs(page: Page) {
  const trigger = page.getByRole("button", { name: "Tabs", exact: true })

  if (!(await trigger.isVisible())) return
  await trigger.click()
  const drawer = page.getByRole("dialog", { name: "Tabs", exact: true })
  await expect(drawer).toBeVisible()

  return drawer
}

test("settings has its own route and returns through app history", async ({ page }) => {
  const { settings } = await open(page)

  const homeTab = async (current: boolean) => {
    const drawer = await openMobileTabs(page)
    const home = (drawer ?? page).getByRole("button", { name: "Home", exact: true })

    if (!drawer) {
      await expect(home).toHaveAttribute("aria-pressed", String(current))
    } else {
      await expect(home).toBeVisible()

      if (current) await expect(home).toHaveAttribute("aria-current", "page")
      else await expect(home).not.toHaveAttribute("aria-current", "page")
    }

    return home
  }

  const closeTabs = async () => {
    const drawer = page.getByRole("dialog", { name: "Tabs", exact: true })

    if (!(await drawer.isVisible())) return
    await page.keyboard.press("Escape")
    await expect(drawer).toBeHidden()
  }

  await expect(page).toHaveURL("/settings")
  await homeTab(false)
  await closeTabs()
  await settings.getByRole("button", { name: "Back to app", exact: true }).click()
  await expect(page).toHaveURL("/")
  await homeTab(true)
  await closeTabs()
  await page.keyboard.press("Control+]")
  await expect(page).toHaveURL("/settings")
  await (await homeTab(false)).click()
  await expect(page).toHaveURL("/")
  await expect(settings).toBeHidden()
})

test("Ctrl+, opens settings as soon as the app loads", async ({ page }) => {
  await mockWorkspace(page, {
    name: "Settings demo",
    directory,
    provider: NO_PROVIDER,
    sessions: [],
    seed: { tabs: [] },
  })
  await page.goto("/")
  await page.keyboard.press("Control+,")
  await expect(page.getByTestId("settings-screen")).toBeVisible()
  await expect(page).toHaveURL("/settings")
})

test("a settings page survives refresh", async ({ page }) => {
  const { settings } = await open(page)
  await openSettingsSection(settings, "Appearance")
  const trigger = settingsMenuTrigger(settings)
  const narrow = await trigger.isVisible()
  await expect(page).toHaveURL("/settings?tab=appearance")
  await page.reload()

  if (narrow) {
    await expect(trigger).toHaveAccessibleName("Appearance")
    await trigger.click()
    await expect(settingsMenu(settings).getByRole("menuitemradio", { name: "Appearance", exact: true })).toHaveAttribute(
      "aria-checked",
      "true",
    )
  } else {
    await expect(settings.getByRole("tab", { name: "Appearance", exact: true })).toHaveAttribute("aria-selected", "true")
  }

  await expect(page).toHaveURL("/settings?tab=appearance")
})

test("permissions stay editable while the terminal policy waits for a cold plugin", async ({ page }) => {
  const permissions: PermissionRule[] = [{ action: "shell", resource: "*", effect: "ask" }]
  let active = false

  const { push } = await mockWorkspace(page, {
    name: "Cold permissions",
    directory,
    configEntries: [
      { type: "document", path: "/profile/loginom-ai-agent.jsonc", profile: true, info: { permissions } },
    ],
    onConfigUpdate(patch) {
      permissions.push(...(patch.permissions ?? []))
    },
    onRpc: ({ rpcID, method }) => {
      if (rpcID === "loginom.permission" && method === "terminalPolicy")
        return active ? { output: { disabled: false } } : { unavailable: "rpc" }
    },
  })

  const cold = page.waitForResponse(
    (response) => response.url().includes("/api/rpc/loginom.permission/terminalPolicy") && response.status() === 400,
  )

  await page.goto("/settings?tab=permissions")
  await cold

  const settings = page.getByTestId("settings-screen")
  const write = settings.getByRole("combobox", { name: "Create and change project files" })
  const terminal = settings.getByRole("switch", { name: "Allow the agent to use the terminal" })
  await expect(write).toBeEnabled()
  await expect(terminal).toBeDisabled()
  await expect(terminal).not.toBeChecked()
  await expect(terminal).toHaveAccessibleDescription("Terminal availability has not been confirmed.")
  await write.selectOption("deny")
  await expect(write).toBeEnabled()
  await expect(write).toHaveValue("deny")

  active = true
  await push([
    { id: "evt_permissions_plugin_active", created: 1, type: "plugin.updated", location: { directory }, data: {} },
  ])
  await expect(terminal).toBeEnabled()
  await expect(terminal).toBeChecked()
  await expect(write).toHaveValue("deny")
})

for (const width of [1280, 390]) {
  test(`permissions disable the terminal in a closed network (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockWorkspace(page, {
      name: "Closed network",
      directory,
      configEntries: [
        {
          type: "document",
          path: "/profile/loginom-ai-agent.jsonc",
          profile: true,
          info: { permissions: [{ action: "shell", resource: "*", effect: "ask" }] },
        },
      ],
      onRpc: ({ rpcID, method }) => {
        if (rpcID === "loginom.permission" && method === "terminalPolicy") return { output: { disabled: true } }
      },
    })
    await page.goto("/settings?tab=permissions")

    const settings = page.getByTestId("settings-screen")
    await expect(settings.getByRole("combobox", { name: "Create and change project files" })).toBeEnabled()
    const terminal = settings.getByRole("switch", { name: "Allow the agent to use the terminal" })
    await expect(terminal).toBeDisabled()
    await expect(terminal).not.toBeChecked()
    await expect(terminal).toHaveAccessibleDescription("The terminal is disabled in a closed network.")

    const reason = settings.getByText("The terminal is disabled in a closed network.", { exact: true })
    await reason.scrollIntoViewIfNeeded()
    await expect(reason).toBeInViewport()
  })

  test(`permissions show the persisted result when other profile rules win (${width}px)`, async ({ page }) => {
    const exception: PermissionRule = { action: "edit", resource: "docs/*", effect: "allow" }
    const fallback: PermissionRule = { action: "*", resource: "*", effect: "ask" }
    const profile = [exception, fallback]

    const configEntries: ConfigEntry[] = [
      { type: "document", path: "/profile/loginom-ai-agent.jsonc", profile: true, info: { permissions: profile } },
      {
        type: "document",
        path: `${directory}/loginom-ai-agent.jsonc`,
        info: {
          permissions: [
            { action: "webfetch", resource: "*", effect: "deny" },
            { action: "websearch", resource: "*", effect: "deny" },
          ],
        },
      },
    ]

    await page.setViewportSize({ width, height: 844 })
    await openSession(page, {
      name: "Permissions demo",
      directory,
      configEntries,
      onRpc: ({ rpcID, method }) => {
        if (rpcID === "loginom.permission" && method === "terminalPolicy") return { output: { disabled: false } }
      },
      onConfigUpdate(patch) {
        const edit = patch.permissions?.find((rule) => rule.action === "edit" && rule.resource === "*")

        if (edit) profile.unshift(edit)

        if (patch.removePermissions?.some((rule) => rule.action === "edit" && rule.resource === "*")) {
          profile.splice(0, profile.length, exception, fallback)
        }
      },
    })
    await page.keyboard.press("Control+,")
    const settings = page.getByTestId("settings-screen")

    if (width === 390) {
      await settings.getByRole("button", { name: "General", exact: true }).click()
      await page.getByRole("menuitemradio", { name: "Permissions", exact: true }).click()
    } else {
      await settings.getByRole("tab", { name: "Permissions", exact: true }).click()
    }

    const writeControl = { name: "Create and change project files", exact: true }
    const write = settings.getByRole("combobox", writeControl)
    const writeRow = settings.locator('[data-component="settings-row"]').filter({ has: page.getByRole("combobox", writeControl) })
    const overridden = writeRow.getByText("Other profile rules override your choice: Ask.", { exact: true })
    await expect(write).toHaveValue("ask")
    await expect(write).toHaveAccessibleDescription("Default")
    await expect(settings.getByRole("combobox", { name: "Read project files", exact: true })).toHaveAccessibleDescription(
      "You changed this · default: “Allowed”",
    )
    const terminal = settings.getByRole("switch", { name: "Allow the agent to use the terminal", exact: true })
    await expect(terminal).toBeEnabled()
    await expect(terminal).toHaveAccessibleDescription("You changed this · default: “Off”")
    await expect(settings.getByText("In this workspace: Denied", { exact: true })).toBeVisible()
    await write.selectOption("deny")
    await expect(overridden).toBeVisible()
    await expect(write).toHaveValue("ask")
    await settings.getByRole("button", { name: "Reset to defaults", exact: true }).click()
    await expect(write).toBeEnabled()
    await expect(overridden).toHaveCount(0)
    await expect(write).toHaveValue("ask")
    await expect(write).toHaveAccessibleDescription("Default")
    expect(profile).toEqual([exception, fallback])
  })
}

test("settings group GUI plugin pages in order on desktop and in the narrow menu", async ({ page }, testInfo) => {
  await mockWorkspace(page, {
    name: "Settings demo",
    directory,
    provider: NO_PROVIDER,
    sessions: [],
    seed: { locale: "ru" },
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/e2e/utils/settings-wsl.html?${new URLSearchParams({ server: SERVER, mode: "stopped", "grouped-settings": "1" })}`)
  const settings = page.getByTestId("settings-screen")
  const tabs = settings.getByRole("tab")
  const work = ["Loginom", "Провайдеры", "Модели", "Инструкции", "Разрешения", "Сеть"]
  const application = ["Общие", "Горячие клавиши", "Справка", "Диагностика", "Внешний вид", "Уведомления", "Серверы"]

  await expect(settings.getByText("Работа", { exact: true })).toBeVisible()
  await expect(settings.getByText("Приложение", { exact: true })).toBeVisible()
  await expect(tabs).toHaveText([...work, ...application])
  await page.screenshot({ path: testInfo.outputPath("settings-1440x900.png") })
  await settings.getByRole("tab", { name: "Инструкции", exact: true }).click()
  await expect(settings.getByRole("heading", { name: "Инструкции для агента", exact: true })).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  const picker = settings.getByRole("button", { name: "Инструкции", exact: true })
  await picker.click()
  const menu = page.getByRole("menu")
  await expect(menu.getByRole("group", { name: "Работа", exact: true }).getByRole("menuitemradio")).toHaveText(work)
  await expect(menu.getByRole("group", { name: "Приложение", exact: true }).getByRole("menuitemradio")).toHaveText(
    application,
  )
  await page.screenshot({ path: testInfo.outputPath("settings-390x844.png") })
  await menu.getByRole("menuitemradio", { name: "Диагностика", exact: true }).click()
  await expect(menu).toBeHidden()
  await expect(settings.getByRole("button", { name: "Диагностика", exact: true })).toBeVisible()
  await expect(settings.getByRole("heading", { name: "Диагностика", exact: true })).toBeVisible()
})

test("hidden settings are unavailable from a direct link", async ({ page }) => {
  await mockWorkspace(page, { name: "Settings demo", directory, provider: NO_PROVIDER, sessions: [] })
  await page.goto("/settings?tab=extensions&subtab=mcps")
  const settings = page.getByTestId("settings-screen")
  const trigger = settingsMenuTrigger(settings)
  await trigger.waitFor({ state: "attached" })
  const narrow = await trigger.isVisible()

  if (narrow) await expect(trigger).toHaveAccessibleName("General")
  else await expect(settings.getByRole("tab", { name: "General", exact: true })).toHaveAttribute("aria-selected", "true")
  await expect(settings.getByRole("heading", { name: "General", exact: true, level: 2 })).toBeVisible()
  await expect(settings.locator('[data-action="settings-auto-accept-permissions"]')).toHaveCount(0)

  if (narrow) {
    await trigger.click()
    const menu = settingsMenu(settings)
    await expect(menu).toBeVisible()
    await expect(menu.getByRole("menuitemradio", { name: "Extensions", exact: true })).toHaveCount(0)
  } else {
    await expect(settings.getByRole("tab", { name: "Extensions", exact: true })).toHaveCount(0)
  }
})

test("project settings hide the auto-accept control", async ({ page }) => {
  const { settings } = await open(page)
  await openProject(page)
  await expect(settings.getByRole("textbox", { name: "Project name", exact: true })).toBeVisible()
  await expect(settings.locator('[data-action="settings-project-auto-accept-permissions"]')).toHaveCount(0)
})

for (const previouslyEnabled of [false, true]) {
  test(`terminal requests require confirmation ${previouslyEnabled ? "with saved auto-accept enabled" : "after the former auto-accept shortcut"}`, async ({
    page,
  }) => {
    const sessionID = "ses_terminal_permission"
    const title = "Terminal permission"
    const pending: PermissionRequest[] = []
    const replies: unknown[] = []

    const workspace = await openSession(page, {
      name: title,
      sessions: [{ id: sessionID, title }],
      sessionPermissions: { [sessionID]: pending },
      permissions: () => pending,
      onPermissionReply: ({ body }) => replies.push(body),
      seed: { settings: { permissions: { autoApprove: previouslyEnabled } } },
    })

    if (!previouslyEnabled) {
      await page.keyboard.press("ControlOrMeta+Shift+P")
      const dialog = page.getByRole("dialog")
      const search = dialog.getByRole("combobox")
      await search.fill("search commands")
      await dialog.getByRole("option", { name: /^Search commands/ }).click()
      await expect(search).toHaveAttribute("placeholder", "Search commands")
      await search.fill("auto-accept permissions")
      await expect(dialog.getByText("No results found", { exact: true })).toBeVisible()
      await search.press("Escape")
      await expect(dialog).toBeHidden()
      await workspace.editor.focus()
      await page.keyboard.press("ControlOrMeta+Shift+A")
    }

    const request: PermissionRequest = {
      id: "per_terminal",
      sessionID: workspace.session.id,
      action: "shell",
      resources: ["git status"],
    }

    pending.push(request)
    await workspace.push([
      {
        id: "evt_terminal_permission",
        created: 1700000001000,
        location: { directory: workspace.directory },
        type: "permission.asked",
        data: request,
      },
    ])

    const allow = page.getByRole("button", { name: "Allow once", exact: true })
    await expect(allow).toBeVisible()
    expect(replies).toEqual([])
    await allow.click()
    await expect.poll(() => replies).toEqual([{ decision: "once", notice: "You allowed once: Run shell commands" }])
  })
}

// The Arabic dictionary chunks: built (`_assets/ar-<hash>.js`) and dev (`.../i18n/ar.ts`), for the app and the UI.
const arabic = /\/(?:_assets\/ar-[\w-]+\.js|i18n\/ar\.ts)(?:\?|$)/

async function pickArabic(page: Page) {
  const { settings } = await open(page)
  await settings.locator('[data-action="settings-language"]').click()
  await page.getByRole("listbox").getByRole("option", { name: "العربية", exact: true }).click()

  return settings
}

test("a language switch keeps settings on screen and flips direction only with the new strings", async ({ page }) => {
  const chunks = await holdRoute(page, arabic)
  const html = page.locator("html")
  const settings = await pickArabic(page)
  await chunks.arrived

  await expect(settings.getByText("Language", { exact: true })).toBeVisible()
  await expect(html).toHaveAttribute("dir", "ltr")
  await expect(html).toHaveAttribute("lang", "en")

  chunks.release()
  await expect(settings.getByText("اللغة", { exact: true })).toBeVisible()
  await expect(html).toHaveAttribute("dir", "rtl")
  await expect(html).toHaveAttribute("lang", "ar")
})

test("a language whose chunk fails to load keeps English and says so", async ({ page }) => {
  await page.route(arabic, (route) => route.abort("failed"))
  const settings = await pickArabic(page)

  await expect(page.getByText("Failed to load العربية", { exact: true })).toBeVisible()
  await expect(settings.getByText("Language", { exact: true })).toBeVisible()
  await expect(page.locator("html")).toHaveAttribute("dir", "ltr")
  await expect(settings.locator('[data-action="settings-language"]')).toContainText("English")
})

test("General notification settings migrate old preferences and survive reload", async ({ page }) => {
  const { settings } = await open(page, {
    seed: {
      settings: {
        notifications: { agent: false, permissions: false, questions: true, errors: true },
        sounds: { permissionsEnabled: false, permissions: "alert-05" },
      },
    },
  })

  const notifications = settings.getByRole("region", { name: "Desktop notifications" })
  const finished = notifications.getByRole("switch", { name: "Turn finished" })
  const decision = notifications.getByRole("switch", { name: "Your decision is needed" })
  await expect(notifications.getByRole("switch")).toHaveCount(2)
  await expect(finished).not.toBeChecked()
  await expect(decision).not.toBeChecked()
  await finished.press("Space")
  await decision.press("Space")
  await expect(finished).toBeChecked()
  await expect(decision).toBeChecked()
  await page.reload()
  await expect(finished).toBeChecked()
  await expect(decision).toBeChecked()
  const search = settings.getByRole("combobox", { name: "Search", exact: true })
  await search.fill("Your decision")
  await expect(settings.locator('[data-setting-target="settings-notifications-decision"]')).toBeVisible()
  await search.press("Escape")
  await openSettingsSection(settings, "Notifications")
  await expect(settings.locator('[data-action="settings-notifications-errors"]').getByRole("switch")).toBeChecked()
  const questionSound = settings.locator('[data-action="settings-sounds-questions"]')
  const permissionSound = settings.locator('[data-action="settings-sounds-permissions"]')
  await expect(questionSound).toHaveText("Staplebops 05")
  await expect(permissionSound).toHaveText("None")
  await questionSound.click()
  await page.getByRole("option", { name: "Alert 02", exact: true }).click()
  await expect(questionSound).toHaveText("Alert 02")

  await page.reload()
  await expect(questionSound).toHaveText("Alert 02")
  await expect(permissionSound).toHaveText("None")
  await questionSound.click()
  await page.getByRole("option", { name: "None", exact: true }).click()
  await expect(questionSound).toHaveText("None")
  await search.fill("Questions")
  await expect(settings.locator('[data-setting-target="settings-sounds-questions"]')).toBeVisible()
})

test("decision notifications share a setting and open the conversation with the request", async ({ page }) => {
  const recorded = await recordNotifications(page)
  const transport = await installSseTransport(page, { server: SERVER })
  const pending: PermissionRequest[] = []

  const workspace = await openSession(page, {
    name: "Request notifications",
    permissions: () => pending,
    seed: {
      settings: {
        notifications: { turnFinished: true },
        sounds: { agentEnabled: false, permissions: "alert-01", questions: "alert-02" },
      },
    },
  })

  await transport.waitForConnection()

  const openSettingsFromHome = async () => {
    const drawer = await openMobileTabs(page)
    await (drawer ?? page).getByRole("button", { name: "Home", exact: true }).click()

    if (drawer) await expect(drawer).toBeHidden()
    const home = (await openMobileTabs(page)) ?? page
    await home.getByRole("button", { name: "Settings", exact: true }).click()
  }

  await openSettingsFromHome()
  const settings = page.getByTestId("settings-screen")

  const decision = settings.getByRole("switch", { name: "Your decision is needed" })
  await expect(decision).toBeChecked()
  const privatePath = "/private/demo-package.lgp"

  const permission = (index: number): PermissionRequest => ({
    id: `per_request_${index}`,
    sessionID: workspace.session.id,
    action: "loginom_dock_action_run",
    resources: [privatePath],
    message: `Save ${privatePath}`,
    metadata: { input: { package_path: privatePath, credential: "fixture-value" } },
  })

  const event = (
    kind: "question" | "mcp-elicitation" | "websearch.provider" | "permission",
    index: number,
  ): OpenCodeEvent => {
    const base = {
      id: `evt_request_${index}`,
      created: 1700000001000 + index,
      location: { directory: workspace.directory },
    }

    if (kind === "permission")
      return {
        ...base,
        type: "permission.asked",
        data: permission(index),
      }

    return {
      ...base,
      type: "form.created",
      data: {
        form: {
          id: `frm_request_${index}`,
          sessionID: workspace.session.id,
          title: `Continue using ${privatePath}?`,
          metadata: { kind },
          fields: [{ key: "answer", type: "string", title: `Proceed with ${privatePath}?` }],
        },
      },
    }
  }

  await transport.send(event("question", 1))
  await expect
    .poll(() => recorded.notifications)
    .toEqual([{ title: "Question requires an answer", body: "Request notifications" }])
  await expect.poll(() => recorded.sounds).toEqual([expect.stringContaining("alert-02")])

  await transport.send(event("mcp-elicitation", 2))
  await expect
    .poll(() => recorded.notifications.map((item) => item.title))
    .toEqual(["Question requires an answer", "Input requested"])

  pending.push(permission(3))
  await transport.send(event("permission", 3))
  await expect
    .poll(() => recorded.notifications)
    .toEqual([
      { title: "Question requires an answer", body: "Request notifications" },
      { title: "Input requested", body: "Request notifications" },
      { title: "Allow writing to the package?", body: "Request notifications" },
    ])
  await recorded.clickLatest()
  await expect(page).toHaveURL(sessionHref(workspace.session.id))
  await expect(page.getByRole("button", { name: "Allow once", exact: true })).toBeVisible()

  await openSettingsFromHome()
  await decision.press("Space")
  await expect(decision).not.toBeChecked()
  await transport.burst([
    event("question", 4),
    event("permission", 5),
    event("websearch.provider", 6),
    {
      id: "evt_request_execution_succeeded",
      created: 1700000001010,
      type: "session.execution.succeeded",
      durable: { aggregateID: workspace.session.id, seq: 1, version: 1 },
      data: { sessionID: workspace.session.id },
    },
    {
      id: "evt_request_execution_idle",
      created: 1700000001011,
      type: "session.status",
      data: { sessionID: workspace.session.id, status: { type: "idle" } },
    },
  ])
  await expect
    .poll(() => recorded.sounds)
    .toEqual([
      expect.stringContaining("alert-02"),
      expect.stringContaining("alert-02"),
      expect.stringContaining("alert-01"),
      expect.stringContaining("alert-02"),
      expect.stringContaining("alert-01"),
      expect.stringContaining("alert-01"),
    ])
  await expect
    .poll(() => recorded.notifications.map((item) => item.title))
    .toEqual(["Question requires an answer", "Input requested", "Allow writing to the package?", "Turn finished"])
})

test("a second page delivers a notification when the first closes the conversation tab", async ({ page, context }) => {
  const second = await context.newPage()
  const firstRecorded = await recordNotifications(page)
  const secondRecorded = await recordNotifications(second)
  const firstEvents = await installSseTransport(page, { server: SERVER })
  const secondEvents = await installSseTransport(second, { server: SERVER })

  const input = {
    name: "Shared conversation",
    seed: { settings: { notifications: { turnFinished: true }, sounds: { agentEnabled: false } } },
  }

  const { session } = await openSession(page, input)
  await openSession(second, input)
  await Promise.all([firstEvents.waitForConnection(), secondEvents.waitForConnection()])

  const idle: OpenCodeEvent = {
    type: "session.status",
    id: "evt_shared_conversation_idle",
    created: 1700000001000,
    data: { sessionID: session.id, status: { type: "idle" } },
  }

  const tab = (window: Page | Locator) => window.locator(`[data-titlebar-tab-link][href="${sessionHref(session.id)}"]`)
  const pending = () => page.evaluate(() => navigator.locks.query().then((state) => state.pending?.map((lock) => lock.name)))

  // Hold system delivery long enough for both pages to receive the same event before the first tab closes.
  await page.evaluate(() => {
    const acquired = Promise.withResolvers<void>()
    const released = Promise.withResolvers<void>()
    window.addEventListener("test:release-notification-delivery", () => released.resolve(), { once: true })
    void navigator.locks.request("opencode:notification-delivery", () => {
      acquired.resolve()

      return released.promise
    })

    return acquired.promise
  })

  try {
    await firstEvents.send(idle)
    await expect.poll(pending).toContain("opencode:notification-delivery")
    await secondEvents.send(idle)
    await expect.poll(pending).toContainEqual(expect.stringMatching(/:system:.*evt_shared_conversation_idle$/))
    const firstDrawer = await openMobileTabs(page)
    const firstTabs = firstDrawer ?? page
    await firstTabs
      .locator("[data-titlebar-tab-slot]")
      .filter({ has: tab(page) })
      .getByRole("button", { name: "Close tab" })
      .click()

    if (firstDrawer) {
      await expect(firstDrawer).toBeHidden()
      await openMobileTabs(page)
      await expect(firstDrawer).toBeVisible()
    }

    await expect(tab(firstTabs)).toHaveCount(0)
    const secondTabs = (await openMobileTabs(second)) ?? second
    await expect(tab(secondTabs)).toBeVisible()
  } finally {
    await page.evaluate(() => window.dispatchEvent(new Event("test:release-notification-delivery")))
  }

  await expect.poll(() => secondRecorded.notifications).toEqual([{ title: "Turn finished", body: session.title }])
  expect(firstRecorded.notifications).toEqual([])
})

for (const outcome of ["a system error", "a silent transport times out"]) {
  test(`a second page shows a notification after ${outcome}`, async ({ page, context }) => {
    const second = await context.newPage()
    const firstRecorded = await recordNotifications(page, { autoShow: false })
    const secondRecorded = await recordNotifications(second)
    const firstEvents = await installSseTransport(page, { server: SERVER })
    const secondEvents = await installSseTransport(second, { server: SERVER })

    const input = {
      name: "Shared conversation",
      seed: { settings: { notifications: { turnFinished: true }, sounds: { agentEnabled: false } } },
    }

    const { session } = await openSession(page, input)
    await openSession(second, input)
    await Promise.all([firstEvents.waitForConnection(), secondEvents.waitForConnection()])

    const idle: OpenCodeEvent = {
      type: "session.status",
      id: "evt_shared_conversation_notification_retry",
      created: 1700000001000,
      data: { sessionID: session.id, status: { type: "idle" } },
    }

    const expected = [{ title: "Turn finished", body: session.title }]

    await firstEvents.send(idle)
    await expect.poll(() => firstRecorded.attempts).toEqual(expected)

    // Make sure the second page has received the event while the first is still waiting for the OS result.
    await secondEvents.send(idle)
    await expect
      .poll(() =>
        second.evaluate(
          async (id) => (await navigator.locks.query()).pending?.some((lock) => lock.name?.endsWith(id)),
          idle.id,
        ),
      )
      .toBe(true)

    expect(secondRecorded.attempts).toEqual([])

    if (outcome === "a system error") await firstRecorded.failLatest()

    await expect.poll(() => secondRecorded.notifications).toEqual(expected)
    expect(secondRecorded.attempts).toEqual(expected)
    expect(firstRecorded.notifications).toEqual([])
  })
}

for (const locale of ["en", "ar"]) {
  test(`background activity alignment stays physical and persists (${locale})`, async ({ page }) => {
    const id = "ses_activity_settings"
    const childID = "ses_activity_settings_child"
    const stopped: string[] = []
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/interrupt"))
        stopped.push(request.url())

      if (request.method() === "DELETE" && new URL(request.url()).pathname.startsWith("/api/shell/"))
        stopped.push(request.url())
    })
    await openSession(page, {
      name: "Activity settings",
      sessions: [
        { id, title: "Activity settings" },
        { id: childID, parentID: id, title: "Inspect capsule" },
      ],
      sessionStatus: { [id]: { type: "busy" }, [childID]: { type: "busy" } },
      seed: { locale },
      pageMessages: (): ReturnType<NonNullable<WorkspaceInput["pageMessages"]>> => ({
        items: [
          { id: "msg_activity_user", type: "user", text: "Inspect the activity capsule", time: { created: 1 } },
          {
            id: "msg_activity_assistant",
            type: "assistant",
            agent: "build",
            model: { id: "model", providerID: "provider" },
            content: [
              {
                type: "tool",
                id: "call_activity_child",
                name: "subagent",
                state: {
                  status: "running",
                  input: { agent: "explore", description: "Inspect capsule" },
                  metadata: { sessionID: childID },
                },
                time: { created: 2 },
              },
              {
                type: "tool",
                id: "call_activity_shell",
                name: "shell",
                state: {
                  status: "completed",
                  input: { command: "sleep 120" },
                  content: [{ type: "text", text: "working" }],
                  metadata: { shellID: "shell_activity_settings", status: "running" },
                },
                time: { created: 2, completed: 3 },
              },
            ],
            time: { created: 2 },
          },
        ],
      }),
      shellCommands: [
        {
          id: "shell_activity_settings",
          status: "running",
          command: "sleep 120",
          cwd: "C:/OpenCode/Activity settings",
          shell: "bash",
          file: "/tmp/activity.out",
          metadata: { sessionID: id },
          time: { started: 2 },
        },
      ],
    })
    const capsule = page.locator('[data-slot="session-activity-chip"]')
    const panel = page.locator('[data-slot="session-activity-panel"]')
    await expect(capsule).toBeVisible()
    await expect(page.locator("html")).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr")

    for (const value of ["Center", "Right", "Hidden", "Left", "Right"] as const) {
      await page.keyboard.press("Control+,")
      const settings = page.getByTestId("settings-screen")
      const control = settings.getByLabel("Background activity", { exact: true })
      await expect(control).toBeVisible()
      await control.click()
      const options = page.getByRole("listbox")
      await expect(options.getByRole("option")).toHaveText(["Hidden", "Left", "Center", "Right"])
      await options.getByRole("option", { name: value, exact: true }).click()
      await expect(control).toHaveText(value)
      await page.goBack()

      if (value === "Hidden") {
        await expect(capsule).toHaveCount(0)
        await expect(panel).toHaveCount(0)
        continue
      }

      await expect(capsule).toBeVisible()
      await expect
        .poll(async () => {
          const anchor = await capsule.boundingBox()
          const container = await page.locator('[data-component="session-composer-lane"]').boundingBox()

          if (!anchor || !container) return Infinity

          const offset = {
            Left: anchor.x - container.x,
            Center: anchor.x + anchor.width / 2 - container.x - container.width / 2,
            Right: anchor.x + anchor.width - container.x - container.width,
          }

          return Math.abs(offset[value])
        })
        .toBeLessThan(1)
      await capsule.click()
      await expect(panel.getByRole("menuitem")).toHaveCount(2)
      await expect
        .poll(async () => {
          const anchor = await capsule.boundingBox()
          const bounds = await panel.boundingBox()

          if (!anchor || !bounds) return Infinity

          const offset = {
            Left: anchor.x - bounds.x,
            Center: anchor.x + anchor.width / 2 - bounds.x - bounds.width / 2,
            Right: anchor.x + anchor.width - bounds.x - bounds.width,
          }

          return Math.abs(offset[value])
        })
        .toBeLessThan(1)
      await page.keyboard.press("Escape")
    }

    expect(stopped).toEqual([])
    await expect
      .poll(() =>
        page.evaluate(() => JSON.parse(localStorage.getItem("settings.v3") ?? "{}").general?.backgroundActivity),
      )
      .toBe("right")
    await page.keyboard.press("Control+,")
    await page.reload()
    await expect(page.getByTestId("settings-screen").getByLabel("Background activity", { exact: true })).toHaveText(
      "Right",
    )
  })
}

test("another server's settings page survives refresh", async ({ page }) => {
  await mockRemoteServer(page, { directory: "/remote/settings-demo" })
  const { settings } = await open(page)

  const url = (value: URL) =>
    value.pathname === "/settings" &&
    value.searchParams.get("server") === REMOTE_SERVER &&
    value.searchParams.get("tab") === "providers"

  await page.goto(`/settings?server=${encodeURIComponent(REMOTE_SERVER)}&tab=providers`)
  await expect(settings.getByRole("heading", { name: "Providers", exact: true })).toBeVisible()
  await expect(page).toHaveURL(url)
  await page.reload()
  await expect(settings.getByRole("heading", { name: "Providers", exact: true })).toBeVisible()
  await expect(page).toHaveURL(url)
})

test("single-server settings expose scoped pages without a server picker", async ({ page }) => {
  const { settings } = await open(page, { hostname: "hailmary" })
  const trigger = settingsMenuTrigger(settings)
  await trigger.waitFor({ state: "attached" })
  const narrow = await trigger.isVisible()

  if (narrow) {
    await trigger.click()
    const menu = settingsMenu(settings)
    await expect(menu.getByRole("menuitemradio", { name: "Server", exact: true })).toBeVisible()
    await expect(menu.getByRole("menuitemradio", { name: "Servers", exact: true })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(menu).toBeHidden()
  } else {
    await expect(settings.getByRole("tab", { name: "Server", exact: true })).toBeVisible()
    await expect(settings.getByRole("tab", { name: "Servers", exact: true })).toHaveCount(0)
  }

  for (const name of ["Providers", "Models"]) {
    await openSettingsSection(settings, name)

    if (!narrow) await expect(settings.getByRole("tab", { name, exact: true })).toHaveAttribute("aria-selected", "true")
    await expect(settings.locator('[data-action="settings-server-select"]')).toHaveCount(0)
    await expect(settings.getByText(/hailmary|This computer|Local server/i)).toHaveCount(0)
  }

  await openSettingsSection(settings, "Server")
  await expect(settings.getByText("Terminal shell", { exact: true })).toBeVisible()
  await settings.getByText("zsh", { exact: true }).click()

  const updated = page.waitForRequest(
    (request) => request.method() === "PATCH" && new URL(request.url()).pathname === "/api/experimental/config",
  )

  await page.getByRole("option", { name: "bash", exact: true }).click()
  expect((await updated).postDataJSON()).toEqual({ shell: "bash" })
})

test("several servers share one selected server across per-server pages", async ({ page }) => {
  const offline = "http://127.0.0.1:4099"
  await mockRemoteServer(page, {
    name: "Build server",
    directory: "/remote/settings-demo",
    provider: {
      all: [{ id: "openrouter", name: "OpenRouter", models: { kimi: { id: "kimi", name: "Kimi K2.5" } } }],
      connected: ["openrouter"],
      default: { providerID: "openrouter", modelID: "kimi" },
    },
    integrations: [{ id: "openrouter", name: "OpenRouter", methods: [{ type: "key" }], connections: [] }],
  })
  // Nothing answers on the offline server.
  await seed(page, {
    servers: [
      { url: REMOTE_SERVER, name: "Build server" },
      { url: offline, name: "Offline box" },
    ],
  })
  const { settings } = await open(page, { hostname: "hailmary" })
  const switcher = settings.locator('[data-action="settings-server-select"]:visible')
  const connected = settings.locator('[data-component="connected-providers-section"]')

  await openSettingsSection(settings, "Providers")
  // The server the app runs beside is named by its hostname; only the menu that chooses a server adds "This computer".
  await expect(switcher).toHaveText("Serverhailmary")
  await expect(connected.getByText("No connected providers")).toBeVisible()
  await switcher.click()
  await expect(page.getByRole("menuitemradio")).toHaveText(["hailmary· This computer", "Build server", /^Offline box/])
  await page.getByRole("menuitemradio", { name: "Build server", exact: true }).click()
  await expect(connected.getByText("OpenRouter", { exact: true })).toBeVisible()
  await expect(page).toHaveURL(
    (url) => url.searchParams.get("server") === REMOTE_SERVER && url.searchParams.get("tab") === "providers",
  )

  await openSettingsSection(settings, "Models")
  await expect(switcher).toHaveText("ServerBuild server")
  await expect(settings.getByRole("switch", { name: "Kimi K2.5", exact: true })).toBeVisible()

  await switcher.click()
  await page.getByRole("menuitemradio", { name: /^Offline box/ }).click()
  await expect(settings.getByRole("status").filter({ hasText: "Can't reach Offline box" })).toBeVisible()
  await expect(settings.getByRole("button", { name: "Retry", exact: true })).toBeVisible()
  await expect(settings.getByRole("button", { name: "Edit server", exact: true })).toBeVisible()
})

for (const server of [
  { name: "Signed-out box", url: REMOTE_SERVER, password: "secret" },
  // Nothing answers on this server.
  { name: "Offline box", url: "http://127.0.0.1:4099" },
]) {
  test(`a project route on an unavailable server falls back to the Servers page (${server.name})`, async ({ page }) => {
    const remote = "/remote/settings-demo"
    await mockWorkspace(page, {
      name: "Settings demo",
      directory,
      provider: NO_PROVIDER,
      sessions: [],
      seed: { tabs: [] },
    })

    if (server.password)
      await mockRemoteServer(page, { name: server.name, directory: remote, password: server.password })

    if (!server.password) await seed(page, { servers: [{ url: server.url, name: server.name }] })
    await page.goto(
      `/settings?server=${encodeURIComponent(server.url)}&project=${encodeURIComponent(remote)}&tab=general`,
    )
    const settings = page.getByTestId("settings-screen")
    await expect(settings.getByRole("heading", { name: "Servers", exact: true })).toBeVisible()
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get("server") === server.url &&
        url.searchParams.get("tab") === "servers" &&
        !url.searchParams.has("project"),
    )
  })
}

test("project list menus rename, edit, add, and stay inside the scrollport", async ({ page }) => {
  test.skip(true, "C1.2 hides this settings page")

  const projects = ["rebase", "dinocms", "opencode", "Playground"].map((name, index) =>
    project({ id: `project-${index}`, directory: `/projects/${name}`, name }),
  )

  const added = project({ id: "project-added", directory: "/projects/added", name: "added" })

  const { settings } = await open(page, {
    name: "rebase",
    directory: "/projects/rebase",
    project: { id: "project-0" },
    projects,
    // The server registers a project when it first resolves its directory.
    onLocationGet: (directory) => {
      if (directory === added.worktree && !projects.includes(added)) projects.push(added)
    },
    sessions: [],
    fileList: () => [],
  })

  await settings.getByRole("tab", { name: "Projects", exact: true }).click()
  const panel = settings.getByRole("tabpanel")
  const list = panel.getByRole("list")
  await expect(list.getByRole("listitem")).toHaveCount(1)
  await expect(list.getByRole("button", { name: "rebase", exact: true })).toBeVisible()
  const others = panel.getByRole("button", { name: "Other projects", exact: true })
  await expect(others).toContainText("3")
  await expect(others).toHaveAttribute("aria-expanded", "false")
  await others.click()
  await expect(others).toHaveAttribute("aria-expanded", "true")
  await expect(panel.getByRole("listitem")).toHaveCount(4)
  await others.click()
  const search = panel.getByRole("searchbox", { name: "Search projects" })
  await search.fill("/projects/dinocms")
  await expect(panel.getByRole("listitem")).toHaveCount(1)
  await expect(panel.getByRole("button", { name: "dinocms", exact: true })).toBeVisible()
  await expect(panel.getByRole("heading", { name: "Other projects", exact: true })).toBeVisible()
  await search.fill("")
  await expect(panel.getByRole("listitem")).toHaveCount(1)
  await others.click()
  await expect(panel.getByRole("listitem")).toHaveCount(4)

  const addTrigger = panel
    .getByRole("listitem")
    .filter({ hasText: "dinocms" })
    .getByRole("button", { name: "More options", exact: true })

  await addTrigger.focus()
  await addTrigger.press("Enter")
  const menu = page.getByRole("menu")
  await expect(menu.getByRole("menuitem")).toHaveText(["Add project", "Edit", "Rename"])
  const addProject = menu.getByRole("menuitem", { name: "Add project", exact: true })
  await expect(addProject).toBeFocused()
  await addProject.press("Enter")
  await expect(menu).toBeHidden()
  await expect(others).toContainText("2")
  const addedProjects = panel.getByRole("list").filter({ hasText: "rebase" })
  await expect(addedProjects.getByRole("listitem")).toHaveCount(2)
  await expect(addedProjects.getByRole("button", { name: "dinocms", exact: true })).toBeFocused()
  const card = panel.getByRole("listitem").filter({ hasText: "rebase" })
  const more = card.getByRole("button", { name: "More options", exact: true })
  await more.click()
  await expect(menu.getByRole("menuitem")).toHaveText(["Edit", "Rename", "Clear notifications"])
  await menu.getByRole("menuitem", { name: "Edit", exact: true }).click()
  await expect(panel.getByRole("heading", { name: "rebase", exact: true })).toBeVisible()
  await settings.getByRole("button", { name: "Back to projects", exact: true }).click()

  await page.setViewportSize({ width: 600, height: 720 })
  // Each project card stays fully inside every horizontal clip ancestor.
  await expect
    .poll(() =>
      card.evaluate((row) => {
        const bounds = row.getBoundingClientRect()
        const clips = []

        for (let parent = row.parentElement; parent; parent = parent.parentElement) {
          if (getComputedStyle(parent).overflowX === "visible") continue
          const clip = parent.getBoundingClientRect()
          clips.push(bounds.left - clip.left, clip.right - bounds.right)
        }

        return Math.min(...clips)
      }),
    )
    .toBeGreaterThanOrEqual(4)
  await expect(panel).toHaveJSProperty("scrollWidth", await panel.evaluate((element) => element.clientWidth))
  await page.setViewportSize({ width: 1280, height: 720 })

  await more.click()
  await menu.getByRole("menuitem", { name: "Rename", exact: true }).click()
  const rename = panel.getByRole("textbox", { name: "Rename", exact: true })
  await expect(rename).toBeFocused()
  await rename.fill("Renamed project")

  const renamed = page.waitForRequest(
    (request) => request.method() === "PATCH" && new URL(request.url()).pathname === "/api/project/project-0",
  )

  await rename.press("Enter")
  expect((await renamed).postDataJSON()).toEqual({ name: "Renamed project" })
  await expect(panel.getByRole("button", { name: "Renamed project", exact: true })).toBeVisible()

  await panel.getByRole("button", { name: "Add project", exact: true }).click()
  const picker = page.getByRole("dialog", { name: "Open project", exact: true })
  await picker.getByRole("combobox").fill("/projects/added")
  await picker.getByRole("combobox").press("Enter")
  const select = picker.getByRole("button", { name: "Select folder", exact: true })
  await expect(select).toBeEnabled()
  await select.click()
  await expect(picker).toBeHidden()
  await expect(panel.getByRole("heading", { name: "added", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Home", exact: true }).click()
  await expect(page.locator('[data-component="home-project-row"]').filter({ hasText: "dinocms" })).toBeVisible()
})

test("a project rename that hangs keeps its field focused, and Escape cancels it without leaving settings", async ({
  page,
}) => {
  test.skip(true, "C1.2 hides this settings page")
  const { settings } = await open(page)
  const hold = await holdRoute(page, (url) => url.pathname === `/api/project/${projectID}`, { method: "PATCH" })
  await settings.getByRole("tab", { name: "Projects", exact: true }).click()
  const card = settings.getByRole("listitem").filter({ hasText: "Settings demo" })
  await card.getByRole("button", { name: "More options", exact: true }).click()
  await page.getByRole("menu").getByRole("menuitem", { name: "Rename", exact: true }).click()
  const rename = settings.getByRole("textbox", { name: "Rename", exact: true })
  await expect(rename).toBeFocused()
  await rename.fill("Renamed demo")
  await rename.press("Enter")
  await hold.arrived

  await expect(rename).toHaveAttribute("aria-busy", "true")
  await expect(rename).toHaveAttribute("readonly", "")
  await expect(rename).toBeFocused()
  await rename.press("Escape")
  await expect(card.getByRole("button", { name: "Settings demo", exact: true })).toBeFocused()
  await expect(settings).toBeVisible()
  hold.release()
})

test("project settings open as a nested view that keeps its route", async ({ page }) => {
  const { settings } = await open(page)
  await openProject(page)
  const trigger = settingsMenuTrigger(settings)

  if (await trigger.isVisible()) {
    await trigger.click()
    const menu = settingsMenu(settings)
    await expect(menu.getByRole("menuitemradio")).toHaveText(["General"])
    await page.keyboard.press("Escape")
    await expect(menu).toBeHidden()
  } else {
    await expect(settings.getByRole("tab", { name: "General", exact: true })).toBeVisible()
    await expect(settings.getByRole("tab", { name: "Extensions", exact: true })).toHaveCount(0)
    await expect(settings.getByRole("tab", { name: "Worktrees", exact: true })).toHaveCount(0)
    await expect(settings.getByRole("tab", { name: "Scripts", exact: true })).toHaveCount(0)
  }

  const menu = page.getByRole("menu")
  await settings.locator(".settings-tab-header").getByRole("button", { name: "More options", exact: true }).click()
  await expect(menu.getByRole("menuitem")).toHaveText(["Clear notifications"])
  // Escape must reach the menu, not the settings screen behind it.
  await expect.poll(() => menu.evaluate((element) => element.contains(document.activeElement))).toBe(true)
  await page.keyboard.press("Escape")
  await expect(menu).toBeHidden()
  await expect(settings.getByRole("button", { name: "Back to settings", exact: true })).toBeVisible()

  const route = (url: URL) =>
    url.pathname === "/settings" &&
    url.searchParams.get("server") === SERVER &&
    url.searchParams.get("project") === directory &&
    !url.searchParams.has("tab")

  await expect(page).toHaveURL(route)
  await page.reload()
  await expect(settings.getByRole("heading", { name: "Settings demo", exact: true })).toBeVisible()
  await expect(page).toHaveURL(route)
  await page.keyboard.press("Escape")
  await expect(settings.getByRole("heading", { name: "General", exact: true, level: 2 })).toBeVisible()
})

// The desktop app reopens its last settings URL on launch, so a crash on this page would repeat on every restart.
test("a project whose folder is gone opens its settings with a notice", async ({ page }) => {
  await mockWorkspace(page, {
    name: "Settings demo",
    directory,
    provider: NO_PROVIDER,
    sessions: [],
    seed: { tabs: [] },
  })
  await mockMissingLocation(page, directory)

  await page.goto(`/settings?server=${encodeURIComponent(SERVER)}&project=${encodeURIComponent(directory)}&tab=general`)
  const settings = page.getByTestId("settings-screen")
  const notice = settings.getByRole("status").filter({ hasText: "Project folder not found" })
  await expect(settings.getByRole("textbox", { name: "Project name", exact: true })).toBeVisible()
  await expect(notice).toContainText(directory)
})

test("a project plugin list that fails to load offers Retry instead of an empty list", async ({ page }) => {
  test.skip(true, "C1.2 hides this settings page")
  const { settings } = await open(page)
  await openProject(page)
  const lists = { failing: true }

  // Only the project's list carries a location; the server-wide list still loads.
  await page.route(/\/api\/plugin\?.*location/, (route) =>
    route.fulfill(
      lists.failing
        ? {
            status: 500,
            json: { name: "UnknownError", data: { message: "config is invalid" } },
            headers: { "access-control-allow-origin": "*" },
          }
        : {
            json: {
              location: { directory },
              data: [{ id: "project-plugin", source: { type: "package", target: "project-plugin" } }],
            },
            headers: { "access-control-allow-origin": "*" },
          },
    ),
  )

  await settings.getByRole("tab", { name: "Extensions", exact: true }).click()
  await settings.getByRole("tab", { name: "Plugins", exact: true }).click()
  const panel = settings.getByRole("tabpanel", { name: "Plugins", exact: true })
  await expect(panel.getByRole("status")).toContainText("Could not load plugins")
  await expect(panel.getByText("No plugins yet", { exact: true })).toHaveCount(0)

  lists.failing = false
  await panel.getByRole("button", { name: "Try again", exact: true }).click()
  await expect(panel.getByText("project-plugin", { exact: true })).toBeVisible()
  await expect(panel.getByRole("status")).toHaveCount(0)
})

test("project extensions link Console MCPs and skills and offer sign-in as the server-wide page does", async ({
  page,
  context,
}) => {
  test.skip(true, "C1.2 hides this settings page")
  const consoleUrl = CONSOLE_URL
  await context.route("https://opencode.ai/console/**", (route) => route.fulfill({ body: "Console" }))

  const { settings } = await open(page, {
    configEntries: [
      {
        type: "document",
        info: {
          mcp: {
            servers: {
              slack: consoleGateway("slack"),
              github: consoleGateway("github", { protocol: "2026-07-28" }),
            },
          },
        },
      },
    ],
    mcp: [
      ...["figma", "github", "slack"].map((name) => ({
        name,
        status: { status: "connected" } satisfies McpServer["status"],
      })),
      { name: "stripe", integrationID: "stripe-oauth", status: { status: "needs_auth", error: "Sign in required" } },
    ],
    integrations: [
      consoleSignIn,
      {
        id: "stripe-oauth",
        name: "Stripe",
        methods: [{ id: "oauth", type: "oauth", label: "Sign in" }],
        connections: [],
        metadata: { source: "mcp" },
      },
    ],
    skills: [
      { id: "review", name: "Code review", path: "/home/test/.config/opencode/skills/review/SKILL.md", content: "x" },
      { id: "funnel", name: "Funnel analytics", path: "skill://funnel/SKILL.md", content: "x" },
    ],
  })

  await openProject(page)
  await settings.getByRole("tab", { name: "Extensions", exact: true }).click()

  // Console's servers are shared with every project, so they list under Shared.
  const mcps = settings.getByRole("tabpanel", { name: "MCPs", exact: true })
  await mcps.getByRole("button", { name: /^Shared/ }).click()
  await expect(mcps.getByRole("switch", { name: "figma", exact: true })).toBeVisible()
  // As on the server-wide page, a dot shows each status and the words stay for assistive technology.
  await expect(mcps.getByRole("switch", { name: "slack", exact: true })).toHaveAccessibleDescription("Connected")
  await expect(mcps.getByRole("switch", { name: "github", exact: true })).toHaveCount(0)
  await expect(mcps.getByRole("button", { name: "Manage figma in Console", exact: true })).toHaveCount(0)
  // A server that needs a sign-in asks for it in the switch's place, as on the server-wide page.
  await expect(mcps.getByRole("button", { name: "Sign in to stripe", exact: true })).toHaveText("Sign in")
  await expect(mcps.getByRole("switch", { name: "stripe", exact: true })).toHaveCount(0)

  const connection = page.waitForEvent("popup")
  await mcps.getByRole("button", { name: "Connect github in Console", exact: true }).click()
  await expect(await connection).toHaveURL(`${consoleUrl}/org_acme/extensions?connect=github`)

  const manage = page.waitForEvent("popup")
  await mcps.getByRole("button", { name: "Manage slack in Console", exact: true }).click()
  await expect(await manage).toHaveURL(`${consoleUrl}/org_acme/extensions/mcp/slack`)

  await settings.getByRole("tab", { name: "Skills", exact: true }).click()
  const skills = settings.getByRole("tabpanel", { name: "Skills", exact: true })
  await skills.getByRole("button", { name: /^Shared/ }).click()
  await expect(skills.getByText("Code review", { exact: true })).toBeVisible()
  await expect(skills.getByRole("button", { name: "Manage Code review in Console", exact: true })).toHaveCount(0)

  const skill = page.waitForEvent("popup")
  await skills.getByRole("button", { name: "Manage Funnel analytics in Console", exact: true }).click()
  await expect(await skill).toHaveURL(`${consoleUrl}/org_acme/extensions?kind=skills&search=funnel`)
})

test("a Console skill links to Console's home when no Console MCP names the workspace", async ({ page, context }) => {
  test.skip(true, "C1.2 hides this settings page")
  await context.route(`${CONSOLE_URL}**`, (route) => route.fulfill({ body: "Console" }))

  const { settings } = await open(page, {
    integrations: [consoleSignIn],
    skills: [{ id: "funnel", name: "Funnel analytics", path: "skill://funnel/SKILL.md", content: "x" }],
  })

  await settings.getByRole("tab", { name: "Extensions", exact: true }).click()
  await settings.getByRole("tab", { name: "Skills", exact: true }).click()

  const skill = page.waitForEvent("popup")
  await settings.getByRole("button", { name: "Manage Funnel analytics in Console", exact: true }).click()
  await expect(await skill).toHaveURL(CONSOLE_URL)
})

for (const field of [
  {
    name: "color",
    label: "",
    initial: "orange",
    next: "blue",
    patches: [{ icon: { color: "blue", override: "" } }, { icon: { color: "orange", override: "" } }],
  },
  {
    name: "name",
    label: "Project name",
    initial: "Settings demo",
    next: "Renamed project",
    patches: [{ name: "Renamed project" }, { name: "Settings demo" }],
  },
  {
    name: "startup script",
    label: "Worktree startup script",
    initial: "echo setup",
    next: "bun install",
    patches: [{ commands: { start: "bun install" } }, { commands: { start: "echo setup" } }],
  },
]) {
  test(`project autosave keeps the final ${field.name} when reverting during a save`, async ({ page }) => {
    const { settings } = await open(page, {
      project: { icon: { color: "orange" }, commands: { start: "echo setup" }, sandboxes },
    })

    await openProject(page)
    const hold = await holdRoute(page, (url) => url.pathname === `/api/project/${projectID}`, { method: "PATCH" })

    const edit = async (value: string) => {
      if (field.name === "color") {
        await settings.getByRole("button", { name: `Select ${value} color`, exact: true }).click()

        return
      }

      const input = settings.getByRole("textbox", { name: field.label, exact: true })
      await input.fill(value)
      await input.blur()
    }

    await edit(field.next)
    await hold.arrived
    await edit(field.initial)
    expect(hold.requests.map((request) => request.postDataJSON())).toEqual([field.patches[0]])
    hold.release()
    await expect.poll(() => hold.requests.map((request) => request.postDataJSON())).toEqual(field.patches)
    await expect(settings.locator('[aria-busy="true"]')).toHaveCount(0)

    await settings.getByRole("button", { name: "Back to settings", exact: true }).click()
    await openProject(page)

    if (field.name === "color") {
      await expect(settings.getByRole("button", { name: "Select orange color", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      )

      return
    }

    await expect(settings.getByRole("textbox", { name: field.label, exact: true })).toHaveValue(field.initial)
  })
}

test("clearing project fields sends explicit removal values", async ({ page }) => {
  const { settings } = await open(page)
  await openProject(page)
  const startup = settings.getByRole("textbox", { name: "Worktree startup script", exact: true })
  await expect(startup).toHaveValue("echo setup")
  const icon = settings.getByRole("button", { name: "Project icon", exact: true })
  await expect(icon.locator("img")).toHaveCount(1)
  const color = settings.getByRole("button", { name: "Select orange color", exact: true })

  for (const step of [
    {
      act: async () => {
        await startup.clear()
        await startup.blur()
      },
      patch: { commands: { start: "" } },
    },
    { act: () => icon.click(), patch: { icon: { color: "orange", override: "" } } },
    {
      act: async () => {
        await expect(color).toHaveAttribute("aria-pressed", "true")
        await color.click()
      },
      patch: { icon: { color: "", override: "" } },
    },
  ]) {
    const saved = patched(page)
    await step.act()
    expect((await saved).postDataJSON()).toEqual(step.patch)
    await expect(settings.locator('[aria-busy="true"]')).toHaveCount(0)
  }
})

test("Enter removes a custom project icon, and a failed save stays marked until it is sent again", async ({ page }) => {
  const { settings } = await open(page)
  await openProject(page)
  const icon = settings.getByRole("button", { name: "Project icon", exact: true })
  await expect(icon.locator("img")).toHaveCount(1)

  // Keyboard and touch users never hover, so activating the icon alone removes it.
  const cleared = patched(page)
  await icon.focus()
  await page.keyboard.press("Enter")
  expect((await cleared).postDataJSON()).toEqual({ icon: { color: "orange", override: "" } })
  await expect(icon.locator("img")).toHaveCount(0)
  await expect(settings.locator('[aria-busy="true"]')).toHaveCount(0)

  // Only the next save fails.
  let failed = false

  await page.route(new RegExp(`/api/project/${projectID}(\\?|$)`), (route) => {
    if (route.request().method() !== "PATCH" || failed) return route.fallback()
    failed = true

    return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "down" }) })
  })

  const blue = settings.getByRole("button", { name: "Select blue color", exact: true })
  const retry = settings.getByRole("button", { name: "Try again", exact: true })
  await blue.click()
  await expect(retry).toBeVisible()
  await expect(icon).toHaveAttribute("aria-invalid", "true")
  await expect(blue).toHaveAttribute("aria-pressed", "true")
  await expect(settings.locator('[aria-busy="true"]')).toHaveCount(0)

  const resent = patched(page)
  await retry.click()
  expect((await resent).postDataJSON()).toEqual({ icon: { color: "blue", override: "" } })
  await expect(retry).toHaveCount(0)
  await expect(icon).not.toHaveAttribute("aria-invalid")
})

test("shortcuts list conversation search once and unbind a shortcut while recording it", async ({ page }) => {
  // Opening Settings from Home also registers its Find command.
  const { settings } = await open(page)
  await openSettingsSection(settings, "Shortcuts")
  const search = settings.locator('[data-keybind-id="sessions.search"]')
  await expect(search).toHaveCount(1)
  await expect(search).toBeVisible()
  await expect(settings.locator('[data-keybind-id="permissions.autoaccept"]')).toHaveCount(0)

  const binding = settings.locator('[data-keybind-id="settings.open"]')
  const unbind = settings.getByRole("button", { name: "Unbind", exact: true })
  await expect(binding).toHaveText("Ctrl+,")
  await expect(unbind).toHaveCount(0)
  await binding.click()
  await expect(binding).toHaveText("Press keys")
  await unbind.click()
  await expect(binding).toHaveText("Unassigned")
  await expect(unbind).toHaveCount(0)
  // An unassigned shortcut has nothing to unbind.
  await binding.click()
  await expect(binding).toHaveText("Press keys")
  await expect(unbind).toHaveCount(0)
})

for (const own of [false, true]) {
  test(`shortcuts list a command that shares Close tab only with its own shortcut: ${own}`, async ({ page }) => {
    const { settings } = await open(page, {
      seed: { settings: { keybinds: own ? { "terminal.close": "ctrl+alt+e" } : {} } },
    })

    await openSettingsSection(settings, "Shortcuts")
    await expect(settings.locator('[data-keybind-id="terminal.new"]')).toBeVisible()
    await expect(settings.locator('[data-keybind-id="terminal.close"]')).toHaveText(own ? ["Ctrl+Alt+E"] : [])
  })
}

test("typing in the shortcut search while recording filters instead of binding the key", async ({ page }) => {
  const { settings } = await open(page)
  await openSettingsSection(settings, "Shortcuts")
  const binding = settings.locator('[data-keybind-id="tab.new"]')
  const shortcut = (await binding.textContent()) ?? ""
  await binding.click()
  await expect(binding).toHaveText("Press keys")

  const search = settings.getByRole("searchbox", { name: "Search shortcuts", exact: true })
  await search.click()
  await expect(binding).toHaveText(shortcut)
  // "t" still lists the row: its shortcut contains T.
  await page.keyboard.type("t")
  await expect(search).toHaveValue("t")
  await expect(binding).toHaveText(shortcut)
})

test("the new session shortcut waits for a shortcut recording, then leaves settings", async ({ page }) => {
  const { settings } = await open(page)
  await openSettingsSection(settings, "Shortcuts")
  const binding = settings.locator('[data-keybind-id="tab.new"]')
  await binding.click()
  await expect(binding).toHaveText("Press keys")
  await page.keyboard.press("Control+t")
  await expect(binding).toHaveText("Ctrl+T")
  await expect(page).toHaveURL("/settings?tab=shortcuts")
  const drawer = await openMobileTabs(page)
  await expect((drawer ?? page).locator("[data-titlebar-tab]")).toHaveCount(0)

  if (drawer) {
    await page.keyboard.press("Escape")
    await expect(drawer).toBeHidden()
  }

  await page.keyboard.press("Control+t")
  await expect(page).toHaveURL(/\/new-session\?draftId=.+$/)
  await expect(settings).toBeHidden()
  await expect(page.locator('[data-component="composer-editor"]')).toBeEditable()
  const draftTabs = (await openMobileTabs(page)) ?? page
  await expect(draftTabs.locator('[data-titlebar-tab][data-active="true"]')).toHaveCount(1)
})

test("single extension rows stay aligned when switching tabs", async ({ page }) => {
  test.skip(true, "C1.2 hides this settings page")

  const { settings } = await open(page, {
    mcp: [{ name: "demo-mcp", status: { status: "connected" } }],
    plugins: [
      {
        id: "demo-plugin",
        source: { type: "package", target: "demo-plugin" },
        features: {},
        state: { status: "active" },
      },
    ],
    skills: [
      {
        id: "demo-skill",
        name: "demo-skill",
        description: "Demo skill",
        path: "/skills/demo/SKILL.md",
        content: "Demo skill",
      },
    ],
  })

  await settings.getByRole("tab", { name: "Extensions", exact: true }).click()
  await expect(settings.getByRole("switch", { name: "demo-mcp", exact: true })).toBeChecked()
  const mcp = settings.getByRole("tabpanel", { name: "MCPs", exact: true }).locator(".settings-extension-row")
  await expect(mcp).toHaveCount(1)
  const bounds = await mcp.boundingBox()
  expect(bounds).not.toBeNull()

  for (const item of [
    { tab: "Plugins", name: "demo-plugin" },
    { tab: "Skills", name: "demo-skill" },
  ]) {
    await settings.getByRole("tab", { name: item.tab, exact: true }).click()
    const panel = settings.getByRole("tabpanel", { name: item.tab, exact: true })
    await expect(panel.getByText(item.name, { exact: true })).toBeVisible()
    const row = panel.locator(".settings-extension-row")
    await expect(row).toHaveCount(1)
    await expect.poll(() => row.boundingBox()).toEqual(bounds)
  }
})

test.describe("pages open before slow data", () => {
  test("worktrees", async ({ page }) => {
    test.skip(true, "C1.2 hides this settings page")
    const { settings } = await open(page)
    const inventory = await holdRoute(page, (url) => url.pathname === "/api/worktree", { method: "GET" })

    const sessions = await holdRoute(
      page,
      (url) => url.pathname === "/api/session" && url.searchParams.has("directory"),
    )

    await settings.getByRole("tab", { name: "Worktrees", exact: true }).click()
    await inventory.arrived
    await expect(settings.getByRole("heading", { name: "Worktrees", exact: true })).toBeVisible()
    await expect(settings.getByRole("button", { name: "Back to app" })).toBeVisible()
    await expect(settings.getByText("No worktrees", { exact: true })).toHaveCount(0)

    inventory.release()
    await expect(settings.getByText(sandboxes[0]!, { exact: true })).toBeVisible()
    await expect(settings.getByText("12 worktrees", { exact: true })).toBeVisible()
    // Home already listed this session; it renders while the directory reads are still held.
    await sessions.arrived
    await expect(settings.getByText("Workspace 1 session", { exact: true })).toBeVisible()
    sessions.release()

    const refresh = await holdRoute(page, (url) => url.pathname === "/api/worktree", { method: "GET" })
    await settings.getByRole("tab", { name: "General", exact: true }).click()
    await settings.getByRole("tab", { name: "Worktrees", exact: true }).click()
    await expect(settings.getByText("Workspace 1 session", { exact: true })).toBeVisible()
    refresh.release()
  })

  test("extensions", async ({ page }) => {
    test.skip(true, "C1.2 hides this settings page")

    const { settings } = await open(page, {
      mcp: [{ name: "demo-mcp", status: { status: "connected" } }],
      skills: [
        { id: "opencode", name: "OpenCode", path: "skill://opencode/SKILL.md", content: "OpenCode help" },
        { id: "plugin-skill", name: "Plugin skill", path: "skill://plugin-skill/SKILL.md", content: "Plugin help" },
      ],
    })

    const mcp = await holdRoute(page, (url) => url.pathname === "/api/mcp")
    await settings.getByRole("tab", { name: "Extensions", exact: true }).click()
    await mcp.arrived
    await expect(settings.getByRole("heading", { name: "Extensions", exact: true })).toBeVisible()
    await expect(settings.getByRole("button", { name: "Back to app" })).toBeVisible()
    mcp.release()
    await settings.getByRole("tab", { name: "MCPs", exact: true }).click()
    await expect(settings.getByRole("switch", { name: "demo-mcp" })).toBeChecked()
    // Without a Console sign-in, a virtual skill is never linked to Console.
    await settings.getByRole("tab", { name: "Skills", exact: true }).click()
    await expect(settings.getByText("OpenCode", { exact: true })).toBeVisible()
    await expect(settings.getByText("Plugin skill", { exact: true })).toBeVisible()
    await expect(settings.getByRole("button", { name: /in Console$/ })).toHaveCount(0)
  })

  test("extensions show MCP status dots with sign-in, error, and switch controls", async ({ page, context }) => {
    test.skip(true, "C1.2 hides this settings page")
    const error = "Connection closed: MCP server process exited with code 1"
    const signIns: string[] = []
    await context.route("https://auth.example.test/**", (route) => route.fulfill({ body: "Sign in" }))

    const { settings } = await open(page, {
      mcp: [
        { name: "blender", status: { status: "failed", error } },
        { name: "demo-mcp", status: { status: "connected" } },
        { name: "disabled-mcp", status: { status: "disabled" } },
        { name: "stripe", integrationID: "stripe-oauth", status: { status: "needs_auth", error: "Sign in required" } },
      ],
      integrations: [
        {
          id: "stripe-oauth",
          name: "Stripe",
          methods: [{ id: "oauth", type: "oauth", label: "Sign in" }],
          connections: [],
          metadata: { source: "mcp" },
        },
      ],
      onIntegrationOAuth: (input) => {
        signIns.push(input.integrationID)

        return { url: "https://auth.example.test/authorize" }
      },
    })

    await settings.getByRole("tab", { name: "Extensions", exact: true }).click()
    await settings.getByRole("tab", { name: "MCPs", exact: true }).click()
    // As in the MCPs dialog, a dot shows each status and the words stay for assistive technology.
    await expect(settings.getByRole("switch", { name: "demo-mcp" })).toBeChecked()
    await expect(settings.getByRole("switch", { name: "demo-mcp" })).toHaveAccessibleDescription("Connected")
    await expect(settings.getByRole("switch", { name: "disabled-mcp" })).toHaveAccessibleDescription("Disabled")
    await expect(settings.getByRole("switch", { name: "blender" })).toHaveAccessibleDescription("Failed")
    await expect(settings.getByRole("switch")).toHaveCount(3)

    const popup = page.waitForEvent("popup")
    const signIn = settings.getByRole("button", { name: "Sign in to stripe", exact: true })
    await expect(signIn).toHaveAttribute("data-variant", "ghost-muted")
    await expect(signIn.locator("svg")).toHaveCount(0)
    await signIn.click()
    await expect(await popup).toHaveURL("https://auth.example.test/authorize")
    expect(signIns).toEqual(["stripe-oauth"])

    const action = settings.getByRole("button", { name: "View error for blender", exact: true })
    await expect(action).toHaveText("View error")
    await expect(action).toHaveAttribute("data-variant", "ghost-muted")
    await action.click()
    const details = page.getByRole("dialog", { name: "blender", exact: true })
    await expect(details).toHaveAccessibleDescription("Connection failed")
    await expect(details.getByText(error, { exact: true })).toBeVisible()
  })

  test("extensions list Console MCPs and skills with local ones", async ({ page, context }) => {
    test.skip(true, "C1.2 hides this settings page")
    await context.route("https://opencode.ai/console/**", (route) => route.fulfill({ body: "Console" }))
    const consoleUrl = CONSOLE_URL

    const actions: string[] = []

    const { settings, push } = await open(page, {
      configEntries: [
        {
          type: "document",
          info: {
            mcp: {
              servers: {
                linear: consoleGateway("linear"),
                github: consoleGateway("github", { protocol: "2026-07-28" }),
                clickhouse: consoleGateway("clickhouse"),
              },
            },
          },
        },
        {
          type: "document",
          path: "/home/test/.config/opencode/loginom-ai-agent.json",
          info: { mcp: { servers: { linear: { type: "remote", url: "https://mcp.linear.app/mcp" } } } },
        },
      ],
      integrations: [consoleSignIn],
      mcp: ["figma", "linear", "github", "clickhouse"].map((name) => ({
        name,
        status: { status: "connected" } satisfies McpServer["status"],
      })),
      skills: [
        {
          id: "review",
          name: "Code review",
          path: "/home/test/.config/opencode/skills/review/SKILL.md",
          content: "Review code",
        },
        { id: "opencode", name: "OpenCode", path: "skill://opencode/SKILL.md", content: "OpenCode help" },
        { id: "report", name: "Report", path: "skill://report/SKILL.md", content: "Report bugs" },
        { id: "browser", name: "Browser", path: "skill://browser/SKILL.md", content: "Browser help" },
        { id: "funnel", name: "Funnel analytics", path: "skill://funnel/SKILL.md", content: "Analyze the funnel" },
      ],
      onMcpAction: (input) => {
        actions.push(`${input.server}:${input.action}`)
      },
    })

    await settings.getByRole("tab", { name: "Extensions", exact: true }).click()

    // One list: a name both configs define is one row, the user's server, with Console's link kept. A Console server
    // whose account isn't connected asks for the connection in the switch's place.
    await expect(settings.getByRole("switch")).toHaveCount(3)
    await expect(settings.getByRole("switch", { name: "linear", exact: true })).toBeChecked()
    await expect(settings.getByRole("switch", { name: "figma", exact: true })).toBeChecked()
    await expect(settings.getByRole("switch", { name: "github", exact: true })).toHaveCount(0)
    await expect(settings.getByRole("button", { name: "Manage linear in Console" })).toHaveText(
      "Replaces OpenCode Console",
    )
    await expect(settings.getByRole("button", { name: "Manage github in Console" })).toHaveText("github")
    await expect(settings.getByRole("button", { name: "Manage clickhouse in Console" })).toHaveText("clickhouse")
    await expect(settings.getByText("OpenCode Console", { exact: true })).toHaveCount(0)
    await expect(settings.getByRole("button", { name: "Manage figma in Console" })).toHaveCount(0)

    const connection = page.waitForEvent("popup")
    await settings.getByRole("button", { name: "Connect github in Console" }).click()
    await expect(await connection).toHaveURL(`${consoleUrl}/org_acme/extensions?connect=github`)

    const manage = page.waitForEvent("popup")
    await settings.getByRole("button", { name: "Manage linear in Console" }).click()
    await expect(await manage).toHaveURL(`${consoleUrl}/org_acme/extensions/mcp/linear`)

    const toggle = settings.getByRole("switch", { name: "clickhouse", exact: true })
    await toggle.press("Space")
    await expect(toggle).not.toBeChecked()
    expect(actions).toEqual(["clickhouse:disconnect"])
    const refreshed = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/config")
    await push([{ id: "evt_config_extensions", created: 1, type: "config.updated", data: {} }])
    await refreshed
    await expect(toggle).not.toBeChecked()

    // One sorted list: only a skill Console delivers links to Console, filtered to that skill.
    await settings.getByRole("tab", { name: "Skills", exact: true }).click()
    await expect(settings.locator(".settings-extension-name")).toHaveText([
      "Browser",
      "Code review",
      "Funnel analytics",
      "OpenCode",
      "Report",
    ])
    await expect(settings.getByRole("button", { name: /in Console$/ })).toHaveCount(1)

    const skill = page.waitForEvent("popup")
    await settings.getByRole("button", { name: "Manage Funnel analytics in Console", exact: true }).click()
    await expect(await skill).toHaveURL(`${consoleUrl}/org_acme/extensions?kind=skills&search=funnel`)
  })

  test("about names the product, credits OpenCode only in the notices and asks GitHub for nothing", async ({
    page,
  }) => {
    const { settings } = await open(page)

    // Upstream counted contributors from api.github.com when About opened; the product page sends no such request.
    const github = page
      .waitForRequest((request) => new URL(request.url()).hostname === "api.github.com", { timeout: 2_000 })
      .then(
        () => true,
        () => false,
      )

    await openSettingsSection(settings, "Help")
    const about = settings.locator(".settings-about-content")
    await expect(about.getByText("Loginom AI Agent", { exact: true })).toBeVisible()
    await expect(about.getByText("Loginom AI Agent — desktop assistant for Loginom workflows")).toHaveCount(0)
    await expect(about.getByRole("link")).toHaveCount(1)
    await expect(about.getByRole("link", { name: "loginom.ru", exact: true })).toHaveAttribute(
      "href",
      "https://loginom.ru/",
    )
    await expect(about).not.toContainText(/opencode|anomaly|missouri|london|without you/i)
    await expect(about.locator("img")).toHaveCount(0)
    expect(await github).toBe(false)

    await about.getByRole("button", { name: "Third-party notices", exact: true }).click()

    const opencode = page
      .getByRole("dialog")
      .locator(".settings-notice")
      .filter({ has: page.getByRole("link", { name: "OpenCode", exact: true }) })

    await expect(opencode.getByRole("link", { name: "OpenCode", exact: true })).toHaveAttribute(
      "href",
      "https://github.com/anomalyco/opencode",
    )
    await expect(opencode).toContainText("MIT License")
    await opencode.getByText("License text", { exact: true }).click()
    expect(await opencode.locator("pre").textContent()).toBe(
      await readFile(new URL("../../../../LICENSE", import.meta.url), "utf8"),
    )
  })
})

test("the version's Copied tooltip closes when another settings page opens", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  const { settings } = await open(page)
  await page.route(contributors, (route) => route.abort("failed"))
  await openSettingsSection(settings, "Help")
  await settings.getByRole("button", { name: "Copy", exact: true }).click()
  const tooltip = page.getByRole("tooltip")
  await expect(tooltip).toHaveText("Copied")
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/^Version /)

  await openSettingsSection(settings, "General")
  await expect(tooltip).toBeHidden()
})

test("worktrees follow inventory events, wait for session counts, and delete by project", async ({ page }) => {
  test.skip(true, "C1.2 hides this settings page")
  const empty = `${directory}/empty-workspace`
  const discovered = `${directory}/discovered-workspace`

  const inventory: WorktreeDirectory[] = [
    { directory },
    ...[...sandboxes, empty].map((item) => ({ directory: item, strategy: "git" })),
  ]

  const view = await open(page, {
    project: { sandboxes: [...sandboxes, empty] },
    worktrees: () => inventory,
    onWorktreeRemove: (body) => {
      inventory.splice(
        inventory.findIndex((item) => item.directory === body.directory),
        1,
      )
    },
  })

  const settings = view.settings

  // Holding every directory would fill the request budget; hold only the worktree without sessions.
  const sessions = await holdRoute(
    page,
    (url) => url.pathname === "/api/session" && url.searchParams.get("directory") === empty,
  )

  await settings.getByRole("tab", { name: "Worktrees", exact: true }).click()
  const row = settings.locator(".settings-workspaces-row").filter({ has: page.getByLabel(empty, { exact: true }) })
  await expect(row).toContainText("Loading messages")
  await settings.getByRole("button", { name: "More options", exact: true }).click()
  await expect(page.getByRole("menuitem", { name: "Delete worktrees without sessions", exact: true })).toHaveCount(0)
  await page.keyboard.press("Escape")
  sessions.release()
  await expect(row).toContainText("0 sessions")

  const listed = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/worktree" && response.request().method() === "GET",
  )

  const read = page.waitForResponse((response) => {
    const url = new URL(response.url())

    return url.pathname === "/api/session" && url.searchParams.get("directory") === discovered
  })

  // Home never listed this session, so only the new worktree's directory read can show it.
  view.sessions.push(session({ id: "ses_discovered", directory: discovered, title: "Discovered session", projectID }))
  inventory.push({ directory: discovered, strategy: "git" })
  // SAFETY: a worktree.updated event carries only the project ID, which is all the app reads from it.
  await view.push([
    { id: "evt_settings_worktree_updated", created: Date.now(), type: "worktree.updated", data: { projectID } },
  ] as OpenCodeEvent[])
  expect((await listed).ok()).toBe(true)
  await expect(settings.getByText(discovered, { exact: true })).toBeVisible()
  expect((await read).ok()).toBe(true)
  await expect(settings.getByText("Discovered session", { exact: true })).toBeVisible()

  await openProject(page)
  await settings.getByRole("tab", { name: "Worktrees", exact: true }).click()
  await settings.getByRole("button", { name: "Delete “workspace-1”?", exact: true }).click()

  const deleting = page.waitForRequest(
    (request) => new URL(request.url()).pathname === "/api/worktree" && request.method() === "DELETE",
  )

  await page
    .getByRole("dialog", { name: "Delete “workspace-1”?", exact: true })
    .getByRole("button", { name: "Delete worktree", exact: true })
    .click()
  const request = await deleting
  expect(new URL(request.url()).searchParams.has("location[directory]")).toBe(false)
  expect(request.postDataJSON()).toEqual({ projectID, directory: sandboxes[0], force: true })
  await expect(settings.getByText("13 worktrees", { exact: true })).toBeVisible()
  await settings.getByRole("button", { name: "Back to projects", exact: true }).click()
  await settings.getByRole("tab", { name: "Worktrees", exact: true }).click()
  await expect(settings.getByText("13 worktrees", { exact: true })).toBeVisible()
  await expect(settings.getByLabel(sandboxes[0]!, { exact: true })).toHaveCount(0)
})

test("a failed worktree delete restores its row, and the next confirmation still deletes it", async ({ page }) => {
  test.skip(true, "C1.2 hides this settings page")

  const inventory: WorktreeDirectory[] = [
    { directory },
    ...sandboxes.map((item) => ({ directory: item, strategy: "git" })),
  ]

  const removals = { failing: true, requests: 0 }

  const { settings } = await open(page, {
    worktrees: () => inventory,
    onWorktreeRemove: (body) => {
      inventory.splice(
        inventory.findIndex((item) => item.directory === body.directory),
        1,
      )
    },
  })

  // The first removal fails at once, so its dialog is still closing when the row comes back.
  await page.route(/\/api\/worktree(?:\?|$)/, (route) => {
    if (route.request().method() !== "DELETE") return route.fallback()
    removals.requests += 1

    if (!removals.failing) return route.fallback()
    removals.failing = false

    return route.fulfill({ status: 500, json: { name: "UnknownError", data: { message: "worktree is locked" } } })
  })

  await settings.getByRole("tab", { name: "Worktrees", exact: true }).click()
  await expect(settings.getByText("12 worktrees", { exact: true })).toBeVisible()
  const trash = settings.getByRole("button", { name: "Delete “workspace-1”?", exact: true })

  const confirm = page
    .getByRole("dialog", { name: "Delete “workspace-1”?", exact: true })
    .getByRole("button", { name: "Delete worktree", exact: true })

  await trash.click()
  await confirm.click()
  await expect(page.getByText("Failed to delete worktree", { exact: true })).toBeVisible()
  await expect(trash).toBeEnabled()
  await expect(settings.getByLabel(sandboxes[0]!, { exact: true })).toBeVisible()
  expect(removals.requests).toBe(1)

  await trash.click()
  await confirm.click()
  await expect(settings.getByText("11 worktrees", { exact: true })).toBeVisible()
  await expect(settings.getByLabel(sandboxes[0]!, { exact: true })).toHaveCount(0)
  expect(removals.requests).toBe(2)
})

test("a failed worktree check offers Retry, and the passing retry enables Delete", async ({ page }) => {
  test.skip(true, "C1.2 hides this settings page")

  const inventory: WorktreeDirectory[] = [
    { directory },
    ...sandboxes.map((item) => ({ directory: item, strategy: "git" })),
  ]

  const { settings } = await open(page, {
    worktrees: () => inventory,
    onWorktreeRemove: (body) => {
      inventory.splice(
        inventory.findIndex((item) => item.directory === body.directory),
        1,
      )
    },
  })

  const checks = { failing: true }

  await page.route(/\/api\/vcs\/status(\?|$)/, (route) =>
    checks.failing
      ? route.fulfill({
          status: 500,
          json: { name: "UnknownError", data: { message: "git is busy" } },
          headers: { "access-control-allow-origin": "*" },
        })
      : route.fallback(),
  )

  await settings.getByRole("tab", { name: "Worktrees", exact: true }).click()
  await expect(settings.getByText("12 worktrees", { exact: true })).toBeVisible()
  await settings.getByRole("button", { name: "Delete “workspace-1”?", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Delete “workspace-1”?", exact: true })
  const remove = dialog.getByRole("button", { name: "Delete worktree", exact: true })
  const retry = dialog.getByRole("button", { name: "Try again", exact: true })
  await expect(dialog.getByText("Unable to verify git status.", { exact: true })).toBeVisible()
  await expect(remove).toBeDisabled()

  checks.failing = false
  await retry.click()
  await expect(remove).toBeEnabled()
  await expect(retry).toHaveCount(0)
  await expect(dialog.getByText("Unable to verify git status.", { exact: true })).toHaveCount(0)
  await remove.click()
  await expect(settings.getByText("11 worktrees", { exact: true })).toBeVisible()
})

test.describe("worktrees prefetch", () => {
  const other = project({ id: "proj_other", directory: "/repo/other", name: "Other project" })

  for (const interaction of ["hover", "focus"] as const) {
    test(`project Worktrees ${interaction} prefetches only its inventory and reuses the request`, async ({ page }) => {
      test.skip(true, "C1.2 hides this settings page")
      const { settings } = await open(page)
      await page.route(
        (url) => url.pathname === "/api/project",
        (route) => route.fulfill({ json: [project({ id: projectID, directory, sandboxes }), other] }),
      )
      const refreshes: string[] = []
      const sessions: string[] = []
      page.on("request", (request) => {
        const url = new URL(request.url())

        if (url.pathname === "/api/worktree/refresh") refreshes.push(request.postDataJSON().projectID)

        if (url.pathname === "/api/session" && url.searchParams.has("directory"))
          sessions.push(url.searchParams.get("directory")!)
      })
      await openProject(page)
      const inventory = await holdRoute(page, (url) => url.pathname === "/api/worktree", { method: "GET" })
      const calls = () => inventory.requests.map((request) => new URL(request.url()).searchParams.get("projectID"))
      const worktrees = settings.getByRole("tab", { name: "Worktrees", exact: true })
      await expect(worktrees).toBeEnabled()
      await worktrees[interaction]()
      await inventory.arrived
      await expect(worktrees).toHaveAttribute("aria-selected", "false")
      expect(calls()).toEqual([projectID])
      expect(sessions).toEqual([])

      if (interaction === "hover") {
        const finished = page.waitForEvent(
          "requestfinished",
          (request) => new URL(request.url()).pathname === "/api/worktree",
        )

        inventory.release()
        await finished
      }

      await worktrees.click()
      await expect(worktrees).toHaveAttribute("aria-selected", "true")
      inventory.release()
      await expect(settings.getByText("12 worktrees", { exact: true })).toBeVisible()
      expect(calls()).toEqual([projectID])
      expect(refreshes).toEqual([projectID])
      await expect.poll(() => sessions.toSorted()).toEqual(sandboxes.toSorted())
    })
  }

  test("server Worktrees hover only prefetches metadata", async ({ page }) => {
    test.skip(true, "C1.2 hides this settings page")
    const { settings } = await open(page)

    const calls = { projects: 0, worktrees: new Array<string>(), refreshes: new Array<string>() }

    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/worktree/refresh")
        calls.refreshes.push(request.postDataJSON().projectID)
    })
    await page.route(
      (url) => url.pathname === "/api/project",
      async (route) => {
        calls.projects += 1
        await route.fulfill({ json: [project({ id: projectID, directory, sandboxes }), other] })
      },
    )
    await page.route(
      (url) => url.pathname === "/api/worktree",
      async (route) => {
        const requested = new URL(route.request().url()).searchParams.get("projectID") ?? ""
        calls.worktrees.push(requested)

        if (requested === other.id) return route.fulfill({ json: [{ directory: other.worktree }] })
        await route.fallback()
      },
    )
    const worktrees = settings.getByRole("tab", { name: "Worktrees", exact: true })

    const fetched = page.waitForEvent(
      "requestfinished",
      (request) => new URL(request.url()).pathname === "/api/project",
    )

    await worktrees.hover()
    await fetched
    await worktrees.focus()
    await expect(worktrees).toHaveAttribute("aria-selected", "false")
    expect(calls).toEqual({ projects: 1, worktrees: [], refreshes: [] })

    await worktrees.click()
    await expect(settings.getByText("12 worktrees", { exact: true })).toBeVisible()
    expect(calls.projects).toBe(1)
    expect(calls.worktrees.toSorted()).toEqual([projectID, other.id].toSorted())
    expect(calls.refreshes).toEqual([])
  })
})

const lsp: ConfigEntry[] = [
  {
    type: "document",
    path: "/config/loginom-ai-agent.json",
    info: { lsp: { typescript: { command: ["typescript-language-server", "--stdio"], extensions: [".ts", ".tsx"] } } },
  },
  {
    type: "document",
    path: `${directory}/loginom-ai-agent.jsonc`,
    info: { lsp: { typescript: { disabled: true }, rust: { command: ["rust-analyzer"], extensions: [".rs"] } } },
  },
]

for (const row of ["configured", "disabled", "failure"] as const) {
  test(`project LSPs: ${row}`, async ({ page }) => {
    test.skip(true, "C1.2 hides this settings page")
    const { settings } = await open(page)
    await openProject(page)
    await settings.getByRole("tab", { name: "Extensions", exact: true }).click()
    const state = { fail: row === "failure" }
    const gate = Promise.withResolvers<void>()
    await page.route(
      (url) => url.pathname === "/api/config",
      async (route) => {
        await gate.promise

        if (state.fail) return route.fulfill({ status: 404, json: {} })
        await route.fulfill({ json: row === "disabled" ? [{ type: "document", info: { lsp: false } }] : lsp })
      },
    )
    const requested = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/config")
    await settings.getByRole("tab", { name: "LSPs", exact: true }).click()
    expect(new URL((await requested).url()).searchParams.get("location[directory]")).toBe(directory)
    const panel = settings.getByRole("tabpanel", { name: "LSPs", exact: true })
    await expect(panel.getByText("Loading", { exact: true })).toBeVisible()
    gate.resolve()

    if (row === "disabled") {
      await expect(panel.getByText("Language servers disabled", { exact: true })).toBeVisible()
      await expect(panel.locator(".project-settings-extension-row")).toHaveCount(0)

      return
    }

    if (row === "failure") {
      await expect(panel.getByText("Could not load language server configuration", { exact: true })).toBeVisible()
      state.fail = false
      await panel.getByRole("button", { name: "Retry", exact: true }).click()
    }

    const rows = panel.locator(".project-settings-extension-row")
    await expect(rows.filter({ hasText: "typescript" })).toContainText("Disabled in config")
    await expect(rows.filter({ hasText: "typescript" })).toContainText(".ts, .tsx")
    await expect(rows.filter({ hasText: "rust" })).toContainText("Enabled in config")
    await expect(panel.getByRole("switch")).toHaveCount(0)
  })
}

// Zen and the Console account share the id `opencode`: the provider comes from models.dev, the
// integration carries the account sign-in.
for (const row of [
  { name: "a fresh install offers the Console sign-in", paid: false, connections: [], console: true },
  {
    name: "a stored Zen API key keeps the Console sign-in",
    paid: true,
    connections: [{ type: "credential", id: "cred_v1", label: "API key", method: "key" }],
    console: true,
  },
  {
    name: "a Console account hides the sign-in row",
    paid: true,
    connections: [{ type: "credential", id: "cred_account", label: "Clara Team", method: "oauth" }],
    console: false,
  },
] satisfies { name: string; paid: boolean; connections: ConnectionInfo[]; console: boolean }[]) {
  test(`providers: ${row.name}`, async ({ page }) => {
    const { settings } = await open(page, {
      provider: {
        all: [
          {
            id: "opencode",
            name: "OpenCode Zen",
            models: {
              "claude-sonnet-4-6": {
                id: "claude-sonnet-4-6",
                name: "Claude Sonnet 4.6",
                cost: { input: row.paid ? 3 : 0, output: 0 },
              },
            },
          },
        ],
        connected: ["opencode"],
        default: {},
      },
      integrations: [
        {
          id: "opencode",
          name: "OpenCode Console",
          methods: [
            { id: "device", type: "oauth", label: "OpenCode Console account" },
            { type: "key", label: "API key (service account)" },
          ],
          connections: row.connections,
        },
        { id: "opencode-go", name: "OpenCode Go", methods: [{ type: "key" }], connections: [] },
        { id: "anthropic", name: "Anthropic", methods: [{ type: "key" }], connections: [] },
      ],
    })

    await openSettingsSection(settings, "Providers")
    await expect(settings.getByRole("heading", { name: "Popular providers" })).toBeVisible()
    const connected = settings.locator('[data-component="connected-providers-section"]')

    if (row.paid) await expect(connected.getByText("OpenCode Zen", { exact: true })).toBeVisible()

    if (!row.paid) await expect(settings.getByText("No connected providers")).toBeVisible()
    // Anthropic only exists in the integration fixture, so its row proves the integration list has loaded.
    await expect(settings.getByText("Anthropic", { exact: true })).toBeVisible()
    await expect(settings.getByText("OpenCode Console", { exact: true })).toHaveCount(row.console ? 1 : 0)
  })
}

const consoleIntegrations = [
  {
    id: "opencode",
    name: "OpenCode Console",
    methods: [
      { id: "device", type: "oauth", label: "OpenCode Console account" },
      { type: "key", label: "API key (service account)" },
    ],
    connections: [],
  },
  { id: "opencode-go", name: "OpenCode Go", methods: [{ type: "key" }], connections: [] },
] satisfies IntegrationInfo[]

test("providers: Escape restores focus to the same Connect button after a catalog refresh", async ({ page }) => {
  let consoleName = "OpenCode Console"

  const { settings } = await open(page, {
    integrations: () =>
      consoleIntegrations.map((integration) =>
        integration.id === "opencode" ? { ...integration, name: consoleName } : integration,
      ),
  })

  await openSettingsSection(settings, "Providers")

  const connect = settings
    .locator(".settings-provider-row", { hasText: consoleName })
    .getByRole("button", { name: "Connect", exact: true })

  const original = await connect.elementHandle()
  await connect.click()
  const methods = page.getByRole("dialog", { name: "Connect OpenCode Console", exact: true })
  await expect(methods.getByRole("button", { name: "OpenCode Console account", exact: true })).toBeVisible()

  consoleName = "OpenCode Console (refreshed)"
  await page.keyboard.press("Escape")
  await expect(methods).toBeHidden()
  await expect(settings.getByText(consoleName, { exact: true })).toBeVisible()
  await expect.poll(() => original?.evaluate((button) => button === document.activeElement)).toBe(true)

  await page.keyboard.press("Escape")
  await expect(settings).toBeHidden()
})

test("providers: OpenCode Console signs in from its method list", async ({ page, context }) => {
  const url = "https://auth.example.test/device?user_code=ABCD-EFGH"
  await context.route("https://auth.example.test/**", (route) => route.fulfill({ body: "Sign in" }))
  const { settings } = await open(page, { integrations: consoleIntegrations, onIntegrationOAuth: () => ({ url }) })

  await openSettingsSection(settings, "Providers")
  await settings
    .locator(".settings-provider-row", { hasText: "OpenCode Console" })
    .getByRole("button", { name: "Connect", exact: true })
    .click()
  const methods = page.getByRole("dialog", { name: "Connect OpenCode Console", exact: true })
  // The methods come from the integration in the TUI's order: sign-ins first, API keys last.
  await expect(methods.locator('[data-action="provider-connect-method"]')).toHaveText([
    "OpenCode Console account",
    "API key (service account)",
  ])

  const popup = page.waitForEvent("popup")
  await methods.getByRole("button", { name: "OpenCode Console account", exact: true }).click()
  await expect(await popup).toHaveURL(url)

  const signIn = page.getByRole("dialog", { name: "Connecting to OpenCode Console", exact: true })
  await expect(signIn.getByRole("group", { name: "Device code: ABCD-EFGH", exact: true })).toBeVisible()
  await expect(signIn.getByRole("button", { name: "Copy sign-in link", exact: true })).toBeVisible()
})

test("providers: a device code names the page that asks for it", async ({ page, context }) => {
  const url = "https://auth.example.test/codex/device"
  await context.route("https://auth.example.test/**", (route) => route.fulfill({ body: "Sign in" }))

  const { settings } = await open(page, {
    integrations: [
      {
        id: "openai",
        name: "OpenAI",
        methods: [
          { id: "device", type: "oauth", label: "Device code" },
          { type: "key", label: "API key" },
        ],
        connections: [],
      },
    ],
    onIntegrationOAuth: () => ({ url, instructions: "Enter code: ABCD-EFGH" }),
  })

  await openSettingsSection(settings, "Providers")
  await settings
    // The row of a custom server names OpenAI too.
    .locator(".settings-provider-row", { has: page.getByText("OpenAI", { exact: true }) })
    .getByRole("button", { name: "Connect", exact: true })
    .click()
  await page.getByRole("dialog").getByRole("button", { name: "Device code", exact: true }).click()
  const signIn = page.getByRole("dialog")
  await expect(signIn.getByRole("textbox", { name: "Confirmation code" })).toHaveValue("ABCD-EFGH")
  await expect(signIn.getByText(`Open ${url} and enter this code there.`, { exact: true })).toBeVisible()
})

test("providers: the closed network offers nothing it blocks and keeps a saved connection removable", async ({ page }) => {
  let saved = true
  let allowed = false

  const { settings, push } = await open(page, {
    // What the service lists in the closed network: a program of this computer, a connection it blocks and that can
    // still be removed, and what the administrator allowed.
    integrations: () => [
      { id: "lmstudio", name: "LMStudio", methods: [{ type: "key" as const }], connections: [] },
      ...(allowed ? [{ id: "mistral", name: "Mistral", methods: [{ type: "key" as const }], connections: [] }] : []),
      ...(saved
        ? [
            {
              id: "anthropic",
              name: "Anthropic",
              methods: [{ type: "key" as const }],
              connections: [{ type: "credential" as const, id: "crd_closed", label: "Work", method: "key" as const }],
              metadata: { modelUseDenied: true, networkClosed: true },
            },
          ]
        : []),
    ],
    onRpc: (request) =>
      request.rpcID === "loginom.network" ? { output: { network: { mode: "closed" } } } : undefined,
    onCredentialRemove: () => void (saved = false),
  })

  await openSettingsSection(settings, "Providers")

  await expect(
    settings.getByText(
      "Cloud providers are unavailable in the closed network. Connect your own server, or ask your administrator to allow a provider's address.",
      { exact: true },
    ),
  ).toBeVisible()
  const blocked = settings.getByRole("group", { name: "Anthropic", exact: true })
  await expect(blocked).toContainText("Unavailable in the closed network")
  // The only offer left is the company's own server.
  await expect(settings.getByRole("button", { name: "Connect", exact: true })).toHaveCount(1)
  await expect(settings.locator('[data-component="connected-providers-section"]')).toContainText("Custom server")
  // Nothing more stands behind the list, and a list of nothing has no heading.
  await expect(settings.getByRole("heading", { name: "Popular providers", exact: true })).toHaveCount(0)
  await expect(settings.getByRole("button", { name: "Show more providers", exact: true })).toHaveCount(0)
  allowed = true
  await blocked.getByRole("button", { name: "Disconnect", exact: true }).click()
  await expect.poll(() => saved).toBe(false)
  await push([
    { id: "evt_integration", created: 1_700_000_001_000, location: { directory }, type: "integration.updated", data: {} },
  ])
  await expect(blocked).toHaveCount(0)
  // A provider the administrator allowed is offered in the list itself, popular or not.
  await expect(settings.locator(".settings-provider-row", { hasText: "Mistral" })).toBeVisible()
  await expect(settings.getByRole("heading", { name: "Allowed by your administrator", exact: true })).toBeVisible()
  await expect(settings.getByRole("heading", { name: "Popular providers", exact: true })).toHaveCount(0)
  await expect(settings.getByText("LMStudio", { exact: true })).toHaveCount(0)
  await expect(settings.getByRole("button", { name: "Show more providers", exact: true })).toHaveCount(0)
})

for (const outcome of ["cancelled", "denied", "pending"] as const) {
  test(`providers: Escape closes Console OAuth and Settings after ${outcome} and lost focus`, async ({
    page,
    context,
  }) => {
    const url = "https://auth.example.test/device?user_code=ABCD-EFGH"
    const error = outcome === "denied" ? "access_denied" : "Authorization cancelled"
    let returned = false
    await page.setViewportSize({ width: 1440, height: 900 })
    await context.route("https://auth.example.test/**", (route) => route.fulfill({ body: "Device sign-in" }))

    const { settings } = await open(page, {
      integrations: consoleIntegrations,
      onIntegrationOAuth: () => ({ url }),
      onIntegrationOAuthStatus: () =>
        returned && outcome !== "pending" ? { status: "failed", message: error } : "pending",
    })

    await settings.getByRole("tab", { name: "Providers", exact: true }).click()

    const connect = settings
      .locator(".settings-provider-row", { hasText: "OpenCode Console" })
      .getByRole("button", { name: "Connect", exact: true })

    await connect.click()
    const popup = context.waitForEvent("page")
    await page.getByRole("button", { name: "OpenCode Console account", exact: true }).click()
    const signInPage = await popup
    await expect(signInPage).toHaveURL(url)
    const dialog = page.getByRole("dialog")
    await expect(dialog.getByRole("group", { name: "Device code: ABCD-EFGH", exact: true })).toBeVisible()
    await signInPage.close()
    await page.bringToFront()
    returned = true

    if (outcome !== "pending") {
      const message =
        outcome === "denied" ? "Access was denied in Console. Try again when you're ready to connect." : error

      await expect(dialog.getByText(message, { exact: true })).toBeVisible()
    }

    // Returning from an external browser can leave the app without an active control.
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    })
    await expect(dialog).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    await expect(settings).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(settings).toBeHidden()
  })
}

for (const catalog of ["delayed", "empty"] as const) {
  test(`providers: Escape closes Settings after connecting an OpenRouter key when the catalog is ${catalog}`, async ({
    page,
  }) => {
    let saved = false
    let published = catalog === "empty"

    const { settings } = await open(page, {
      provider: () =>
        saved
          ? {
              all: [
                {
                  id: "openrouter",
                  name: "OpenRouter",
                  models: catalog === "empty" ? {} : { test: { id: "test", name: "Test model" } },
                },
              ],
              connected: published ? ["openrouter"] : [],
              default: {},
            }
          : NO_PROVIDER,
      integrations: [{ id: "openrouter", name: "OpenRouter", methods: [{ type: "key" }], connections: [] }],
      onConnectKey: () => {
        saved = true
      },
    })

    await openSettingsSection(settings, "Providers")

    const connect = settings
      .locator(".settings-provider-row", { hasText: "OpenRouter" })
      .getByRole("button", { name: "Connect", exact: true })

    await connect.click()
    const dialog = page.getByRole("dialog")
    await dialog.getByPlaceholder("API key").fill("sk-fixture")
    await dialog.getByRole("button", { name: "Continue", exact: true }).click()

    if (catalog === "delayed") {
      await expect(dialog.getByText("Test model", { exact: true })).toBeVisible()
      const refresh = await holdRoute(page, /\/api\/provider(\?|$)/, { method: "GET" })

      try {
        await page.keyboard.press("Escape")
        await expect(dialog).toBeHidden()
        await refresh.arrived
        await expect(connect).toBeFocused()
        published = true
      } finally {
        refresh.release()
      }
    } else {
      await expect(page.getByText("OpenRouter connected", { exact: true })).toBeVisible()
      await expect(dialog).toBeHidden()
    }

    const row = settings.getByRole("group", { name: "OpenRouter", exact: true })
    await expect(row).toBeVisible()
    await expect(connect).toHaveCount(0)
    await expect(row).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(settings).toBeHidden()
  })
}

for (const platform of ["Web", "Desktop"] as const) {
  for (const width of [1440, 390]) {
    test(`providers: two Escapes close Console OAuth and Settings in ${platform} (${width}px)`, async ({
      page,
      context,
    }, testInfo) => {
      const url = "https://auth.example.test/device?user_code=ABCD-EFGH"
      let authorized = false
      await page.setViewportSize({ width, height: 900 })
      await context.route("https://auth.example.test/**", (route) => route.fulfill({ body: "Device sign-in" }))

      const workspace = await mockWorkspace(page, {
        name: "Settings demo",
        directory,
        provider: () =>
          authorized
            ? {
                all: [
                  { id: "opencode", integrationID: "opencode", name: "Workspace / OpenCode", models: {} },
                  { id: "console-google", integrationID: "opencode", name: "Workspace / Google", models: {} },
                ],
                connected: ["opencode", "console-google"],
                default: {},
              }
            : NO_PROVIDER,
        integrations: () =>
          consoleIntegrations.map((integration) =>
            integration.id === "opencode" && authorized
              ? {
                  ...integration,
                  connections: [{ type: "credential", id: "cred_console", label: "Workspace", method: "oauth" }],
                }
              : integration,
          ),
        onIntegrationOAuth: () => ({ url }),
        onIntegrationOAuthStatus: () => (authorized ? "complete" : "pending"),
      })

      await page.goto(
        platform === "Desktop"
          ? `/e2e/utils/settings-wsl.html?${new URLSearchParams({ server: workspace.server, mode: "ready", path: "/" })}`
          : "/",
      )

      if (width === 390) await page.getByRole("button", { name: "Tabs", exact: true }).click()
      await page.getByRole("button", { name: "Settings", exact: true }).click()

      const settings = page.getByTestId("settings-screen")

      if (width === 390) {
        await settings.getByRole("button", { name: "General", exact: true }).click()
        await page.getByRole("menuitemradio", { name: "Providers", exact: true }).click()
      } else {
        await settings.getByRole("tab", { name: "Providers", exact: true }).click()
      }

      const connect = settings
        .locator(".settings-provider-row", { hasText: "OpenCode Console" })
        .getByRole("button", { name: "Connect", exact: true })

      await connect.click()
      const methods = page.getByRole("dialog", { name: "Connect OpenCode Console", exact: true })
      const popup = context.waitForEvent("page")
      await methods.getByRole("button", { name: "OpenCode Console account", exact: true }).click()
      const signInPage = await popup
      await expect(signInPage).toHaveURL(url)

      const signIn = page.getByRole("dialog", { name: "Connecting to OpenCode Console", exact: true })
      await expect(signIn.getByRole("group", { name: "Device code: ABCD-EFGH", exact: true })).toBeVisible()
      await signInPage.close()
      authorized = true

      const dialog = page.getByRole("dialog")
      await expect(dialog.getByText("OpenCode connected", { exact: true })).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath("console-oauth-complete.png") })
      await page.keyboard.press("Escape")
      await expect(dialog).toBeHidden()

      const connected = settings.locator('[data-component="connected-providers-section"]')
      const row = connected.locator('[data-provider-id="opencode"]')
      await expect(row.getByText("OpenCode Console", { exact: true })).toBeVisible()
      await expect(connect).toHaveCount(0)
      await expect(row).toBeFocused()
      await page.screenshot({ path: testInfo.outputPath("console-connected-focus.png") })

      await page.keyboard.press("Escape")
      await expect(settings).toBeHidden()
    })
  }
}

for (const width of [1280, 480]) {
  test(`providers: Desktop completes device sign-in without a Console return link (${width}px)`, async ({
    page,
    context,
  }) => {
    const url = "https://auth.example.test/device?user_code=ABCD-EFGH&client_id=opencode-cli"
    let authorized = false
    await context.route("https://auth.example.test/**", (route) => route.fulfill({ body: "Device sign-in" }))
    await mockOpenCodeServer(page, {
      directory,
      project: project({ id: projectID, directory, name: "Settings demo" }),
      provider: () =>
        authorized
          ? {
              all: [{ id: "console-google", integrationID: "opencode", name: "Workspace / Google", models: {} }],
              connected: ["console-google"],
              default: {},
            }
          : NO_PROVIDER,
      sessions: [],
      pageMessages: () => ({ items: [] }),
      integrations: consoleIntegrations,
      onIntegrationOAuth: () => ({ url }),
      onIntegrationOAuthStatus: () => (authorized ? "complete" : "pending"),
    })
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/e2e/utils/settings-wsl.html?${new URLSearchParams({ server: SERVER, mode: "ready" })}`)

    const settings = page.getByTestId("settings-screen")

    if (width === 480) {
      await settings.getByRole("button", { name: "General", exact: true }).click()
      await page.getByRole("menuitemradio", { name: "Providers", exact: true }).click()
    } else {
      await settings.getByRole("tab", { name: "Providers", exact: true }).click()
    }

    await settings
      .locator(".settings-provider-row", { hasText: "OpenCode Console" })
      .getByRole("button", { name: "Connect", exact: true })
      .click()
    const methods = page.getByRole("dialog", { name: "Connect OpenCode Console", exact: true })
    const popup = context.waitForEvent("page")
    await methods.getByRole("button", { name: "OpenCode Console account", exact: true }).click()
    await expect(await popup).toHaveURL(url)

    const signIn = page.getByRole("dialog", { name: "Connecting to OpenCode Console", exact: true })
    await expect(signIn.getByRole("group", { name: "Device code: ABCD-EFGH", exact: true })).toBeVisible()
    authorized = true
    await expect(page.getByText("OpenCode Console connected", { exact: true })).toBeVisible()
  })
}

test("providers: OpenCode Go connects with its own methods, not the Console sign-in", async ({ page }) => {
  const attempts: string[] = []

  const { settings } = await open(page, {
    integrations: consoleIntegrations,
    onIntegrationOAuth: (input) => {
      attempts.push(input.integrationID)

      return { url: "https://auth.example.test/device?user_code=ABCD-EFGH" }
    },
  })

  await openSettingsSection(settings, "Providers")
  await settings
    .locator(".settings-provider-row", { hasText: "OpenCode Go" })
    .getByRole("button", { name: "Connect", exact: true })
    .click()
  const dialog = page.getByRole("dialog", { name: "Connect OpenCode Go", exact: true })
  await expect(dialog.getByPlaceholder("API key")).toBeVisible()
  expect(attempts).toEqual([])
})

test("providers: a rejected API key shows the server error and can be sent again", async ({ page }) => {
  const keys: unknown[] = []

  const { settings } = await open(page, {
    integrations: [{ id: "openrouter", name: "OpenRouter", methods: [{ type: "key" }], connections: [] }],
    onConnectKey: (input) => {
      keys.push(input.body)

      return { error: "Invalid API key" }
    },
  })

  await openSettingsSection(settings, "Providers")
  await settings
    .locator(".settings-provider-row", { hasText: "OpenRouter" })
    .getByRole("button", { name: "Connect", exact: true })
    .click()
  const dialog = page.getByRole("dialog", { name: "Connect OpenRouter", exact: true })
  const submit = dialog.getByRole("button", { name: "Continue", exact: true })
  await dialog.getByPlaceholder("API key").fill("sk-bad")
  await submit.click()

  await expect(dialog.getByRole("alert")).toHaveText("Invalid API key")
  await expect(dialog.getByPlaceholder("API key")).toHaveValue("sk-bad")
  await expect(submit).toBeEnabled()
  expect(keys).toEqual([expect.objectContaining({ key: "sk-bad" })])
})

test("providers: Back during a pending API key request does not report the provider as connected", async ({ page }) => {
  const keys: string[] = []

  const { settings } = await open(page, {
    integrations: [
      {
        id: "openrouter",
        name: "OpenRouter",
        methods: [
          { id: "oauth", type: "oauth", label: "Sign in" },
          { type: "key", label: "API key" },
        ],
        connections: [],
      },
    ],
    onConnectKey: (input) => {
      keys.push(input.integrationID)
    },
  })

  const held = await holdRoute(page, /\/api\/integration\/openrouter\/connect\/key(\?|$)/, { method: "POST" })
  await openSettingsSection(settings, "Providers")
  await settings
    .locator(".settings-provider-row", { hasText: "OpenRouter" })
    .getByRole("button", { name: "Connect", exact: true })
    .click()
  const dialog = page.getByRole("dialog", { name: "Connect OpenRouter", exact: true })
  await dialog.getByRole("button", { name: "API key", exact: true }).click()
  await dialog.getByPlaceholder("API key").fill("sk-late")
  await dialog.getByRole("button", { name: "Continue", exact: true }).click()
  await held.arrived
  await expect(dialog.getByRole("button", { name: "Continue", exact: true })).toBeDisabled()

  await dialog.getByRole("button", { name: "Navigate back", exact: true }).click()
  await expect(dialog.getByRole("button", { name: "Sign in", exact: true })).toBeVisible()

  // The server still saves the key, so its late success reloads the catalogs without leaving the method list.
  const synced = page.waitForResponse(/\/api\/model(\?|$)/)
  held.release()
  await synced
  expect(keys).toEqual(["openrouter"])
  await expect(page.getByText("OpenRouter connected", { exact: true })).toHaveCount(0)
  await dialog.getByRole("button", { name: "API key", exact: true }).click()
  await expect(dialog.getByPlaceholder("API key")).toHaveValue("")
})

test("providers: the free model picker lists Go without a subscription offer", async ({ page }, info) => {
  const narrow = (page.viewportSize()?.width ?? 1440) < 768
  const view = await openSession(page, { name: "FreeTier", integrations: consoleIntegrations })
  await expect(view.editor).toBeVisible()
  await page.locator('[data-action="composer-model"]').click()
  const models = page.getByRole("dialog", { name: "Select model", exact: true })

  if (narrow) {
    const drawer = models.locator('[data-slot="model-selector-drawer"]')
    await expect(drawer.getByRole("heading", { name: "OpenCode Free", exact: true })).toBeVisible()
    await expect(drawer.getByRole("button", { name: "Test Free", exact: true })).toBeVisible()
    const go = drawer.getByRole("button", { name: "OpenCode Go", exact: true })
    await expectTargetSize(go)
    await go.scrollIntoViewIfNeeded()
    await expect(go).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: info.outputPath("free-model-picker-390.png"), animations: "disabled" })
    await go.click()
    await expect(models).toBeHidden()
    const setup = page.getByRole("dialog", { name: "Connect OpenCode Go", exact: true })
    await expect(setup.getByPlaceholder("API key")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(setup).toBeHidden()
    await expect(page.locator('[data-action="composer-model"]')).toBeFocused()
    await page.locator('[data-action="composer-model"]').click()
    await drawer.getByRole("button", { name: "Connect model…", exact: true }).click()
  } else {
    await expect(models.getByText("Free models provided by OpenCode", { exact: true })).toBeVisible()
    await expect(models.getByRole("button", { name: "OpenCode Go", exact: true })).toBeVisible()
    await page.screenshot({ path: info.outputPath("free-model-picker-1440.png"), animations: "disabled" })
    await models.getByRole("button", { name: "More providers", exact: true }).click()
  }

  const providers = page.getByRole("dialog", { name: "Connect provider", exact: true })
  await expect(providers).toContainText("Connect a provider to use its models in Loginom AI Agent.")
  await expect(providers.getByText("OpenCode Go", { exact: true })).toBeVisible()
})

for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`providers: the model picker offers only permitted providers at ${viewport.width}px`, async ({ page }, info) => {
    await page.setViewportSize(viewport)

    const view = await openSession(page, {
      name: "ManagedProviders",
      provider: NO_PROVIDER,
      seed: { locale: "ru" },
      integrations: [
        { id: "openai", name: "OpenAI", methods: [{ type: "key" }], connections: [] },
        {
          id: "anthropic",
          name: "Anthropic",
          methods: [{ type: "key" }],
          connections: [],
          metadata: { modelUseDenied: true },
        },
        { id: "google", name: "Google", methods: [{ type: "key" }], connections: [], metadata: { modelUseDenied: true } },
      ],
    })

    await expect(view.editor).toBeVisible()

    await page.locator('[data-action="composer-model"]').click()
    const models = page.getByRole("dialog", { name: "Выбрать модель", exact: true })

    await expect(models.getByRole("button", { name: "OpenAI", exact: true })).toBeVisible()
    await expect(models.locator("[data-provider-id]")).toHaveCount(1)

    if (viewport.width === 1280) {
      await page.screenshot({ path: info.outputPath("model-policy-1280.png"), animations: "disabled" })
    }

    await models
      .getByRole("button", { name: viewport.width === 1280 ? "Ещё провайдеры" : "Подключить модель…", exact: true })
      .click()
    const providers = page.getByRole("dialog", { name: "Подключить провайдера", exact: true })
    const openAI = providers.getByRole("button", { name: "OpenAI", exact: true })
    await expect(openAI).toBeVisible()
    await expect(providers.getByRole("button", { name: "Anthropic", exact: true })).toHaveCount(0)
    await expect(providers.getByRole("button", { name: "Google", exact: true })).toHaveCount(0)

    if (viewport.width === 390) {
      await page.screenshot({ path: info.outputPath("model-policy-390.png"), animations: "disabled" })
    }

    await openAI.click()
    await expect(page.getByRole("dialog", { name: "Подключить OpenAI", exact: true })).toBeVisible()
  })
}

test("providers: a policy edit refreshes the open picker and disables its old keyboard selection", async ({ page }) => {
  const narrow = (page.viewportSize()?.width ?? 1440) < 768
  const openAI = { id: "openai", name: "OpenAI", methods: [{ type: "key" }], connections: [] } satisfies IntegrationInfo
  let denied = false

  const view = await openSession(page, {
    name: "ProviderPolicyUpdate",
    integrations: () => [{ ...openAI, metadata: { modelUseDenied: denied } }],
  })

  await page.locator('[data-action="composer-model"]').click()
  const models = page.getByRole("dialog", { name: "Select model", exact: true })
  await models.getByRole("button", { name: narrow ? "Connect model…" : "More providers", exact: true }).click()
  const picker = page.getByRole("dialog", { name: "Connect provider", exact: true })
  const provider = picker.getByRole("button", { name: "OpenAI", exact: true })
  const search = picker.getByRole("searchbox", { name: "Search providers" })

  await search.fill("OpenAI")
  await expect(provider).toBeVisible()
  await search.press("ArrowDown")
  await expect(provider).toBeFocused()

  const changePolicy = async (value: boolean) => {
    denied = value

    await view.push([
      {
        id: value ? "evt_providers_denied" : "evt_providers_allowed",
        created: Date.now(),
        type: "provider.updated",
        location: { directory: view.directory },
        data: {},
      },
    ])
  }

  await changePolicy(true)
  await expect(provider).toHaveCount(0)
  await search.press("Enter")
  await expect(picker).toBeVisible()

  await changePolicy(false)
  await expect(provider).toBeVisible()
  await provider.click()
  await expect(page.getByRole("dialog", { name: "Connect OpenAI", exact: true })).toBeVisible()
})

for (const surface of ["settings", "connect dialog"]) {
  test(`providers: ${surface} offers custom setup after the Location plugin activates`, async ({ page }) => {
    let active = false

    const coldResponse = () =>
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/rpc/loginom.model-server/catalogAvailable" &&
          response.status() === 400,
      )

    const { settings, push } = await open(page, {
      integrations: [{ id: "openai", name: "OpenAI", methods: [{ type: "key" }], connections: [] }],
      onRpc: ({ rpcID, method }) => {
        if (rpcID === "loginom.model-server" && method === "catalogAvailable")
          return active ? { output: { ok: true, value: true, connectAllowed: true } } : { unavailable: "rpc" }
      },
    })

    const coldSettings = coldResponse()
    await openSettingsSection(settings, "Providers")
    await coldSettings

    if (surface === "connect dialog") {
      const coldDialog = coldResponse()
      await settings.getByRole("button", { name: "Show more providers", exact: true }).click()
      await coldDialog
    }

    active = true
    await push([
      { id: "evt_model_server_plugin_active", created: 1, type: "plugin.updated", location: { directory }, data: {} },
    ])
    const view = surface === "settings" ? settings : page.getByRole("dialog", { name: "Connect provider", exact: true })
    await expect(view.getByText("Custom server (OpenAI-compatible)", { exact: true })).toBeVisible()
  })

  test(`providers: ${surface} hides custom setup when policy denies it`, async ({ page }) => {
    let connectAllowed = true

    const { settings, push } = await open(page, {
      integrations: [{ id: "openai", name: "OpenAI", methods: [{ type: "key" }], connections: [] }],
      onRpc: ({ rpcID, method }) => {
        if (rpcID !== "loginom.model-server" || method !== "catalogAvailable") return

        if (connectAllowed) return { output: { ok: true, value: true } }

        return { output: { ok: true, value: true, connectAllowed } }
      },
    })

    await openSettingsSection(settings, "Providers")

    if (surface === "connect dialog")
      await settings.getByRole("button", { name: "Show more providers", exact: true }).click()

    const view = surface === "settings" ? settings : page.getByRole("dialog", { name: "Connect provider", exact: true })
    const customServer = view.getByText("Custom server (OpenAI-compatible)", { exact: true })
    await expect(customServer).toBeVisible()

    connectAllowed = false
    await push([{ id: "evt_custom_server_denied", created: 1, type: "config.updated", location: { directory }, data: {} }])
    await expect(customServer).toHaveCount(0)
    await expect(view.getByText("OpenAI", { exact: true })).toBeVisible()
  })
}

test("providers: settings and the connect dialog list popular providers in the same order", async ({ page }) => {
  const popular = [
    { id: "opencode", name: "OpenCode Console" },
    { id: "opencode-go", name: "OpenCode Go" },
    { id: "openai", name: "OpenAI" },
    { id: "github-copilot", name: "GitHub Copilot" },
    { id: "anthropic", name: "Anthropic" },
    { id: "google", name: "Google" },
  ]

  const { settings } = await open(page, {
    integrations: popular.toReversed().map((item) => ({ ...item, methods: [{ type: "key" }], connections: [] })),
    onRpc: ({ rpcID, method }) =>
      rpcID === "loginom.model-server" && method === "catalogAvailable"
        ? { output: { ok: true, value: true } }
        : undefined,
  })

  const names = popular.map((item) => item.name)

  await openSettingsSection(settings, "Providers")

  const section = settings.locator(".settings-section").filter({
    has: page.getByRole("heading", { name: "Popular providers", exact: true }),
  })

  await expect(section.locator(".settings-provider-name")).toHaveText(names)

  await settings.getByRole("button", { name: "Show more providers", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Connect provider", exact: true })
  await expect(dialog.getByRole("region", { name: "Popular", exact: true }).locator("[data-provider-id]")).toHaveText(
    names,
  )
  await expect(
    dialog.getByRole("region", { name: "Services", exact: true }).getByText("Custom server (OpenAI-compatible)", {
      exact: true,
    }),
  ).toBeVisible()
})

test("providers: an open dialog reacts to catalog changes across an event stream reconnect", async ({ page }) => {
  const transport = await installSseTransport(page, { server: SERVER })
  let catalogAvailable = false

  const { settings } = await open(page, {
    integrations: [{ id: "openai", name: "OpenAI", methods: [{ type: "key" }], connections: [] }],
    onRpc: ({ rpcID, method }) =>
      rpcID === "loginom.model-server" && method === "catalogAvailable"
        ? { output: { ok: true, value: catalogAvailable } }
        : undefined,
  })

  const first = await transport.waitForConnection()
  expect(await page.evaluate(() => navigator.onLine)).toBe(true)
  await openSettingsSection(settings, "Providers")
  await settings.getByRole("button", { name: "Show more providers", exact: true }).click()

  const dialog = page.getByRole("dialog", { name: "Connect provider", exact: true })
  const rows = dialog.locator("[data-provider-id]")
  const customServer = "Custom server (OpenAI-compatible)"

  await expect(rows).toHaveText([customServer, "OpenAI"])

  let availabilityEventID = 0

  const publishAvailability = (available: boolean) => {
    catalogAvailable = available

    return transport.send({
      id: `evt_model_catalog_available_${++availabilityEventID}`,
      created: 1,
      type: "rpc.loginom.model-server.catalogAvailabilityChanged",
      location: { directory },
      data: { available },
    })
  }

  await publishAvailability(true)
  await expect(rows).toHaveText(["OpenAI", customServer])

  catalogAvailable = false
  await transport.disconnect()
  await transport.waitForConnection({ after: first.id })
  await expect(rows).toHaveText([customServer, "OpenAI"])

  await publishAvailability(true)
  await expect(rows).toHaveText(["OpenAI", customServer])
  await publishAvailability(false)
  await expect(rows).toHaveText([customServer, "OpenAI"])
})

test("providers: the Russian dialog lists other providers and warns when saving a short key", async ({ page }) => {
  const address = "http://127.0.0.1:8000/v1"
  await mockWorkspace(page, {
    name: "Настройки",
    directory,
    seed: { locale: "ru" },
    onRpc: ({ rpcID, method, body }) => {
      if (rpcID !== "loginom.model-server") return

      switch (method) {
        case "catalogAvailable":
          return { output: { ok: true, value: true } }
        case "discover":
          if (!Schema.is(Schema.Struct({ input: Schema.Struct({ address: Schema.Literal(address), key: Schema.String }) }))(body))
            return { output: { ok: false, issue: "modelServerAddressNotAllowed", allowed: ["http://model.example:8000"] } }

          return { output: { ok: true, value: ["alpha"] } }
        case "save":
          expect(body).toMatchObject({ input: { address, key: "1234567", models: ["alpha"] } })

          return { output: { ok: true, value: { providerID: `loginom-model-server-${"1".repeat(64)}` } } }
      }
    },
  })

  await page.goto("/settings")
  const settings = page.getByTestId("settings-screen")
  const width = page.viewportSize()?.width ?? 1280

  if (width < 800) {
    await settings.getByRole("button", { name: "Общие", exact: true }).click()
    await page.getByRole("menuitemradio", { name: "Провайдеры", exact: true }).click()
  } else {
    await settings.getByRole("tab", { name: "Провайдеры", exact: true }).click()
  }

  await settings.getByRole("button", { name: "Показать больше провайдеров", exact: true }).click()

  const title = "Свой сервер (OpenAI-совместимый)"
  const picker = page.getByRole("dialog", { name: "Подключить провайдера", exact: true })

  await picker.getByRole("region", { name: "Остальные", exact: true }).getByText(title, { exact: true }).click()

  const form = page.getByRole("dialog", { name: title, exact: true })
  await expect(
    form.getByText("Сервер принимает запросы в том же формате, что и OpenAI.", { exact: false }),
  ).toBeVisible()
  await form.getByLabel("Адрес", { exact: true }).fill("http://other.example/v1")
  await form.getByRole("button", { name: "Найти модели", exact: true }).click()
  await expect(form.getByRole("alert")).toHaveText(
    "Закрытый контур не пускает к http://other.example. Разрешены: http://model.example:8000. Изменить список может администратор.",
  )
  await form.getByLabel("Адрес", { exact: true }).fill(address)
  const key = form.getByLabel("Ключ API (необязательно)", { exact: true })
  await expect(key).toHaveAccessibleDescription("Если сервер требует ключ, возьмите его в настройках сервера или у его администратора.")
  await key.fill("1234567")
  await form.getByRole("button", { name: "Найти модели", exact: true }).click()
  await expect(form.getByRole("radio", { name: "alpha", exact: true })).toBeChecked()
  await form.getByRole("button", { name: "Подключить", exact: true }).click()
  const notice = page.getByText("Короткий ключ может быть виден в тексте ошибки", { exact: true })
  await expect(notice).toBeVisible()
  await expect.poll(() => notice.evaluate((element) => element.getBoundingClientRect().top)).toBeLessThan(160)
})

test("providers: Escape cancels custom server removal before closing Settings", async ({ page }) => {
  const providerID = `loginom-model-server-${"1".repeat(64)}`

  const { settings } = await open(page, {
    provider: { all: [{ id: providerID, name: "Local server", models: {} }], connected: [providerID], default: {} },
  })

  await openSettingsSection(settings, "Providers")
  const row = settings.locator(".settings-provider-row", { hasText: "Local server" })
  await row.getByRole("button", { name: "Remove server", exact: true }).click()
  const confirmation = page.getByRole("dialog", { name: "Remove server", exact: true })
  await expect(confirmation).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(confirmation).toBeHidden()
  await expect(row).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(settings).toBeHidden()
})

test("providers: a partial custom server removal explains the failure and can be retried", async ({ page }) => {
  const providerID = `loginom-model-server-${"1".repeat(64)}`
  let attempts = 0

  const { settings } = await open(page, {
    provider: () =>
      attempts < 2
        ? { all: [{ id: providerID, name: "Local server", models: {} }], connected: [providerID], default: {} }
        : NO_PROVIDER,
    onRpc: ({ rpcID, method, body }) => {
      if (rpcID !== "loginom.model-server" || method !== "remove") return

      expect(body).toEqual({ input: { providerID } })
      attempts++

      return attempts === 1
        ? { output: { ok: false, issue: "modelServerRemoveProfileFailed" } }
        : { output: { ok: true, value: true } }
    },
  })

  await openSettingsSection(settings, "Providers")

  const row = settings.locator(".settings-provider-row", { hasText: "Local server" })
  await row.getByRole("button", { name: "Remove server", exact: true }).click()
  await page
    .getByRole("dialog", { name: "Remove server", exact: true })
    .getByRole("button", { name: "Remove server", exact: true })
    .click()

  const partial = page.getByRole("dialog", { name: "The key was removed, but the settings could not be saved." })
  await partial.getByRole("button", { name: "Try again", exact: true }).click()
  await expect(row).toHaveCount(0)
  expect(attempts).toBe(2)
})

test("providers: the connect dialog lists connected providers and manages their accounts", async ({ page }) => {
  const accounts = [
    { type: "credential", id: "cred_work", label: "Work", method: "key" },
    { type: "credential", id: "cred_personal", label: "Personal", method: "key" },
  ] satisfies ConnectionInfo[]

  const state = { active: "cred_work" }
  const activated: string[] = []

  const { settings } = await open(page, {
    integrations: () => [
      {
        id: "openai",
        name: "OpenAI",
        methods: [{ type: "key", label: "API key" }],
        connections: accounts.toSorted((a, b) => Number(b.id === state.active) - Number(a.id === state.active)),
      },
      { id: "anthropic", name: "Anthropic", methods: [{ type: "key", label: "API key" }], connections: [] },
      {
        id: "linear",
        name: "Linear",
        methods: [{ id: "oauth", type: "oauth", label: "Sign in" }],
        connections: [],
        metadata: { source: "mcp" },
      },
    ],
    onCredentialActivate: (credentialID) => {
      activated.push(credentialID)
      state.active = credentialID
    },
    onCredentialUpdate: (credentialID, body) => {
      const account = accounts.find((item) => item.id === credentialID)

      if (account && body.label) account.label = body.label
    },
  })

  await openSettingsSection(settings, "Providers")
  await settings.getByRole("button", { name: "Show more providers", exact: true }).click()
  const dialog = page.getByRole("dialog")
  const openai = dialog.locator('[data-provider-id="openai"]')
  await expect(openai.locator('[data-slot="provider-connected"]')).toHaveText("Work")
  await expect(
    dialog.locator('[data-provider-id="anthropic"]').locator('[data-slot="provider-connected"]'),
  ).toHaveCount(0)
  // MCP servers connect from the MCPs dialog and settings, not here.
  await expect(dialog.locator('[data-provider-id="linear"]')).toHaveCount(0)
  await expect(dialog.getByText("MCP", { exact: true })).toHaveCount(0)
  const container = page.locator('[data-slot="dialog-container"]')
  await expect.poll(async () => (await container.boundingBox())?.height).toBe(512)
  const picker = await container.boundingBox()
  await openai.click()

  await expect(page.getByRole("dialog", { name: "OpenAI", exact: true })).toBeVisible()
  // The provider step fits its content below the list's top edge.
  await expect.poll(async () => (await container.boundingBox())?.height).toBeLessThan(picker!.height)
  expect((await container.boundingBox())?.y).toBe(picker!.y)
  const list = dialog.getByRole("radiogroup", { name: "Connected accounts", exact: true })
  await expect(list.getByRole("radio", { name: "Work", exact: true })).toHaveAttribute("aria-checked", "true")
  // Rows keep their order when the active account changes.
  await expect(list.getByRole("radio")).toHaveText(["Personal", "Work"])
  await list.getByRole("radio", { name: "Personal", exact: true }).click()
  await expect(list.getByRole("radio", { name: "Personal", exact: true })).toHaveAttribute("aria-checked", "true")
  await expect(list.getByRole("radio")).toHaveText(["Personal", "Work"])
  expect(activated).toEqual(["cred_personal"])

  await list.getByRole("button", { name: "Personal options", exact: true }).click()
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click()
  const name = list.getByRole("textbox", { name: "Account name", exact: true })
  await expect(name).toBeFocused()
  await expect(name).toHaveValue("Personal")
  await name.fill("Home")
  await name.press("Enter")
  await expect(list.getByRole("radio")).toHaveText(["Home", "Work"])
  await expect(list.getByRole("radio", { name: "Home", exact: true })).toHaveAttribute("aria-checked", "true")

  await list.getByRole("button", { name: "Home options", exact: true }).click()
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click()
  await name.fill("Ignored")
  await name.press("Escape")
  await expect(list.getByRole("radio")).toHaveText(["Home", "Work"])
  await expect(page.getByRole("dialog", { name: "OpenAI", exact: true })).toBeVisible()

  const workOptions = list.getByRole("button", { name: "Work options", exact: true })
  const removeWork = page.getByRole("menuitem", { name: "Remove", exact: true })
  await workOptions.click()
  await expect(removeWork).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(removeWork).toBeHidden()
  await expect(page.getByRole("dialog", { name: "OpenAI", exact: true })).toBeVisible()
  await expect(workOptions).toBeFocused()
  await workOptions.click()
  await removeWork.click()
  await expect(dialog.getByText("Remove Work?", { exact: true })).toBeVisible()

  const removed = page.waitForRequest(
    (request) => request.method() === "DELETE" && new URL(request.url()).pathname === "/api/credential/cred_work",
  )

  await dialog.getByRole("button", { name: "Remove", exact: true }).click()
  await removed

  await dialog.getByRole("button", { name: "Add account", exact: true }).click()
  await expect(dialog.getByPlaceholder("API key")).toBeVisible()
  await dialog.getByRole("button", { name: "Navigate back", exact: true }).click()
  await expect(list).toBeVisible()
})

test("providers: Escape closes Work options first after the open menu loses focus", async ({ page }) => {
  const account = { type: "credential", id: "cred_work", label: "Work", method: "key" } satisfies ConnectionInfo
  await mockWorkspace(page, {
    name: "Settings demo",
    integrations: [{ id: "openai", name: "OpenAI", methods: [{ type: "key" }], connections: [account] }],
  })

  await page.goto("/settings?tab=providers")
  const settings = page.getByTestId("settings-screen")
  const showMore = settings.getByRole("button", { name: "Show more providers", exact: true })
  await showMore.click()
  await page.getByRole("dialog").locator('[data-provider-id="openai"]').click()

  const dialog = page.getByRole("dialog", { name: "OpenAI", exact: true })
  const workOptions = dialog.getByRole("button", { name: "Work options", exact: true })
  await workOptions.click()
  const menu = page.getByRole("menu")
  await expect(menu).toBeFocused()
  await menu.blur()
  await expect(page.locator("body")).toBeFocused()
  await expect(menu).toBeVisible()

  await page.keyboard.press("Escape")
  await expect(menu).toBeHidden()
  await expect(dialog).toBeVisible()
  await expect(workOptions).toBeFocused()

  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await expect(showMore).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(settings).toBeHidden()
})

test("providers: adding an account starts a lone method once", async ({ page, context }) => {
  await context.route("https://auth.example.test/**", (route) => route.fulfill({ body: "Sign in" }))
  const attempts: string[] = []

  const { settings } = await open(page, {
    integrations: [
      ...consoleIntegrations.filter((integration) => integration.id !== "opencode-go"),
      {
        id: "opencode-go",
        name: "OpenCode Go",
        methods: [{ type: "key" }],
        connections: [{ type: "credential", id: "cred_go", label: "Go key", method: "key" }],
      },
      {
        id: "github-copilot",
        name: "GitHub Copilot",
        methods: [{ id: "device", type: "oauth", label: "GitHub" }],
        connections: [{ type: "credential", id: "cred_gh", label: "Octocat", method: "oauth" }],
      },
    ],
    onIntegrationOAuth: (input) => {
      attempts.push(input.integrationID)

      return { url: "https://auth.example.test/device?user_code=GH12-3456" }
    },
  })

  await openSettingsSection(settings, "Providers")
  await settings.getByRole("button", { name: "Show more providers", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await dialog.locator('[data-provider-id="opencode-go"]').click()
  await dialog.getByRole("button", { name: "Add account", exact: true }).click()
  await expect(dialog.getByPlaceholder("API key")).toBeVisible()
  expect(attempts).toEqual([])

  await dialog.getByRole("button", { name: "Navigate back", exact: true }).click()
  await expect(dialog.getByRole("radio", { name: "Go key", exact: true })).toBeVisible()
  await dialog.getByRole("button", { name: "Connect provider", exact: true }).click()
  await dialog.locator('[data-provider-id="github-copilot"]').click()
  const popup = page.waitForEvent("popup")
  await dialog.getByRole("button", { name: "Add account", exact: true }).click()
  await popup
  await expect.poll(() => attempts).toEqual(["github-copilot"])
  expect(attempts).toEqual(["github-copilot"])
})

test("providers: Back from a pending sign-in cancels it and lets a backdrop click close the list", async ({
  page,
  context,
}) => {
  await context.route("https://auth.example.test/**", (route) => route.fulfill({ body: "Sign in" }))
  const cancelled: string[] = []

  const { settings } = await open(page, {
    integrations: [
      {
        id: "github-copilot",
        name: "GitHub Copilot",
        methods: [{ id: "device", type: "oauth", label: "GitHub" }],
        connections: [],
      },
    ],
    onIntegrationOAuth: () => ({ url: "https://auth.example.test/device?user_code=GH12-3456" }),
    onIntegrationOAuthCancel: (attemptID) => cancelled.push(attemptID),
  })

  await openSettingsSection(settings, "Providers")
  await settings.getByRole("button", { name: "Show more providers", exact: true }).click()
  const dialog = page.getByRole("dialog")
  const popup = page.waitForEvent("popup")
  await dialog.locator('[data-provider-id="github-copilot"]').click()
  await popup
  await expect(dialog.getByText("Waiting for authorization…", { exact: true })).toBeVisible()

  await dialog.getByRole("button", { name: "Navigate back", exact: true }).click()
  await expect(dialog.locator('[data-provider-id="github-copilot"]')).toBeVisible()
  await expect.poll(() => cancelled).toEqual(["con_mock_1"])

  // The page corner is outside the dialog, so the click lands on the backdrop.
  await page.mouse.click(8, 8)
  await expect(dialog).toHaveCount(0)
})

test("providers: Back from a Claude Agent check started by Add account returns to its accounts", async ({ page }) => {
  const { settings } = await open(page, {
    integrations: [
      {
        id: "claude-agent",
        name: "Claude Agent",
        methods: [{ id: "claude-login", type: "external", label: "Claude Code login (claude auth login)" }],
        connections: [{ type: "credential", id: "cred_claude", label: "Claude Code", method: "external" }],
      },
    ],
  })

  const held = await holdRoute(page, /\/api\/integration\/claude-agent\/connect\/external(\?|$)/, { method: "POST" })
  await openSettingsSection(settings, "Providers")
  await settings.getByRole("button", { name: "Show more providers", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await dialog.locator('[data-provider-id="claude-agent"]').click()
  await dialog.getByRole("button", { name: "Add account", exact: true }).click()
  await dialog.getByRole("button", { name: "Check again", exact: true }).click()
  await held.arrived
  await expect(dialog.getByText("Checking Claude Code…", { exact: true })).toBeVisible()

  await dialog.getByRole("button", { name: "Navigate back", exact: true }).click()
  await expect(dialog.getByRole("radio", { name: "Claude Code", exact: true })).toBeVisible()
  held.release()
})

test("providers: Back from a Console connection without models returns to its sign-in methods", async ({
  page,
  context,
}) => {
  await context.route("https://auth.example.test/**", (route) => route.fulfill({ body: "Sign in" }))
  const state = { authorized: false }

  const { settings } = await open(page, {
    // The workspace has loaded, but it offers no models.
    provider: () =>
      state.authorized
        ? {
            all: [
              { id: "opencode", integrationID: "opencode", name: "Anomaly / OpenCode", models: {} },
              { id: "console-google", integrationID: "opencode", name: "Anomaly / Google", models: {} },
            ],
            connected: ["opencode", "console-google"],
            default: {},
          }
        : NO_PROVIDER,
    integrations: consoleIntegrations,
    onIntegrationOAuth: () => ({ url: "https://auth.example.test/device?user_code=ABCD-EFGH" }),
    onIntegrationOAuthStatus: () => {
      state.authorized = true

      return "complete"
    },
  })

  await openSettingsSection(settings, "Providers")
  await settings
    .locator(".settings-provider-row", { hasText: "OpenCode Console" })
    .getByRole("button", { name: "Connect", exact: true })
    .click()
  const dialog = page.getByRole("dialog", { name: "Connect OpenCode Console", exact: true })
  const popup = page.waitForEvent("popup")
  await dialog.getByRole("button", { name: "OpenCode Console account", exact: true }).click()
  await popup
  await expect(page.getByRole("dialog").getByText("OpenCode connected", { exact: true })).toBeVisible()

  await page.getByRole("dialog").getByRole("button", { name: "Navigate back", exact: true }).click()
  await expect(dialog.locator('[data-action="provider-connect-method"]')).toHaveText([
    "OpenCode Console account",
    "API key (service account)",
  ])
})

test("providers: the account options rename and remove the active account", async ({ page }) => {
  const account = { type: "credential", id: "cred_work", label: "Work", method: "key" } satisfies ConnectionInfo
  const other = { type: "credential", id: "cred_personal", label: "Personal", method: "key" } satisfies ConnectionInfo
  const removed: string[] = []

  const { settings } = await open(page, {
    provider: { all: [{ id: "openai", name: "OpenAI", models: {} }], connected: ["openai"], default: {} },
    integrations: () => [
      {
        id: "openai",
        name: "OpenAI",
        methods: [{ type: "key", label: "API key" }],
        connections: [account, other].filter((item) => !removed.includes(item.id)),
      },
    ],
    onCredentialUpdate: (credentialID, body) => {
      const target = [account, other].find((item) => item.id === credentialID)

      if (target && body.label) target.label = body.label
    },
  })

  page.on("request", (request) => {
    const path = new URL(request.url()).pathname

    if (request.method() === "DELETE" && path.startsWith("/api/credential/")) removed.push(path.split("/").at(-1)!)
  })

  await openSettingsSection(settings, "Providers")
  const trigger = settings.getByRole("button", { name: "Manage OpenAI accounts", exact: true })
  await expect(trigger).toHaveText("Work")

  await trigger.click()
  await expect(page.getByRole("menuitemradio", { name: "Work", exact: true })).toHaveAttribute("aria-checked", "true")
  await expect(page.getByRole("menuitem", { name: "Add account", exact: true })).toBeVisible()
  await page.keyboard.press("Escape")

  const options = settings.getByRole("button", { name: "Work options", exact: true })
  await expect(options).toHaveCSS("height", "28px")
  await options.click()
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click()
  const name = settings.getByRole("textbox", { name: "Account name", exact: true })
  await expect(name).toBeFocused()
  await expect(name).toHaveValue("Work")
  await name.fill("Team")
  await name.press("Enter")
  await expect(trigger).toHaveText("Team")
  expect(other.label).toBe("Personal")

  await settings.getByRole("button", { name: "Team options", exact: true }).click()
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click()
  await name.fill("Ignored")
  await name.press("Escape")
  await expect(trigger).toHaveText("Team")

  await settings.getByRole("button", { name: "Team options", exact: true }).click()
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click()
  await name.fill("Shared")
  await openSettingsSection(settings, "Providers")
  await expect(trigger).toHaveText("Shared")

  await settings.getByRole("button", { name: "Shared options", exact: true }).click()
  await page.getByRole("menuitem", { name: "Remove", exact: true }).click()
  await expect.poll(() => removed).toEqual(["cred_work"])
})

test("providers: Escape closes Settings after removing the last OpenRouter account", async ({ page }) => {
  const account = { type: "credential", id: "cred_openrouter", label: "Work", method: "key" } satisfies ConnectionInfo
  let removed = false

  const { settings } = await open(page, {
    provider: () =>
      removed
        ? NO_PROVIDER
        : { all: [{ id: "openrouter", name: "OpenRouter", models: {} }], connected: ["openrouter"], default: {} },
    integrations: () => [
      { id: "openrouter", name: "OpenRouter", methods: [{ type: "key" }], connections: removed ? [] : [account] },
    ],
  })

  page.on("request", (request) => {
    if (request.method() === "DELETE" && new URL(request.url()).pathname === "/api/credential/cred_openrouter")
      removed = true
  })

  await openSettingsSection(settings, "Providers")
  const row = settings.getByRole("group", { name: "OpenRouter", exact: true, includeHidden: true })
  await row.getByRole("button", { name: "Work options", exact: true }).click()
  const menu = page.getByRole("menu")
  await menu.getByRole("menuitem", { name: "Remove", exact: true }).click()
  await expect(menu).toBeHidden()
  await expect(row).toHaveCount(0)
  expect(removed).toBe(true)
  await page.keyboard.press("Escape")
  await expect(settings).toBeHidden()
})

test("providers: a disconnect that finds no stored credentials keeps the provider connected", async ({ page }) => {
  // No integration lists OpenRouter, so the server's integration lookup reports no credentials to remove.
  const { settings } = await open(page, {
    provider: { all: [{ id: "openrouter", name: "OpenRouter", models: {} }], connected: ["openrouter"], default: {} },
    integrations: [],
  })

  await openSettingsSection(settings, "Providers")
  const connected = settings.locator('[data-component="connected-providers-section"]')
  const disconnect = connected.getByRole("button", { name: "Disconnect", exact: true })
  await expect(connected.getByText("OpenRouter", { exact: true })).toBeVisible()

  await disconnect.click()
  await expect(page.getByText("No removable credentials found for OpenRouter", { exact: true })).toBeVisible()
  await expect(connected.getByText("OpenRouter", { exact: true })).toBeVisible()
  await expect(disconnect).toBeVisible()
})

test("providers: switching to a Zen API key does not wait for a Console workspace", async ({ page }) => {
  const accounts = [
    { type: "credential", id: "cred_console", label: "Anomaly", method: "oauth" },
    { type: "credential", id: "cred_zen", label: "Zen key", method: "key" },
  ] satisfies ConnectionInfo[]

  const state = { active: "cred_console" }

  const { settings } = await open(page, {
    provider: () =>
      state.active === "cred_console"
        ? {
            all: [
              { id: "opencode", integrationID: "opencode", name: "Anomaly / OpenCode", models: {} },
              { id: "console-google", integrationID: "opencode", name: "Anomaly / Google", models: {} },
            ],
            connected: ["opencode", "console-google"],
            default: {},
          }
        : {
            all: [
              {
                id: "opencode",
                name: "OpenCode Zen",
                models: { paid: { id: "paid", name: "Paid", cost: { input: 3 } } },
              },
            ],
            connected: ["opencode"],
            default: {},
          },
    integrations: () => [
      {
        id: "opencode",
        name: "OpenCode Console",
        methods: [{ id: "device", type: "oauth", label: "OpenCode Console account" }],
        connections: accounts.toSorted((a, b) => Number(b.id === state.active) - Number(a.id === state.active)),
      },
    ],
    onCredentialActivate: (credentialID) => {
      state.active = credentialID
    },
  })

  await openSettingsSection(settings, "Providers")
  const trigger = settings.getByRole("button", { name: "Manage OpenCode Console accounts", exact: true })
  await expect(trigger).toHaveText("Anomaly")
  await trigger.click()

  const catalogReads: string[] = []

  page.on("request", (request) => {
    if (request.method() === "GET" && new URL(request.url()).pathname === "/api/provider")
      catalogReads.push(request.url())
  })
  await page.getByRole("menuitemradio", { name: "Zen key", exact: true }).click()
  await expect(page.getByText("OpenCode Console account switched")).toBeVisible()
  // One refresh after the switch; a Console workspace poll would keep reading the catalog.
  expect(catalogReads).toHaveLength(1)
})

test("providers: adding a Console account keeps the Console row in place", async ({ page, context }) => {
  await context.route("https://auth.example.test/**", (route) => route.fulfill({ body: "Sign in" }))

  // After the sign-in the server reloads the workspace, briefly serving only the free catalog.
  const state = { authorized: false, pendingReads: 0 }

  const workspace = {
    all: [
      { id: "opencode", integrationID: "opencode", name: "Anomaly / OpenCode", models: {} },
      { id: "console-google", integrationID: "opencode", name: "Anomaly / Google", models: {} },
    ],
    connected: ["opencode", "console-google"],
    default: {},
  }

  const catalog = () => {
    if (state.pendingReads > 0) {
      state.pendingReads--

      return { all: [{ id: "opencode", name: "OpenCode", models: {} }], connected: ["opencode"], default: {} }
    }

    return workspace
  }

  const { settings } = await open(page, {
    provider: catalog,
    integrations: () => [
      {
        id: "opencode",
        name: "OpenCode Console",
        methods: [{ id: "device", type: "oauth", label: "OpenCode Console account" }],
        connections: [
          { type: "credential", id: "cred_console", label: "Anomaly", method: "oauth" },
          ...(state.authorized
            ? [{ type: "credential", id: "cred_clara", label: "Clara", method: "oauth" } satisfies ConnectionInfo]
            : []),
        ],
      },
      { id: "opencode-go", name: "OpenCode Go", methods: [{ type: "key" }], connections: [] },
    ],
    onIntegrationOAuth: () => ({ url: "https://auth.example.test/device?user_code=GOGO-1234" }),
    onIntegrationOAuthStatus: () => {
      if (!state.authorized) {
        state.authorized = true
        state.pendingReads = 3
      }

      return "complete"
    },
  })

  await openSettingsSection(settings, "Providers")
  const connected = settings.locator('[data-component="connected-providers-section"]')
  await expect(connected.getByText("OpenCode Console", { exact: true })).toBeVisible()
  await connected.evaluate((element) => {
    new MutationObserver(() => {
      if (!element.textContent?.includes("OpenCode Console")) element.dataset.flashed = ""
    }).observe(element, { childList: true, subtree: true, characterData: true })
  })

  await settings.getByRole("button", { name: "Show more providers", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await dialog.locator('[data-provider-id="opencode"]').click()
  const popup = page.waitForEvent("popup")
  await dialog.getByRole("button", { name: "Add account", exact: true }).click()
  await popup
  await expect(page.getByText("OpenCode Console connected", { exact: true })).toBeVisible()

  await expect(connected.getByText("OpenCode Console", { exact: true })).toBeVisible()
  await expect(connected).not.toHaveAttribute("data-flashed")
})

test("providers: switching Console accounts keeps the list until the new workspace loads", async ({ page }) => {
  const accounts = [
    { type: "credential", id: "cred_clara", label: "Clara", method: "oauth" },
    { type: "credential", id: "cred_anomaly", label: "Anomaly", method: "oauth" },
  ] satisfies ConnectionInfo[]

  // The server loads the new workspace's providers a few catalog reads after the switch.
  const state = { active: "cred_clara", pendingReads: 0 }
  const workspace = () => accounts.find((account) => account.id === state.active)!.label

  const catalog = () => {
    if (state.pendingReads > 0) {
      state.pendingReads--

      return {
        all: [{ id: "opencode", name: "OpenCode", models: { free: { id: "free", name: "Free", cost: { input: 0 } } } }],
        connected: ["opencode"],
        default: {},
      }
    }

    return {
      all: [
        { id: "opencode", integrationID: "opencode", name: `${workspace()} / OpenCode`, models: {} },
        { id: "console-google", integrationID: "opencode", name: `${workspace()} / Google`, models: {} },
      ],
      connected: ["opencode", "console-google"],
      default: {},
    }
  }

  const { settings } = await open(page, {
    provider: catalog,
    integrations: () => [
      {
        id: "opencode",
        name: "OpenCode Console",
        methods: [{ id: "device", type: "oauth", label: "OpenCode Console account" }],
        connections: accounts.toSorted((a, b) => Number(b.id === state.active) - Number(a.id === state.active)),
      },
    ],
    onCredentialActivate: (credentialID) => {
      state.active = credentialID
      state.pendingReads = 2
    },
  })

  await openSettingsSection(settings, "Providers")
  const connected = settings.locator('[data-component="connected-providers-section"]')
  const trigger = connected.getByRole("button", { name: "Manage OpenCode Console accounts", exact: true })
  await expect(trigger).toHaveText("Clara")
  await connected.evaluate((element) => {
    new MutationObserver(() => {
      if (element.textContent?.includes("No connected providers")) element.dataset.flashed = ""
    }).observe(element, { childList: true, subtree: true, characterData: true })
  })

  await trigger.click()
  await page.getByRole("menuitemradio", { name: "Anomaly", exact: true }).click()
  await expect(page.getByText("OpenCode Console account switched")).toBeVisible()
  await expect(trigger).toHaveText("Anomaly")
  await expect(connected).not.toHaveAttribute("data-flashed")
})

test("models: a Console provider picked on Providers opens its collapsed group, then the search types normally", async ({
  page,
}) => {
  const model = (id: string, name: string) => ({ [id]: { id, name, limit: { context: 200_000 } } })

  const { settings } = await open(page, {
    provider: {
      all: [
        {
          id: "opencode",
          integrationID: "opencode",
          name: "Anomaly / OpenCode",
          models: model("console-model", "Console Model"),
        },
        {
          id: "console-google",
          canonical: "google",
          integrationID: "opencode",
          name: "Anomaly / Google",
          models: model("managed-gemini", "Managed Gemini"),
        },
      ],
      connected: ["opencode", "console-google"],
      default: {},
    },
    integrations: [
      {
        id: "opencode",
        name: "OpenCode Console",
        methods: [{ id: "device", type: "oauth", label: "OpenCode Console account" }],
        connections: [{ type: "credential", id: "cred_anomaly", label: "Anomaly", method: "oauth" }],
      },
    ],
  })

  const group = settings
    .locator('[data-component="settings-models-console"]')
    .getByRole("button", { name: /^OpenCode Console/ })

  await openSettingsSection(settings, "Models")
  await group.click()
  await expect(group).toHaveAttribute("aria-expanded", "false")

  await openSettingsSection(settings, "Providers")
  const connected = settings.locator('[data-component="connected-providers-section"]')
  await connected.getByRole("button", { name: "2 providers available", exact: true }).click()
  await connected.getByRole("button", { name: "Google", exact: true }).click()

  // The nested provider mounts only inside the expanded Console group, so the reveal opens the group first.
  const google = settings.locator('[data-component="provider-model-group"][data-provider="console-google"]')
  await expect(group).toHaveAttribute("aria-expanded", "true")
  await expect(google.locator(".provider-model-group-trigger")).toBeFocused()

  const search = settings.getByRole("searchbox", { name: "Search models", exact: true })
  await search.pressSequentially("gemini")
  await expect(search).toHaveValue("gemini")
  await expect(settings.getByRole("switch", { name: "Managed Gemini", exact: true })).toBeVisible()
})

test("the add server dialog keeps focus above fullscreen settings", async ({ page }) => {
  await mockRemoteServer(page, { directory: "/remote/settings-demo" })
  const { settings } = await open(page)
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await openSettingsSection(settings, "Servers")
  await settings.getByRole("button", { name: "Add server" }).click()

  const editor = page.getByRole("dialog", { name: "Add server" })
  await expect(editor.getByLabel("Pairing link", { exact: true })).toBeFocused()
  await expect(editor.getByPlaceholder("password")).toHaveCount(0)
  await editor.getByRole("button", { name: "Use password", exact: true }).click()
  await expect(editor.getByPlaceholder("username")).toHaveCount(0)
  const name = editor.getByPlaceholder("Localhost", { exact: true })
  await name.click()
  await name.fill("Remote")
  await page.keyboard.press("Tab")
  await expect(editor.getByPlaceholder("password")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(editor).toBeHidden()
  await expect(settings).toBeVisible()
})

test("the add server dialog pairs from a one-time link and explains a spent one", async ({ page }) => {
  const paired = "http://127.0.0.1:4098"
  await mockRemoteServer(page, { directory: "/remote/settings-demo" })
  await mockOpenCodeServer(page, {
    server: paired,
    directory: "/remote/paired",
    project: project({ id: "proj_paired", directory: "/remote/paired" }),
    provider: NO_PROVIDER,
    sessions: [],
    pageMessages: () => ({ items: [] }),
    password: "session-token",
    pairing: { code: "one-time-code", token: "session-token" },
  })
  const { settings } = await open(page)
  const link = `${paired}/auth/connect/one-time-code`

  const addServer = async () => {
    await openSettingsSection(settings, "Servers")
    await settings.getByRole("button", { name: "Add server" }).click()
    const editor = page.getByRole("dialog", { name: "Add server" })
    await editor.getByLabel("Pairing link", { exact: true }).fill(link)
    await editor.getByRole("button", { name: "Add server", exact: true }).click()

    return editor
  }

  const added = await addServer()
  await expect(added).toBeHidden()
  await expect(settings.getByText(paired, { exact: true })).toBeVisible()

  const spent = await addServer()
  await expect(spent.getByRole("alert")).toHaveText(
    "This pairing link expired or was already used. Run opencode pair to get a new one.",
  )
})

test("a server check that answers after its dialog closed saves nothing and leaves the next dialog open", async ({
  page,
}) => {
  const late = "http://127.0.0.1:4098"
  await mockRemoteServer(page, { directory: "/remote/settings-demo" })
  await mockOpenCodeServer(page, {
    server: late,
    directory: "/remote/late",
    project: project({ id: "proj_late", directory: "/remote/late" }),
    provider: NO_PROVIDER,
    sessions: [],
    pageMessages: () => ({ items: [] }),
  })
  const check = await holdRoute(page, /^http:\/\/127\.0\.0\.1:4098\/api\/info/)
  const { settings } = await open(page)
  await openSettingsSection(settings, "Servers")
  await settings.getByRole("button", { name: "Add server" }).click()
  const editor = page.getByRole("dialog", { name: "Add server" })
  await editor.getByRole("button", { name: "Use password", exact: true }).click()
  await editor.getByLabel("Server address", { exact: true }).fill(late)
  await editor.getByRole("button", { name: "Add server", exact: true }).click()
  await check.arrived
  await page.keyboard.press("Escape")
  await expect(editor).toHaveCount(0)

  await settings.getByRole("button", { name: "Add server" }).click()
  const link = editor.getByLabel("Pairing link", { exact: true })
  await expect(link).toBeFocused()
  const answered = page.waitForResponse(/^http:\/\/127\.0\.0\.1:4098\/api\/info/)
  check.release()
  await answered
  // A round trip after the answer: the cancelled check had every chance to save and close by now.
  await link.fill("still open")

  await expect(link).toHaveValue("still open")
  await expect(settings.getByText(late, { exact: true })).toHaveCount(0)
})

test("a pairing code with several addresses keeps the first one that works with its token", async ({ page }) => {
  // Both addresses reach one server. The second spends the code first, so the first answers 401, and the token works on
  // it as on every address of that server.
  const first = "http://127.0.0.1:4098"
  const second = "http://127.0.0.1:4099"
  await mockRemoteServer(page, { directory: "/remote/settings-demo" })

  for (const [server, pairing] of [
    [first, { code: "spent-by-the-other-address", token: "session-token" }],
    [second, { code: "one-time-code", token: "session-token" }],
  ] as const) {
    await mockOpenCodeServer(page, {
      server,
      directory: "/remote/paired",
      project: project({ id: "proj_paired", directory: "/remote/paired" }),
      provider: NO_PROVIDER,
      sessions: [],
      pageMessages: () => ({ items: [] }),
      password: "session-token",
      pairing,
    })
  }

  const { settings } = await open(page)
  await openSettingsSection(settings, "Servers")
  await settings.getByRole("button", { name: "Add server" }).click()
  const editor = page.getByRole("dialog", { name: "Add server" })
  await editor
    .getByLabel("Pairing link", { exact: true })
    .fill(JSON.stringify({ code: "one-time-code", urls: [first, second] }))
  await editor.getByRole("button", { name: "Add server", exact: true }).click()

  await expect(editor).toBeHidden()
  await expect(settings.getByText(first, { exact: true })).toBeVisible()
  await expect(settings.getByText(second, { exact: true })).toHaveCount(0)
})

test("the Side tabs interface mode switches to vertical tabs and survives reload", async ({ page }) => {
  const { settings } = await open(page)
  const layout = settings.getByRole("group", { name: "Interface layout", exact: true })
  const tabs = page.getByRole("button", { name: "Tabs", exact: true })
  const narrowViewport = (await tabs.isVisible()) ? page.viewportSize() : null

  const expectSideTabs = async () => {
    await expect(layout.getByRole("radio", { name: "Side tabs", exact: true })).toBeChecked()

    if (narrowViewport) {
      await expect(tabs).toBeVisible()
      await page.setViewportSize({ width: 1440, height: 900 })
    }

    await expect(page.locator('[data-slot="vertical-tabs-sidebar"]')).toBeVisible()
    await expect(page.locator('[data-slot="titlebar-tabs"]')).toHaveCount(0)
  }

  await expect(layout.getByRole("radio", { name: "Top tabs", exact: true })).toBeChecked()
  await layout.getByText("Side tabs", { exact: true }).click()
  await expectSideTabs()

  if (narrowViewport) await page.setViewportSize(narrowViewport)
  await page.reload()
  await expectSideTabs()
})

for (const viewport of [
  { name: "desktop", width: 1280, height: 720, bottom: false },
  { name: "mobile", width: 390, height: 844, bottom: true },
]) {
  test(`settings layout (${viewport.name}): every page scrolls inside settings with room below`, async ({ page }) => {
    await page.route("https://api.github.com/repos/anomalyco/opencode/contributors?*", (route) =>
      route.fulfill({ json: [] }),
    )
    const { settings } = await open(page)
    await page.setViewportSize(viewport)
    const panel = settings.locator(".settings-content > .settings-panel:visible")
    // The wide layout scrolls the whole view beside a sticky sidebar; the narrow one scrolls the page's own panel.
    const scroller = viewport.name === "desktop" ? settings.locator(":scope > .settings") : panel
    const main = page.getByRole("main")

    if (viewport.bottom) {
      const toggle = settings.locator('[data-action="settings-mobile-titlebar-bottom"]')
      await toggle.locator('[data-slot="switch-control"]').click()
      await expect(toggle.getByRole("switch")).toBeChecked()
    }

    // Wheel over the outer gutter must not move the entire settings screen.
    await main.hover({ position: { x: 1, y: 200 } })
    await page.mouse.wheel(0, 10000)
    await expect(main).toHaveJSProperty("scrollTop", 0)

    if (viewport.name === "desktop") {
      // Leave room for the list to overflow even when the visible settings tabs change.
      await page.setViewportSize({ width: viewport.width, height: 640 })
      const list = settings.getByRole("tablist")
      const general = list.getByRole("tab", { name: "General", exact: true })
      await expect.poll(() => list.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeGreaterThan(0)

      // The gutter scrolls the page even when the sidebar list overflows.
      await settings.hover({ position: { x: 16, y: 200 } })
      await page.mouse.wheel(0, 200)
      await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
      const top = await scroller.evaluate((element) => element.scrollTop)

      // Even at the top of the list, wheeling up over a tab leaves the page in place.
      await general.hover()
      await expect(list).toHaveJSProperty("scrollTop", 0)
      await page.mouse.wheel(0, -200)
      await page.mouse.wheel(0, 10000)
      await expect
        .poll(() => list.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop))
        .toBeLessThanOrEqual(1)
      await expect(scroller).toHaveJSProperty("scrollTop", top)

      // Once the list fits, the wheel over it scrolls the page again.
      await page.setViewportSize({ width: viewport.width, height: 840 })
      await expect.poll(() => list.evaluate((element) => element.scrollHeight - element.clientHeight)).toBe(0)
      const resizedTop = await scroller.evaluate((element) => element.scrollTop)

      await general.hover()
      await page.mouse.wheel(0, 200)
      await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(resizedTop)
      await expect(settings.getByRole("button", { name: "Back to app" })).toBeInViewport()
      await page.setViewportSize(viewport)
    }

    const pages = ["General", "Appearance", "Notifications", "Shortcuts", "Providers", "Models", "Server", "Help"]

    for (const [index, name] of pages.entries()) {
      if (viewport.width >= 816) await settings.getByRole("tab", { name, exact: true }).click()

      if (viewport.width < 816) {
        await settings.getByRole("button", { name: pages[Math.max(0, index - 1)], exact: true }).click()
        await page.getByRole("menuitemradio", { name, exact: true }).click()
      }

      if (name === "Help") await expect(panel.getByText("Released under MIT AND AGPL-3.0-only")).toBeVisible()

      if (name !== "Help")
        await expect(
          panel.getByRole("heading", {
            name: name === "Shortcuts" ? "Keyboard shortcuts" : name,
            exact: true,
            level: 2,
          }),
        ).toBeVisible()

      await panel.hover()
      await page.mouse.wheel(0, 10000)
      await expect
        .poll(() => scroller.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop))
        .toBeLessThanOrEqual(1)
      await expect
        .poll(
          () =>
            panel.evaluate((element) => {
              const body = element.querySelector(".settings-tab-body, .settings-about-content")!

              return element.getBoundingClientRect().bottom - body.lastElementChild!.getBoundingClientRect().bottom
            }),
          { message: `${name} bottom clearance` },
        )
        .toBeGreaterThanOrEqual(viewport.bottom ? 119.5 : 79.5)
      await expect(main).toHaveJSProperty("scrollTop", 0)
      await expect
        .poll(() => main.evaluate((element) => element.scrollWidth - element.clientWidth))
        .toBeLessThanOrEqual(1)
    }
  })
}

for (const viewport of narrowViewports) {
  test(`narrow layout: interface mode names fit at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await mockWorkspace(page, { name: "Interface modes", seed: { locale: "ru" } })
    await page.goto("/settings")
    const modes = page.getByRole("group", { name: "Вид интерфейса", exact: true })
    await modes.scrollIntoViewIfNeeded()

    for (const name of ["Вкладки сверху", "Вкладки сбоку"]) {
      await expectTextToFit(modes.getByText(name, { exact: true }))
    }
  })

  test(`narrow layout: more providers has a full-size target at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await mockWorkspace(page, { name: "Providers", seed: { locale: "ru" } })
    await page.goto("/settings?tab=providers")
    const more = page.getByRole("button", { name: "Показать больше провайдеров", exact: true })
    await more.scrollIntoViewIfNeeded()
    await expectTargetSize(more)
  })
}

const desktopUpdateStates = [
  ["idle", { status: "idle" }, "Проверить сейчас"],
  ["checking", { status: "checking" }, "Проверка…"],
  ["downloading", { status: "downloading", version: "0.5.1" }, "Загрузка…"],
  ["ready", { status: "ready", version: "0.5.1" }, "Установить и перезапустить", /0\.5\.1 готово к установке/],
  ["manual", { status: "download-required", version: "0.5.1" }, "Скачать установщик", /0\.5\.1 доступна/],
  ["manual-downloading", { status: "downloading", version: "0.5.1", delivery: "manual" }, "Загрузка…"],
  ["installing", { status: "installing", version: "0.5.1" }, "Установка…"],
  ["latest", { status: "up-to-date" }, "Проверить сейчас", /последняя версия/],
  ["signature", { status: "error", message: "LOGINOM_UPDATE_SIGNATURE_INVALID" }, "Проверить сейчас", /Не удалось подтвердить подпись обновления/],
  ["installer-changed", { status: "error", message: "LOGINOM_UPDATE_INSTALLER_CHANGED" }, "Проверить сейчас", /Загрузка отменена: версия установщика изменилась/],
  ["closed", { status: "disabled", reason: "closed" }, "Недоступно", /В закрытом контуре обновления устанавливаются вручную/],
  ["policy", { status: "disabled", reason: "policy" }, "Недоступно", /Администратор отключил проверку и загрузку обновлений/],
  ["blocked", { status: "disabled", reason: "invalid" }, "Недоступно", /Попросите администратора исправить файл политики/],
] satisfies readonly [string, UpdaterState, string, RegExp?][]

for (const width of [1440, 390]) {
  test.describe(`Desktop updater at ${width}px`, () => {
    test.use({ storageState: { cookies: [], origins: [] }, viewport: { width, height: 900 } })

    test.beforeEach(async ({ page }) => {
      await mockOpenCodeServer(page, {
        directory: "/repo",
        project: project({ id: "proj_update", directory: "/repo", name: "Local project" }),
        provider: NO_PROVIDER,
        sessions: [],
        pageMessages: () => ({ items: [] }),
        onRpc: ({ rpcID, method }) => {
          if (rpcID === "loginom.network" && method === "status")
            return { output: { proxy: { source: "none", hosts: [] }, port: { current: 28288, saved: 28288, editable: false, maximum: 65535 } } }
        },
      })
    })

    const url = (tab: string, state: UpdaterState, result?: UpdaterState) =>
      `/e2e/utils/settings-wsl.html?${new URLSearchParams({
        server: SERVER,
        mode: "stopped",
        locale: "ru",
        path: `/settings?tab=${tab}`,
        "updater-state": JSON.stringify(state),
        ...(result && { "updater-check-result": JSON.stringify(result) }),
      })}`

    test("shows the product version in Help", async ({ page }, info) => {
      await page.goto(url("about", { status: "idle" }))
      const settings = page.getByTestId("settings-screen")
      await expect(settings.getByText("Версия 0.5.0", { exact: true })).toBeVisible()
      await expect(settings.getByText(/2\.3\.0/)).toHaveCount(0)
      await page.screenshot({ path: info.outputPath(`about-${width}.png`) })
    })

    test("shows the product version in a standalone web build", async ({ page }, info) => {
      await seed(page, { locale: "ru" })
      await page.goto("/settings?tab=about")
      const settings = page.getByTestId("settings-screen")
      await expect(settings.getByText("Версия 0.5.0", { exact: true })).toBeVisible()
      await expect(settings.getByText(/2\.3\.0/)).toHaveCount(0)
      await page.screenshot({ path: info.outputPath(`about-web-${width}.png`) })
    })

    test("localizes feed and download failures", async ({ page }, info) => {
      const feedError = "LOGINOM_UPDATE_SOURCES_UNAVAILABLE: LOGINOM_UPDATE_FEED_TIMEOUT"
      const notice = page.getByText("Не удалось проверить или загрузить обновление.", { exact: true })
      await page.goto(url("general", { status: "idle" }, { status: "error", message: feedError }))
      await page.getByRole("button", { name: "Проверить сейчас" }).click()
      await expect(notice).toBeVisible()
      await expect(page.getByText(/LOGINOM_UPDATE_/)).toHaveCount(0)
      await page.screenshot({ path: info.outputPath(`update-feed-error-${width}.png`), animations: "disabled" })

      const manual = url("general", { status: "download-required", version: "0.5.1" })
      await page.goto(manual + "&updater-download-error=LOGINOM_UPDATE_FEED_TIMEOUT")
      await page.getByTestId("settings-screen").getByRole("button", { name: "Скачать установщик", exact: true }).click()
      await page.getByRole("dialog").getByRole("button", { name: "Скачать установщик" }).click()
      await expect(notice).toBeVisible()
      await expect(page.getByText(/LOGINOM_UPDATE_/)).toHaveCount(0)
      await page.screenshot({ path: info.outputPath(`update-download-error-${width}.png`), animations: "disabled" })
    })

    test("explains why a source change canceled a manual download", async ({ page }, info) => {
      const expected = "Источник обновлений изменился. Загрузка отменена. Проверьте обновления ещё раз."
      const manual = url("general", { status: "download-required", version: "0.5.1" })
      await page.goto(manual + "&updater-download-error=LOGINOM_UPDATE_SOURCES_CHANGED")
      await page.getByTestId("settings-screen").getByRole("button", { name: "Скачать установщик", exact: true }).click()
      await page.getByRole("dialog").getByRole("button", { name: "Скачать установщик", exact: true }).click()

      await expect(page.getByLabel("Updater actions")).toHaveText("updater:download:0.5.1")
      await expectTextToFit(page.getByText(expected, { exact: true }))
      await expect(page.getByText("Не удалось проверить или загрузить обновление.", { exact: true })).toHaveCount(0)
      await page.screenshot({ path: info.outputPath(`update-source-changed-${width}.png`), animations: "disabled" })
    })

    test("confirms the manual download when the check response arrives before the state event", async ({ page }) => {
      await page.goto(url("general", { status: "idle" }, { status: "download-required", version: "0.5.1" }))
      await page.getByRole("button", { name: "Проверить сейчас" }).click()
      const dialog = page.getByRole("dialog")
      await expect(dialog.getByText(/Установщик версии 0\.5\.1/)).toBeVisible()
      await expect(page.getByLabel("Updater actions")).toHaveText("updater:check")
      await dialog.getByRole("button", { name: "Скачать установщик" }).click()
      await expect(page.getByLabel("Updater actions")).toHaveText("updater:check,updater:download:0.5.1")
    })

    for (const [name, state, description] of [
      ["online", { status: "idle", network: "online", delivery: "automatic" }, "«Интернет». Новые версии скачиваются автоматически."],
      ["online-manual", { status: "idle", network: "online", delivery: "manual" }, "«Интернет». Установщик можно скачать вручную."],
      ["managed", { status: "idle", network: "online", delivery: "manual", managed: true }, "Установщик можно скачать из источника, заданного администратором."],
      ["managed-automatic", { status: "idle", delivery: "automatic", managed: true }, "Новые версии скачиваются из источника, заданного администратором."],
      ["policy", { status: "disabled", reason: "policy" }, "Администратор отключил проверку и загрузку обновлений."],
      ["invalid", { status: "disabled", network: "closed", reason: "invalid" }, "Обновления недоступны. Попросите администратора исправить файл политики."],
      ["closed", { status: "disabled", network: "closed", reason: "closed" }, "«Закрытый контур». Новые версии устанавливаются вручную."],
    ] satisfies [string, UpdaterState, string][]) {
      test(`explains ${name} updates in Network`, async ({ page }, info) => {
        await page.goto(url("network", state))
        const row = page.getByText(description, { exact: true })
        await openNetworkDetails(page.getByRole("tabpanel"))
        await expect(page.getByText("Прокси", { exact: true })).toBeVisible()
        await expect(row).toBeVisible()
        await expect(page.getByText("Сеть организации", { exact: false })).toHaveCount(0)
        await row.scrollIntoViewIfNeeded()
        await page.screenshot({ path: info.outputPath(`network-${name}-${width}.png`) })
      })
    }

    for (const [name, state, label, description] of desktopUpdateStates) {
      test(`shows ${name} in settings`, async ({ page }, info) => {
        await page.goto(url("general", state))
        const row = page.locator('[data-action="settings-check-updates"]')
        const action = row.getByRole("button", { name: label })
        await expect(action).toBeVisible()

        if (description) await expect(row).toContainText(description)

        if (["checking", "downloading", "installing", "disabled"].includes(state.status)) await expect(action).toBeDisabled()
        else await expect(action).toBeEnabled()
        await action.scrollIntoViewIfNeeded()
        await page.screenshot({ path: info.outputPath(`update-${name}-${width}.png`) })

        if (state.status === "ready") {
          await action.click()
          await expect(page.getByLabel("Updater actions")).toHaveText("updater:install")
        }

        if (state.status === "download-required") {
          await action.click()
          const dialog = page.getByRole("dialog")
          await expect(dialog.getByText(/Установщик версии 0\.5\.1/)).toBeVisible()
          await page.screenshot({ path: info.outputPath(`update-manual-confirm-${width}.png`) })
          await dialog.getByRole("button", { name: label }).click()
          await expect(page.getByLabel("Updater actions")).toHaveText("updater:download:0.5.1")
        }
      })
    }
  })
}
