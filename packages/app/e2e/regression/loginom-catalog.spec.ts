import { expect, test } from "@playwright/test"
import { SERVER, project } from "../utils/app"
import { isNarrow, openTabsDrawer } from "../utils/narrow-layout"
import { mockWorkspace, newSessionLocation } from "../utils/workspace"
import { idleLoginomHeaderRpc } from "../utils/loginom-windows"

const mockModel = {
  all: [{ id: "test", name: "Test", models: { catalog: { id: "catalog", name: "Catalog test" } } }],
  connected: ["test"],
  default: { providerID: "test", modelID: "catalog" },
}

test("the catalog filters bundled actions and skills and resets filters when switching sections", async ({ page }) => {
  await mockWorkspace(page, {
    name: "Catalog",
    seed: { locale: "ru" },
    provider: mockModel,
    // Search and filters appear only in a long list, so the person has skills of their own.
    onRpc: ({ rpcID, method }) => {
      if (rpcID !== "loginom.own-skills" || method !== "list") return

      return {
        output: {
          skills: ["a", "b", "c", "d"].map((letter) => ({
            id: `my.${letter.repeat(32)}`,
            name: `Свой ${letter}`,
            description: "Проверяет пропуски",
            origin: "scratch",
            status: "draft",
            accepted: false,
            blocked: false,
          })),
          importAvailable: true,
          scratchAvailable: true,
        },
      }
    },
  })
  await page.goto("/")
  const navigation = isNarrow(page) ? await openTabsDrawer(page) : page.getByRole("navigation")
  const nav = navigation.getByRole("button", { name: "Каталог", exact: true })
  await nav.click()

  const cards = page.getByRole("article")
  const search = page.getByRole("searchbox", { name: "Поиск в каталоге" })
  const tiers = page.getByRole("group", { name: "Кто подготовил" })
  const types = page.getByRole("group", { name: "Тип", exact: true })

  await expect(page.getByRole("heading", { name: "Каталог", exact: true })).toBeVisible()
  await expect(cards).toHaveCount(9)
  await expect(cards.getByText("Доступно", { exact: true })).toHaveCount(0)
  await expect(cards.getByText(/В поставке нет результатов проверки/)).toHaveCount(0)
  await expect(page.getByText("Скоро", { exact: true })).toHaveCount(0)
  await expect(types.getByRole("button", { name: "Подключения", exact: true })).toHaveCount(0)
  await expect(types.getByRole("button", { name: "Готовые сценарии", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Создать своё" })).toBeEnabled()

  await tiers.getByRole("button", { name: "Сообщество" }).click()
  await expect(page.getByRole("status")).toHaveText("Ничего не нашлось")
  await tiers.getByRole("button", { name: "Loginom", exact: true }).click()
  await expect(cards).toHaveCount(5)
  await types.getByRole("button", { name: "Действия" }).click()
  await expect(page.getByText("Действие выполняет шаги с пакетом", { exact: false })).toBeVisible()
  await expect(cards.getByRole("heading")).toHaveText(["Улучшить"])
  await search.fill("эталон")
  await expect(page.getByRole("status")).toHaveText("Ничего не нашлось")
  await search.clear()
  await types.getByRole("button", { name: "Навыки" }).click()
  await expect(cards.getByRole("heading")).toHaveText([
    "Построить сценарий Loginom",
    "Построить дашборд",
    "Проверить пакет",
    "Улучшить сценарий Loginom",
  ])
  await expect(cards.getByRole("button", { name: "Начать разговор" })).toHaveCount(4)
  await search.fill("дашборд")

  await page.getByRole("button", { name: "Установленные" }).click()
  await expect(search).toBeEmpty()
  await expect(tiers.getByRole("button", { name: "Все", exact: true })).toHaveAttribute("aria-pressed", "true")
  await expect(types.getByRole("button", { name: "Все", exact: true })).toHaveAttribute("aria-pressed", "true")
  await expect(cards).toHaveCount(4)
})

test("an action opens its details and drafts the request in the selected project", async ({ page }) => {
  const directory = "C:/OpenCode/Catalog"

  await mockWorkspace(page, {
    name: "Catalog",
    directory,
    projects: [
      project({ id: "proj_other_chat", directory: "C:/OpenCode/.conversations/other", name: "Other chat" }),
      project({ id: "proj_catalog", directory, name: "Catalog" }),
    ],
    seed: {
      locale: "ru",
      storage: { "opencode.global.dat:layout": { home: { selection: { server: SERVER, directory } } } },
    },
    provider: mockModel,
  })
  await page.goto("/page/loginom-gui/catalog")
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Улучшить" }) })
  await card.getByRole("button", { name: "Запустить" }).click()
  const detail = page.getByRole("dialog", { name: "Улучшить" })
  await expect(detail.getByRole("heading", { name: "Что будет разрешено" })).toBeVisible()
  await expect(detail.getByRole("heading", { name: "Совместимость" })).toBeVisible()
  await expect(detail.getByRole("checkbox")).toHaveCount(0)
  await detail.getByRole("button", { name: "Закрыть", exact: true }).last().click()
  await expect(detail).toBeHidden()

  await card.getByRole("button", { name: "Запустить" }).click()
  await detail.getByRole("button", { name: "Запустить" }).click()
  await expect(page.locator('[data-component="composer-editor"]')).toHaveText(
    "Внеси улучшения в пакет Loginom на рабочей копии. Если пакет ещё не выбран, спроси, какой пакет улучшить.",
  )
  await expect(newSessionLocation(page)).toContainText("Catalog")
})

test("a fresh profile can choose a folder and gets the catalog draft prompt", async ({ page }) => {
  await mockWorkspace(page, {
    name: "FirstProject",
    projects: [],
    sessions: [],
    seed: { locale: "ru", usedProjects: { local: [] } },
    provider: mockModel,
    fileList: () => [],
  })
  await page.goto("/page/loginom-gui/catalog")
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Построить сценарий Loginom" }) })
  await card.getByRole("button", { name: "Начать разговор" }).click()
  await page.getByRole("dialog", { name: "Построить сценарий Loginom" }).getByRole("button", { name: "Начать разговор" }).click()

  const picker = page.getByRole("dialog", { name: "Открыть проект", exact: true })
  await expect(picker).toBeVisible()
  await picker.getByRole("button", { name: "Выбрать папку", exact: true }).click()
  await expect(picker).toBeHidden()
  await expect(page.locator('[data-component="composer-editor"]')).toHaveText("Помоги построить сценарий Loginom.")
})

test("the product starts a catalog conversation without asking for a folder", async ({ page }) => {
  await mockWorkspace(page, {
    name: "FirstProject",
    projects: [],
    sessions: [],
    seed: {
      locale: "ru",
      usedProjects: { sidecar: [] },
      storage: { "opencode.e2e.loginom-navigation": "1" },
    },
    provider: mockModel,
    onRpc: idleLoginomHeaderRpc,
  })
  const desktop = new URLSearchParams({
    server: SERVER,
    mode: "stopped",
    path: "/page/loginom-gui/catalog",
    loginomWindow: "taskbar",
  })
  await page.goto(`/e2e/utils/settings-wsl.html?${desktop}`)
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Построить сценарий Loginom" }) })
  await card.getByRole("button", { name: "Начать разговор" }).click()
  await page.getByRole("dialog", { name: "Построить сценарий Loginom" }).getByRole("button", { name: "Начать разговор" }).click()

  await expect(page.locator('[data-component="composer-editor"]')).toHaveText("Помоги построить сценарий Loginom.")
})

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`Loginom catalog lists only startable entries and opens Create your own at ${viewport.width}px`, async ({ page }, info) => {
    await page.setViewportSize(viewport)
    const rpc: string[] = []
    const prompts: string[] = []
    await mockWorkspace(page, {
      name: "Catalog",
      seed: { locale: "ru" },
      provider: mockModel,
      onRpc: ({ rpcID, method }) => {
        rpc.push(`${rpcID}/${method}`)

        if (rpcID === "loginom.own-skills" && method === "list") {
          return { output: { skills: [], importAvailable: true, scratchAvailable: true } }
        }
      },
      onPrompt: ({ sessionID }) => {
        prompts.push(sessionID)
      },
    })
    const inventory = page.waitForResponse(/\/api\/rpc\/loginom\.own-skills\/list(?:\?|$)/)
    await page.goto("/page/loginom-gui/catalog")
    await inventory
    const cards = page.getByRole("article")
    await expect(cards).toHaveCount(5)
    rpc.length = 0

    for (const name of ["Проверить на эталоне", "Сравнить версии", "Собрать пакет из SQL", "Внешнее обогащение данных"])
      await expect(page.getByRole("heading", { name, exact: true })).toHaveCount(0)
    await expect(page.getByText("Скоро", { exact: true })).toHaveCount(0)

    // A handful of cards needs no filters, and browsing starts nothing: no dialog, no request, no prompt.
    await expect(page.getByRole("group", { name: "Тип", exact: true })).toHaveCount(0)
    await expect(page.getByRole("searchbox")).toHaveCount(0)
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(page).toHaveURL(/\/page\/loginom-gui\/catalog$/)
    expect(rpc).toEqual([])
    expect(prompts).toEqual([])

    if (viewport.width === 1440) {
      await page.getByRole("heading", { name: "Улучшить", exact: true })
        .evaluate((heading) => heading.closest("article")?.scrollIntoView({ block: "start" }))
    }

    await page.screenshot({ path: info.outputPath(`catalog-${viewport.width}.png`), animations: "disabled" })

    const improve = cards.filter({ has: page.getByRole("heading", { name: "Улучшить", exact: true }) })
    await improve.getByRole("button", { name: "Запустить", exact: true }).click()
    await expect(page.getByRole("dialog", { name: "Улучшить", exact: true })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await page.getByRole("button", { name: "Создать своё", exact: true }).click()
    await expect(page.getByRole("heading", { name: "Новый навык", exact: true })).toBeVisible()
  })
}

test("the catalog offers an own skill only what can be done with it", async ({ page }) => {
  await mockWorkspace(page, {
    name: "Catalog",
    seed: { locale: "ru" },
    provider: mockModel,
    onRpc: ({ rpcID, method }) => {
      if (rpcID !== "loginom.own-skills" || method !== "list") return

      return {
        output: {
          skills: [
            {
              id: "my.0123456789abcdef0123456789abcdef",
              name: "Проверка таблицы",
              description: "Проверяет пропуски",
              origin: "scratch",
              status: "draft",
              accepted: false,
              blocked: false,
            },
          ],
          importAvailable: true,
          scratchAvailable: true,
        },
      }
    },
  })
  await page.goto("/page/loginom-gui/catalog?tab=mine")
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Проверка таблицы" }) })
  await expect(card.getByRole("button", { name: "Попробовать", exact: true })).toBeEnabled()
  await expect(card.getByRole("button", { name: "Включить", exact: true })).toBeEnabled()
  await expect(card.getByRole("button", { name: "Отправить на проверку", exact: true })).toHaveCount(0)
})
