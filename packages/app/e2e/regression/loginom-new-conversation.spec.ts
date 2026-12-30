import { expect, test, type Page } from "@playwright/test"
import { Schema } from "effect"
import { REMOTE_SERVER, holdRoute, project, provider } from "../utils/app"
import { mockOpenCodeServer } from "../utils/mock-server"
import { conversations, openLoginomProjects, restoredDraft, sales, stock } from "../utils/loginom-projects"

// The product's own locale, without the English preference the shared config seeds.
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } })

const loose = /^C:\/Loginom\/Loginom AI Agent\/Без проекта\//

const folderOf = (create: Schema.JsonObject) =>
  Schema.decodeUnknownSync(Schema.Struct({ location: Schema.Struct({ directory: Schema.String }) }))(create).location
    .directory

test.describe("new conversation", () => {
  const projectDraft = restoredDraft("draft_sales", sales.directory)

  /** Opens the product and records the folder of every conversation the window creates. */
  async function open(page: Page, input: Parameters<typeof openLoginomProjects>[1] = {}) {
    const folders: string[] = []

    const view = await openLoginomProjects(page, {
      ...input,
      onSessionCreate: (body) => void folders.push(folderOf(body)),
    })

    const editor = page.locator('[data-component="composer-editor"]')

    const send = async (text = "Собери отчёт") => {
      await expect(editor).toBeEditable()
      await editor.fill(text)
      await editor.press("Enter")
    }

    return { ...view, editor, folders, send }
  }

  test("a seeded project draft sends to its project", async ({ page }) => {
    const view = await open(page, projectDraft)
    await view.send()
    await expect.poll(() => view.folders).toEqual([sales.directory])
  })

  const origins = {
    "a project's conversation": async (page: Page) => {
      const view = await open(page)
      await expect(page.getByRole("heading", { name: conversations.sales.title, exact: true })).toBeVisible()

      return view
    },
    "a project page": async (page: Page) => {
      const view = await open(page, { used: [sales.id] })
      await view.sidebar.getByRole("button", { name: "Продажи", exact: true }).click()
      await expect(page.getByRole("heading", { level: 1, name: "Продажи" })).toBeVisible()

      return view
    },
    "a project's draft": async (page: Page) => {
      const view = await open(page, projectDraft)
      await expect(view.editor).toBeEditable()

      return view
    },
    settings: async (page: Page) => {
      const view = await open(page)
      await page.getByRole("button", { name: "Настройки", exact: true }).click()
      await expect(page.getByTestId("settings-screen")).toBeFocused()

      return view
    },
    "the catalogue": async (page: Page) => {
      const view = await open(page)
      await page.getByRole("button", { name: "Каталог", exact: true }).click()
      await expect(page.getByRole("heading", { level: 1, name: "Каталог" })).toBeVisible()

      return view
    },
  }

  for (const [origin, from] of Object.entries(origins)) {
    for (const control of ["button", "Ctrl+N"]) {
      // Settings cover the sidebar.
      if (origin === "settings" && control === "button") continue

      test(`${control} from ${origin} starts without a project`, async ({ page }) => {
        const view = await from(page)

        // The button sits above the list of conversations, in the sidebar itself.
        if (control === "button")
          await page.getByRole("complementary").getByRole("button", { name: "Новый разговор", exact: true }).click()
        else await page.keyboard.press("Control+n")

        await expect(page.locator('[data-component="new-session"]')).toBeVisible()
        await expect(page.getByRole("heading", { name: "Что сделать в Loginom?" })).toBeVisible()
        await view.send()
        await expect.poll(() => view.folders).toEqual([expect.stringMatching(loose)])
      })
    }
  }

  test("Settings opened while the start screen prepares its folder stay open", async ({ page }) => {
    const settings = page.getByTestId("settings-screen")
    const back = page.getByRole("button", { name: "Назад в приложение", exact: true })
    await open(page, { forgetProjects: true, path: "/settings" })
    await expect(settings).toBeVisible()
    const folder = await holdRoute(page, (url) => url.pathname === "/api/experimental/project", { method: "POST" })
    const forgotten: string[] = []
    page.on("request", (request) => {
      if (request.method() === "DELETE" && request.url().includes("/api/experimental/project/")) forgotten.push(request.url())
    })

    // Without an open conversation the product starts a new one, once its folder is ready.
    await back.click()
    await folder.arrived
    await page.locator('[data-action="sidebar-settings"]').click()
    await expect(settings).toBeVisible()

    // The folder nobody needs any more is given back, and the screen the person chose stays.
    folder.release()
    await expect.poll(() => forgotten.length).toBe(1)
    await expect(settings).toBeVisible()

    await back.click()
    await expect(page.getByRole("heading", { name: "Что сделать в Loginom?" })).toBeVisible()
  })

  test("an unsent project draft keeps its text", async ({ page }) => {
    const view = await open(page, projectDraft)
    await view.editor.fill("Выручка по регионам")
    await page.keyboard.press("Control+n")
    await expect(view.editor).toHaveText("")
    await page.keyboard.press("Control+[")
    await expect(view.editor).toHaveText("Выручка по регионам")
  })

  test("a remote server keeps the conversation's folder", async ({ page }) => {
    const directory = "/data/remote"
    const folders: string[] = []

    await mockOpenCodeServer(page, {
      server: REMOTE_SERVER,
      directory,
      project: project({ id: "proj_remote", directory }),
      provider: provider(),
      sessions: [],
      pageMessages: () => ({ items: [] }),
      onSessionCreate: (body) => void folders.push(folderOf(body)),
    })

    const restored = restoredDraft("draft_remote", directory, REMOTE_SERVER)

    const view = await open(page, { path: restored.path, seed: { ...restored.seed, servers: [REMOTE_SERVER] } })
    await expect(view.editor).toBeEditable()
    await view.editor.fill("Первый черновик")
    // The old picker: no row «Без проекта».
    await page.locator('[data-component="new-session"] [data-action="prompt-project"]').click()
    await expect(page.getByRole("dialog").getByRole("option", { name: "Без проекта" })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await page.keyboard.press("Control+n")
    await expect(view.editor).toHaveText("")
    await view.send()
    await expect.poll(() => folders).toEqual([directory])
  })

  // Where the draft will start: the button in the message field, named for its project or «Без проекта».
  const label = (page: Page) => page.locator('[data-component="new-session"] [data-action="prompt-project"]')

  const choose = async (page: Page, row: string | RegExp) => {
    await label(page).click()
    await page.getByRole("dialog").getByRole("option", { name: row }).click()
    await expect(page.getByRole("dialog")).toHaveCount(0)
  }

  const none = "Без проекта"

  test("says where the chat will start and never names another project", async ({ page }) => {
    const view = await open(page)
    await page.keyboard.press("Control+n")
    await expect(label(page)).toHaveAccessibleName(none)
    await view.send()
    await expect.poll(() => view.folders).toEqual([expect.stringMatching(loose)])
  })

  test("is there with no projects at all", async ({ page }) => {
    await open(page, { projects: [], sessions: [], used: [], path: "/" })
    await expect(label(page)).toHaveAccessibleName(none)
    await page.keyboard.press("Control+Shift+O")
    await expect(page.getByRole("dialog").getByRole("option")).toHaveText([/Без проекта/, /Новый проект…/, /Открыть папку…/])
  })

  test("offers no project first, then the projects and any folder", async ({ page }) => {
    const view = await open(page)
    await page.keyboard.press("Control+n")
    await label(page).click()
    const dialog = page.getByRole("dialog")
    // The fixture's second server lists the same folders as projects this window has not used.
    await expect(dialog.getByRole("option")).toHaveText([
      /Без проекта/,
      /Продажи/,
      /Склад/,
      /Другие проекты/,
      /Новый проект…/,
      /Открыть папку…/,
    ])
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("Enter")
    await expect(dialog).toHaveCount(0)
    await expect(label(page)).toHaveAccessibleName(/Проект: (Продажи|Склад)/)
    await expect(view.editor).toBeFocused()
  })

  test("sends the chat to the chosen project", async ({ page }) => {
    const view = await open(page)
    await page.keyboard.press("Control+n")
    await choose(page, /Склад/)
    await expect(label(page)).toHaveAccessibleName("Проект: Склад")
    await view.send()
    await expect.poll(() => view.folders).toEqual([stock.directory])
  })

  test("sends a project's draft without a project once it is chosen", async ({ page }) => {
    const view = await open(page, projectDraft)
    await expect(label(page)).toHaveAccessibleName("Проект: Продажи")
    await choose(page, /Без проекта/)
    await expect(label(page)).toHaveAccessibleName(none)
    await view.send()
    await expect.poll(() => view.folders).toEqual([expect.stringMatching(loose)])
  })

  test("keeps the text, file and effort while the project changes, and leaves no private folder", async ({ page }) => {
    const prompts: unknown[] = []
    const creates: unknown[] = []
    const forgotten: string[] = []
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname

      if (request.method() === "DELETE" && path.startsWith("/api/experimental/project/"))
        forgotten.push(decodeURIComponent(path.slice("/api/experimental/project/".length)))
    })

    await openLoginomProjects(page, {
      forgetProjects: true,
      onFileWrite: () => {},
      onSessionCreate: (body) => void creates.push(body),
      onPrompt: ({ body }) => void prompts.push(body),
    })

    const editor = page.locator('[data-component="composer-editor"]')
    await page.keyboard.press("Control+n")
    await expect(label(page)).toHaveAccessibleName(none)
    await editor.fill("Разбери выгрузку")
    await page
      .locator('input[type="file"]')
      .setInputFiles({ name: "sales.csv", mimeType: "text/csv", buffer: Buffer.from("a,b\n1,2\n") })
    await expect(page.locator('[data-component="composer-attachments"]').getByText("sales.csv")).toBeVisible()
    await page.getByRole("button", { name: "Добавить изображения и файлы" }).click()
    await page.getByRole("menuitem", { name: /^Усилие/ }).hover()
    await page.getByRole("menuitemradio", { name: /high/i }).click()

    for (const row of [/Продажи/, /Без проекта/, /Склад/]) await choose(page, row)

    await expect(label(page)).toHaveAccessibleName("Проект: Склад")
    await expect(editor).toHaveText("Разбери выгрузку")
    await expect(page.locator('[data-component="composer-attachments"]').getByText("sales.csv")).toBeVisible()
    // Both private folders the draft left are forgotten, and no project is.
    await expect.poll(() => forgotten.length).toBe(2)
    expect(forgotten.filter((id) => !id.startsWith("registered:C:/Loginom/drafts/"))).toEqual([])
    await editor.press("Enter")
    await expect.poll(() => creates).toMatchObject([{ location: { directory: stock.directory }, model: { variant: "high" } }])
    await expect.poll(() => prompts).toMatchObject([{ metadata: { attachments: [{ name: "sales.csv" }] } }])
  })

  test("the cursor returns when the shell puts the page back in its place", async ({ page }) => {
    const view = await open(page, projectDraft)
    await expect(view.editor).toBeFocused()
    // What the shell does once a folder opened for the first time has loaded.
    const putBack = () =>
      page.locator('[data-component="new-session-page"]').evaluate((element) => element.parentElement!.append(element))
    await putBack()
    await expect(view.editor).toBeFocused()

    // A person who has moved on keeps their place.
    await label(page).click()
    await expect(page.getByRole("combobox", { name: "Поиск проектов" })).toBeFocused()
    await putBack()
    await page.waitForTimeout(200)
    await expect(page.getByRole("combobox", { name: "Поиск проектов" })).toBeFocused()
  })

  test("a project created from the label takes the same draft with its text", async ({ page }) => {
    const listed = [sales, stock].map((item) => project({ ...item, vcs: undefined }))
    // Like the server, lists a project from its registration on.
    page.on("request", (request) => {
      if (request.method() !== "POST" || new URL(request.url()).pathname !== "/api/experimental/project") return
      const { directory, name } = request.postDataJSON()

      if (name) listed.push(project({ id: `registered:${directory}`, directory, name, vcs: undefined }))
    })

    const view = await open(page, { projects: () => listed })
    await page.keyboard.press("Control+n")
    await expect(label(page)).toHaveAccessibleName(none)
    await view.editor.fill("Собери закупки за неделю")
    await label(page).click()
    await page.getByRole("dialog").getByRole("option", { name: /Новый проект…/ }).click()
    const dialog = page.getByRole("dialog", { name: "Новый проект" })
    // Closing the window without a project changes nothing.
    await dialog.getByRole("button", { name: "Отмена", exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(label(page)).toHaveAccessibleName(none)

    await label(page).click()
    await page.getByRole("dialog").getByRole("option", { name: /Новый проект…/ }).click()
    await expect(dialog.getByRole("textbox", { name: "Название проекта" })).toBeFocused()
    await page.keyboard.type("Закупки")
    await page.keyboard.press("Enter")
    await expect(dialog).toHaveCount(0)
    await expect(label(page)).toHaveAccessibleName("Проект: Закупки")
    await expect(page.getByRole("heading", { name: "Что сделать в Loginom?" })).toBeVisible()
    await expect(view.editor).toHaveText("Собери закупки за неделю")
    await expect(view.editor).toBeFocused()
    await view.editor.press("Enter")
    await expect.poll(() => view.folders).toEqual([expect.stringMatching(/\/Проекты\/Закупки$/)])
  })

  test("shows an ordinary project name whole in a wide window", async ({ page }) => {
    const name = "Интернет-магазин и склад"
    await open(page, {
      ...projectDraft,
      projects: [{ ...sales, name }, stock].map((item) => project({ ...item, vcs: undefined })),
    })
    await expect(label(page)).toHaveAccessibleName(`Проект: ${name}`)
    expect(
      await label(page)
        .getByText(name, { exact: true })
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true)
  })

  test("a project page has no label", async ({ page }) => {
    const view = await open(page, { used: [sales.id] })
    await view.sidebar.getByRole("button", { name: "Продажи", exact: true }).click()
    await expect(page.getByRole("heading", { level: 1, name: "Продажи" })).toBeVisible()
    await expect(view.editor).toBeEditable()
    await expect(label(page)).toHaveCount(0)
  })

  for (const width of [1440, 390]) {
    test(`a restored draft without a project says so and sends so at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      const id = "3f2b9c1e-restored"
      const directory = `C:/Loginom/drafts/${id}`
      const own = project({ id: "proj_private", directory, vcs: undefined, experimental: { hidden: true } })

      const view = await open(page, {
        ...restoredDraft("draft_restored", directory),
        projects: [
          ...[sales, stock].map((item) => project({ ...item, vcs: undefined })),
          own,
        ],
      })

      await expect(label(page)).toHaveAccessibleName(none)
      await view.send()
      await expect.poll(() => view.folders).toEqual([expect.stringMatching(loose)])
    })
  }
})
