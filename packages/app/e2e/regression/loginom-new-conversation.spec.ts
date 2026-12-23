import { expect, test, type Page } from "@playwright/test"
import { REMOTE_SERVER, draftHref, project, provider } from "../utils/app"
import { mockOpenCodeServer } from "../utils/mock-server"
import { conversations, openLoginomProjects, sales } from "../utils/loginom-projects"

// The product's own locale, without the English preference the shared config seeds.
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } })

const loose = /^C:\/Loginom\/Loginom AI Agent\/Без проекта\//

test.describe("new conversation", () => {
  // An unsent draft of the project «Продажи», as a window restores it.
  const projectDraft = {
    path: draftHref("draft_sales"),
    seed: {
      storage: {
        "opencode.window.settings-wsl-test.dat:tabs": [
          { type: "draft", draftID: "draft_sales", server: "sidecar", directory: sales.directory },
        ],
      },
    },
  }

  /** Opens the product and records the folder of every conversation the window creates. */
  async function open(page: Page, input: Parameters<typeof openLoginomProjects>[1] = {}) {
    const folders: string[] = []

    const view = await openLoginomProjects(page, {
      ...input,
      onSessionCreate: (body) => void folders.push((body.location as { directory: string }).directory),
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
      await expect(page.getByText(conversations.sales.title, { exact: true }).last()).toBeVisible()

      return view
    },
    "a project page": async (page: Page) => {
      const view = await open(page)
      await view.sidebar.getByRole("button", { name: "Продажи", exact: true }).hover()
      await view.sidebar.getByRole("button", { name: "Открыть страницу проекта" }).first().click()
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
      onSessionCreate: (body) => void folders.push((body.location as { directory: string }).directory),
    })
    const view = await open(page, {
      path: draftHref("draft_remote"),
      seed: {
        servers: [REMOTE_SERVER],
        storage: {
          "opencode.window.settings-wsl-test.dat:tabs": [
            { type: "draft", draftID: "draft_remote", server: REMOTE_SERVER, directory },
          ],
        },
      },
    })
    await expect(view.editor).toBeEditable()
    await view.editor.fill("Первый черновик")
    await page.keyboard.press("Control+n")
    await expect(view.editor).toHaveText("")
    await view.send()
    await expect.poll(() => folders).toEqual([directory])
  })
})
