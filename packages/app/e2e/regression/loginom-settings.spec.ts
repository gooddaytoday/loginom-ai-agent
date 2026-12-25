import { expect, test, type Page } from "@playwright/test"
import { SERVER, project } from "../utils/app"
import { conversations, openLoginomProjects, restoredDraft, sales } from "../utils/loginom-projects"
import { recordNotifications } from "../utils/notifications"
import { installSseTransport } from "../utils/sse-transport"

// The product's own locale, without the English preference the shared config seeds.
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } })

test.describe("a conversation starts in its folder", () => {
  /** A project that happens to be a git repository: nothing in the window says a copy of it could be made. */
  async function openDraft(page: Page, settings: Record<string, unknown> = {}) {
    const copies: unknown[] = []
    const started: unknown[] = []
    const git: string[] = []
    const draft = restoredDraft("draft_sales", sales.directory)

    const view = await openLoginomProjects(page, {
      path: draft.path,
      projects: [project(sales)],
      vcs: (directory) => {
        git.push(directory)

        return { current: "main", default: "main" }
      },
      onWorktreeCreate: (body) => void copies.push(body),
      onSessionCreate: (body) => void started.push(body.location),
      seed: { settings, storage: draft.seed.storage },
    })

    const editor = page.locator('[data-component="composer-editor"]')
    await expect(editor).toBeEditable()
    // From here on the window knows the folder is a repository.
    await expect.poll(() => git).toContain(sales.directory)

    const send = async (text: string) => {
      await expect(editor).toBeEditable()
      await editor.fill(text)
      await editor.press("Enter")
    }

    return { ...view, copies, started, editor, send }
  }

  test("Ctrl+Alt+L does not send this conversation or the next ones to a copy of the project", async ({ page }) => {
    const view = await openDraft(page)
    await view.editor.press("Control+Alt+l")
    await view.send("Собери отчёт")
    await expect.poll(() => view.started).toHaveLength(1)

    // One press used to be remembered for every later conversation of the project.
    await view.sidebar.getByRole("button", { name: `Новый разговор в проекте «${sales.name}»`, exact: true }).click()
    await view.send("Собери ещё один")
    await expect.poll(() => view.started).toHaveLength(2)
    expect(view.copies).toEqual([])
    expect(view.started).toEqual([{ directory: sales.directory }, { directory: sales.directory }])
  })

  for (const [name, workspaces] of Object.entries({
    "the last choice": { defaultDestination: "last-used", lastUsed: { "local\u0000proj_sales": "workspace" } },
    "a saved environment": { defaultDestination: "new", lastUsed: {} },
  })) {
    test(`${name} from an earlier version does not make copies of the project`, async ({ page }) => {
      const view = await openDraft(page, { workspaces })
      await view.send("Собери отчёт")
      await expect.poll(() => view.started).toHaveLength(1)
      expect(view.copies).toEqual([])
      expect(view.started).toEqual([{ directory: sales.directory }])
    })
  }
})

/** What the product's settings show, page by page; everything else OpenCode offers there stays hidden. */
const pages = {
  // This window has a second server, so «Вид интерфейса» has something to act on.
  Общие: [
    "Вид интерфейса",
    "Язык",
    "Ширина истории разговора",
    "Текущая версия",
    "Проверить обновления",
  ],
  "Внешний вид": ["Цветовая схема", "Тема", "Шрифт интерфейса", "Уменьшить анимацию"],
  Уведомления: ["Агент закончил или остановился с ошибкой", "Нужно ваше решение", "Звук"],
} as const

/** The hidden rows: OpenCode's page and section of each, its title, and its id in the settings search. */
const hidden = [
  ["Общие", "Основные", "Среда по умолчанию", "settings-workspace-destination"],
  ["Общие", "Основные", "Выбор агента", "settings-show-custom-agents"],
  ["Общие", "Основные", "Сообщения во время ответа", "settings-follow-up-behavior"],
  ["Общие", "Основные", "Масштабирование сведением пальцев", "settings-pinch-zoom"],
  ["Общие", "Основные", "Проверка орфографии", "settings-spellcheck"],
  ["Общие", "Основные", "Переносить строки", "settings-mobile-diff-wrap"],
  ["Общие", "Хронология", "Фоновые задачи", "settings-background-activity"],
  ["Общие", "Хронология", "Изменённые файлы", "settings-show-turn-diffs"],
  ["Общие", "Обновления", "Примечания к выпуску", "settings-release-notes"],
  ["Общие", "Системные уведомления", "Ход закончен", "settings-notifications-turn-finished"],
  ["Общие", "Системные уведомления", "Нужно ваше решение", "settings-notifications-decision"],
  ["Уведомления", "Системные уведомления", "Ошибки", "settings-notifications-errors"],
  ["Уведомления", "Звуковые эффекты", "Агент", "settings-sounds-agent"],
  ["Уведомления", "Звуковые эффекты", "Разрешения", "settings-sounds-permissions"],
  ["Уведомления", "Звуковые эффекты", "Вопросы", "settings-sounds-questions"],
  ["Уведомления", "Звуковые эффекты", "Ошибки", "settings-sounds-errors"],
  ["Уведомления", "Звуковые эффекты", "Интерфейс", "settings-sounds-interface"],
  ["Внешний вид", "Внешний вид", "Шрифт кода", "settings-code-font"],
  ["Внешний вид", "Внешний вид", "Шрифт терминала", "settings-terminal-font"],
] as const

async function openSettings(page: Page, tab: string, input: Parameters<typeof openLoginomProjects>[1] = {}) {
  await openLoginomProjects(page, {
    path: "/settings?tab=general",
    ...input,
    window: { "updater-state": JSON.stringify({ status: "idle" }), ...input.window },
  })

  const settings = page.getByTestId("settings-screen")
  await settings.getByRole("tab", { name: tab, exact: true }).click()
  const panel = settings.getByRole("tabpanel", { name: tab, exact: true })
  await expect(panel).toBeVisible()

  return { settings, panel }
}

test.describe("settings of the product", () => {
  for (const [tab, rows] of Object.entries(pages)) {
    test(`«${tab}» shows only what a person can use`, async ({ page }) => {
      const { panel } = await openSettings(page, tab)
      await expect(panel.locator('[data-slot="settings-row-title"]')).toHaveText([...rows])
    })
  }

  test("«Диагностика» exports the logs instead of telling whom to ask", async ({ page }) => {
    const { panel } = await openSettings(page, "Диагностика")
    await expect(panel.locator('[data-slot="settings-row-title"]')).toHaveText([
      "Loginom",
      "Модель",
      "Справка Loginom",
      "Политика администратора",
      "Сеть",
      "Служба агента",
    ])
    await expect(panel.getByRole("button", { name: "Проверить всё", exact: true })).toBeVisible()
    await expect(panel.getByRole("button", { name: "Сохранить отчёт для администратора", exact: true })).toBeVisible()
    await panel.getByRole("button", { name: "Экспортировать журналы", exact: true }).click()
    await expect(page.getByText("logs.export", { exact: true })).toBeAttached()
  })

  test("«Справка» names the app, its version, its site and the licenses, and nothing else", async ({ page }) => {
    const { panel } = await openSettings(page, "Справка")
    await expect(panel.locator(".settings-about-content")).toHaveText(
      /^Версия \S+Выпущен под лицензией MIT AND AGPL-3\.0-onlyLoginom AI Agentloginom\.ruЛицензии сторонних компонентов$/,
    )
    await expect(panel.locator("img")).toHaveCount(0)
  })

  for (const [tab, section, title, id] of hidden) {
    test(`«${title}» (${id}) is on no page and in no search`, async ({ page }) => {
      const { settings, panel } = await openSettings(page, tab)
      await expect(panel.locator('[data-slot="settings-row-title"]').first()).toBeVisible()
      await expect.soft(panel.locator(`[data-action="${id}"]`)).toHaveCount(0)

      const search = settings.getByRole("combobox", { name: "Поиск", exact: true })
      // The page itself is found, so the search has answered.
      await search.fill(tab)
      await expect(settings.locator("[data-result-id]").first()).toBeVisible()
      await search.fill(title)
      await expect.soft(settings.locator(`[data-setting-target="${id}"]`)).toHaveCount(0)
      await search.press("Escape")

      await page.keyboard.press("Control+Shift+P")
      const palette = page.getByRole("dialog")
      await palette.getByRole("combobox").fill(tab)
      await expect(palette.locator('[data-entry-type="setting"]').first()).toBeVisible()
      await palette.getByRole("combobox").fill(title)
      const found = palette.locator('[data-entry-type="setting"]').filter({ hasText: title }).filter({ hasText: section })
      await expect.soft(found).toHaveCount(0)
    })
  }
})

test.describe("shortcuts of the product", () => {
  /** Settings opened after a conversation and a draft, whose commands the shortcuts page remembers. */
  async function openShortcuts(page: Page, terminal?: "ask" | "deny") {
    await openLoginomProjects(page, {
      projects: [project(sales)],
      ...(terminal && {
        configEntries: [
          { type: "document", info: { permissions: [{ action: "shell", resource: "*", effect: terminal }] } },
        ],
      }),
    })
    await expect(page.getByRole("heading", { name: conversations.sales.title, exact: true })).toBeVisible()
    await page.keyboard.press("Control+n")
    await expect(page.locator('[data-component="new-session"]')).toBeVisible()
    await page.keyboard.press("Control+,")
    const settings = page.getByTestId("settings-screen")
    await settings.getByRole("tab", { name: "Горячие клавиши", exact: true }).click()
    const panel = settings.getByRole("tabpanel", { name: "Горячие клавиши", exact: true })
    await expect(panel.locator('[data-keybind-id="tab.close"]')).toBeVisible()

    return panel
  }

  const gone = [
    "agent.cycle.reverse",
    "config.reload",
    "debug.toggle",
    "prompt.mode.normal",
    "prompt.mode.shell",
    "prompt.mode.toggle",
    "session.branch.choose",
    "session.location.cycle",
    "session.location.select",
    "tab.closeSession",
    "usage.view",
  ]

  test("developer commands are not offered, and each search says what it searches", async ({ page }) => {
    const panel = await openShortcuts(page)

    for (const id of gone) await expect.soft(panel.locator(`[data-keybind-id="${id}"]`)).toHaveCount(0)
    // Still offered: the key of «Сначала план», and everything people use in a conversation.
    for (const id of ["agent.cycle", "model.choose", "sessions.search", "settings.open"])
      await expect(panel.locator(`[data-keybind-id="${id}"]`)).toHaveCount(1)

    await expect(panel.getByText("Поиск", { exact: true })).toHaveCount(0)
    await expect(panel.getByText("Поиск по разговорам", { exact: true })).toHaveCount(1)
    await expect(panel.getByText("Поиск по настройкам", { exact: true })).toHaveCount(1)
  })

  for (const [name, terminal, shown] of [
    ["by default", undefined, 0],
    ["when it is off", "deny", 0],
    ["when it is on", "ask", 1],
  ] as const) {
    test(`the terminal's keys ${name}: ${shown ? "shown" : "hidden"}`, async ({ page }) => {
      const panel = await openShortcuts(page, terminal)
      await expect(panel.locator('[data-keybind-id="terminal.toggle"]')).toHaveCount(shown)
      await expect(panel.locator('[data-keybind-id="terminal.new"]')).toHaveCount(shown)
      await expect(panel.getByRole("heading", { name: "Терминал", exact: true })).toHaveCount(shown)
    })
  }

  test("«Настройки» and Ctrl+, open the same page", async ({ page }) => {
    await openLoginomProjects(page)
    const settings = page.getByTestId("settings-screen")
    const loginom = settings.getByRole("tab", { name: "Loginom", exact: true })
    await expect(page.getByRole("heading", { name: conversations.sales.title, exact: true })).toBeVisible()
    await page.keyboard.press("Control+,")
    await expect(loginom).toHaveAttribute("aria-selected", "true")
    await page.keyboard.press("Control+[")
    await expect(settings).toHaveCount(0)
    await page.getByRole("button", { name: "Настройки", exact: true }).click()
    await expect(loginom).toHaveAttribute("aria-selected", "true")
  })
})

test.describe("the system proxy on «Сеть»", () => {
  for (const service of ["answers", "is down"] as const) {
    test(`switches while the service ${service}`, async ({ page }) => {
      const { settings, panel } = await openSettings(page, "Сеть", {
        // Nothing listens there, as when the service did not start behind a broken proxy.
        ...(service === "is down" && { window: { server: "http://127.0.0.1:4096", mode: "stopped" } }),
      })

      await panel.getByRole("button", { name: "Прокси, порт и обновления", exact: true }).press("Enter")
      // While a search result is open the menu is not there to name the page.
      const row = settings.locator('[data-action="settings-system-proxy"]')
      const proxy = row.getByRole("switch", { name: "Системный прокси", exact: true })
      await expect(proxy).toBeChecked()
      await proxy.press("Space")
      await expect(proxy).not.toBeChecked()
      await expect(page.getByText("system-proxy:false")).toBeAttached()

      // The search opens the row where it is now, unfolding the part of the page that holds it.
      await settings.getByRole("tab", { name: "Общие", exact: true }).click()
      await settings.getByRole("combobox", { name: "Поиск", exact: true }).fill("Системный прокси")
      await settings.locator('[data-setting-target="settings-system-proxy"]').click()
      await expect(proxy).toBeVisible()
      await expect(proxy).not.toBeChecked()
    })
  }
})

test.describe("notifications of the product", () => {
  const finished = "Агент закончил или остановился с ошибкой"

  /** The product's window in the background, with the conversation of «Продажи» open. */
  async function openBackground(page: Page, settings: Record<string, unknown> = {}) {
    const recorded = await recordNotifications(page)
    const events = await installSseTransport(page, { server: SERVER })
    // Without the WSL server, whose stream would come last and take the events.
    await openLoginomProjects(page, { seed: { settings }, window: { mode: "stopped" } })
    await events.waitForConnection()
    await expect(page.getByRole("heading", { name: conversations.sales.title, exact: true })).toBeVisible()
    let sent = 0

    const fail = () =>
      events.send({
        id: `evt_failed_${++sent}`,
        created: 1700000001000 + sent,
        type: "session.execution.failed",
        durable: { aggregateID: conversations.sales.id, seq: sent, version: 1 },
        location: { directory: sales.directory },
        data: {
          sessionID: conversations.sales.id,
          error: { type: "provider.error", message: "Сервер модели не отвечает" },
        },
      })

    return { ...recorded, fail }
  }

  test("an agent that stopped with an error is told about without any setup", async ({ page }) => {
    const view = await openBackground(page)
    await view.fail()
    await expect
      .poll(() => view.notifications)
      .toEqual([{ title: "Ошибка разговора", body: conversations.sales.title }])
    await expect.poll(() => view.sounds).toHaveLength(1)
  })

  test("a person who turned off «Ход закончен» and the sounds stays undisturbed until they change it", async ({ page }) => {
    const view = await openBackground(page, {
      notifications: { turnFinished: false, decision: true, errors: true },
      sounds: { agentEnabled: false, permissionsEnabled: false, questionsEnabled: false, errorsEnabled: false },
    })

    await view.fail()
    await page.getByRole("button", { name: "Настройки", exact: true }).click()
    const settings = page.getByTestId("settings-screen")
    await settings.getByRole("tab", { name: "Уведомления", exact: true }).click()
    const sound = settings.getByRole("switch", { name: "Звук", exact: true })
    await expect(settings.getByRole("switch", { name: finished, exact: true })).not.toBeChecked()
    await expect(settings.getByRole("switch", { name: "Нужно ваше решение", exact: true })).toBeChecked()
    await expect(sound).not.toBeChecked()
    expect(view.attempts).toEqual([])
    expect(view.sounds).toEqual([])

    await settings.getByRole("switch", { name: finished, exact: true }).press("Space")
    await sound.press("Space")
    await expect(sound).toBeChecked()
    await view.fail()
    await expect.poll(() => view.notifications).toHaveLength(1)
    await expect.poll(() => view.sounds).toHaveLength(1)
    await page.reload()
    await page.getByRole("button", { name: "Настройки", exact: true }).click()
    await settings.getByRole("tab", { name: "Уведомления", exact: true }).click()
    await expect(settings.getByRole("switch", { name: finished, exact: true })).toBeChecked()
    await expect(sound).toBeChecked()
  })
})
