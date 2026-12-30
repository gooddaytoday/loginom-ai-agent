import { expect, test, type Page } from "@playwright/test"
import { conversations, openLoginomProjects, sales, stock } from "../utils/loginom-projects"
import type { LoginomFolders } from "../utils/settings-wsl.fixture"
import { project as listed } from "../utils/app"
import { expectTargetSize } from "../utils/narrow-layout"

test.describe("project row", () => {
  const widths = [1440, 390]
  const prompt = (page: Page) => page.getByRole("textbox", { name: "Промпт", exact: true })
  // A touch window names the drawer's button after the panel in it.
  const tabs = (page: Page) => page.getByRole("button", { name: /^(Вкладки|Навигация по разговорам)$/ })

  const row = (page: Page, name: string) => {
    const sidebar = page.getByRole("navigation", { name: "Навигация по разговорам" })

    return {
      arrow: sidebar.getByRole("button", { name: `Разговоры проекта «${name}»`, exact: true }),
      name: sidebar.getByRole("button", { name, exact: true }),
      create: sidebar.getByRole("button", { name: `Новый разговор в проекте «${name}»`, exact: true }),
      menu: sidebar.getByRole("button", { name: `Действия — ${name}`, exact: true }),
    }
  }

  const open = async (page: Page, width: number, input?: Parameters<typeof openLoginomProjects>[1]) => {
    await page.setViewportSize({ width, height: 844 })
    const workspace = await openLoginomProjects(page, input)
    await expect(prompt(page)).toBeVisible({ timeout: 30_000 })
    const show = async () => {
      if (width === 390 && !(await workspace.sidebar.isVisible())) await tabs(page).click()
    }
    await show()

    return { ...workspace, show }
  }

  for (const width of widths) {
    test(`«+» starts a chat in the project with the cursor in the field at ${width}px`, async ({ page }) => {
      const { sidebar, show } = await open(page, width)
      const project = row(page, stock.name)
      await project.name.hover()
      await project.create.click()

      await expect(page.getByRole("button", { name: `Проект: ${stock.name}` })).toBeVisible()
      await expect(prompt(page)).toBeFocused()
      if (width === 390) await expect(sidebar).toBeHidden()
      await show()
      await expect(project.arrow).toHaveAttribute("aria-expanded", "false")
      // An unsent chat is not the project's page.
      await expect(project.name).not.toHaveAttribute("aria-current", "page")
    })

    test(`the name opens the project page and highlights its row at ${width}px`, async ({ page }) => {
      const { sidebar, show } = await open(page, width)
      const current = sidebar.getByRole("button", { name: conversations.sales.title, exact: true })
      await expect(current).toHaveAttribute("aria-current", "page")
      const highlight = await current.evaluate((element) => getComputedStyle(element).backgroundColor)
      const project = row(page, stock.name)
      await expect(project.name).not.toHaveAttribute("aria-current", "page")
      await project.name.click()

      await expect(page.getByRole("heading", { level: 1, name: stock.name, exact: true })).toBeVisible()
      if (width === 390) await expect(sidebar).toBeHidden()
      await show()
      await expect(project.name).toHaveAttribute("aria-current", "page")
      await page.mouse.move(width - 1, 1)
      await project.arrow.focus()
      await expect(project.name).toHaveCSS("background-color", highlight)
      await expect(project.arrow).toHaveAttribute("aria-expanded", "false")
      await expect(row(page, sales.name).name).not.toHaveAttribute("aria-current", "page")
    })

    test(`a long name leaves the row's buttons in the panel at ${width}px`, async ({ page }) => {
      const long = "Продажи по всем регионам и складам за прошлый и текущий финансовый год"
      const { sidebar } = await open(page, width, {
        projects: [sales, { ...stock, name: long }].map((item) => listed({ ...item, vcs: undefined })),
      })
      const project = row(page, long)
      await project.name.hover()
      const panel = await sidebar.boundingBox()

      for (const button of [project.arrow, project.create, project.menu]) {
        await expectTargetSize(button)
        const bounds = await button.boundingBox()
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(panel!.x + panel!.width)
      }

      await expect(project.name.locator("span[title]")).toHaveCSS("text-overflow", "ellipsis")
      expect(await project.name.locator("span[title]").evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(
        true,
      )
    })
  }

  test("the arrow, the name, «+» and «⋯» are separate keyboard buttons", async ({ page }) => {
    const { sidebar } = await open(page, 1440)
    const project = row(page, stock.name)
    await project.arrow.focus()
    await expect(project.arrow).toHaveAttribute("aria-expanded", "false")
    await page.keyboard.press("Enter")
    await expect(project.arrow).toHaveAttribute("aria-expanded", "true")
    await page.keyboard.press("Tab")
    await expect(project.name).toBeFocused()
    await page.keyboard.press("Tab")
    await expect(project.create).toBeFocused()
    await expect(project.create).toHaveCSS("opacity", "1")
    await page.keyboard.press("Tab")
    await expect(project.menu).toBeFocused()
    await page.keyboard.press("Shift+Tab")
    await page.keyboard.press("Enter")
    await expect(prompt(page)).toBeFocused()
    // Neither way into the project folds an open list.
    await project.name.click()
    await expect(page.getByRole("heading", { level: 1, name: stock.name, exact: true })).toBeVisible()
    await expect(project.arrow).toHaveAttribute("aria-expanded", "true")
    await expect(sidebar.getByRole("button", { name: conversations.stock.title, exact: true })).toBeVisible()
  })

  test("an open project without conversations says so", async ({ page }) => {
    const { sidebar } = await open(page, 1440, { sessions: [conversations.sales, conversations.loose] })
    await row(page, stock.name).arrow.click()
    await expect(sidebar.getByText("Разговоров пока нет", { exact: true })).toBeVisible()
    await row(page, stock.name).arrow.click()
    await expect(sidebar.getByText("Разговоров пока нет", { exact: true })).toHaveCount(0)
  })

  test("a deleted project leaves no page and no chat of its own behind", async ({ page }) => {
    // The mock server lists every conversation for any project, so there are none.
    const { sidebar } = await open(page, 1440, { sessions: [], path: "/", forgetProjects: true })
    const project = row(page, stock.name)
    await project.name.hover()
    await project.create.click()
    const label = page.locator('[data-component="new-session"] [data-action="prompt-project"]')
    await expect(label).toHaveAccessibleName(`Проект: ${stock.name}`)
    await prompt(page).fill("Сверь остатки")
    await project.name.click()
    await expect(page.getByRole("heading", { level: 1, name: stock.name, exact: true })).toBeVisible()

    await project.menu.click()
    await page.getByRole("menuitem", { name: "Удалить проект", exact: true }).click()
    await page.getByRole("dialog", { name: "Удалить проект" }).getByRole("button", { name: "Удалить проект" }).click()
    await expect(sidebar.getByText(stock.name, { exact: true })).toHaveCount(0)
    await expect(page.getByRole("heading", { level: 1, name: stock.name, exact: true })).toHaveCount(0)

    // The unsent message goes on without a project.
    await page.keyboard.press("Control+[")
    await expect(prompt(page)).toHaveText("Сверь остатки")
    await expect(label).toHaveAccessibleName("Без проекта")
  })

  test("a pinned project has the same row", async ({ page }) => {
    const { sidebar } = await open(page, 1440)
    const project = row(page, stock.name)
    await project.name.hover()
    await project.menu.click()
    await page.getByRole("menuitem", { name: "Закрепить", exact: true }).click()
    const pinned = sidebar.getByRole("region", { name: "Закреплённые", exact: true })
    await expect(pinned.getByRole("button", { name: stock.name, exact: true })).toBeVisible()

    await project.name.click()
    await expect(project.name).toHaveAttribute("aria-current", "page")
    await expect(project.arrow).toHaveAttribute("aria-expanded", "false")
    await project.arrow.click()
    await expect(pinned.getByRole("button", { name: conversations.stock.title, exact: true })).toBeVisible()
    await project.name.hover()
    await project.create.click()
    await expect(page.getByRole("button", { name: `Проект: ${stock.name}` })).toBeVisible()
    await expect(prompt(page)).toBeFocused()
    await expect(project.arrow).toHaveAttribute("aria-expanded", "true")
  })

  test.describe("on a touch screen", () => {
    test.use({ hasTouch: true, isMobile: true })

    test("every button of the row is there without hover", async ({ page }) => {
      await open(page, 390)
      const project = row(page, stock.name)

      for (const button of [project.arrow, project.name, project.create, project.menu]) {
        await expect(button).toHaveCSS("opacity", "1")
        await expectTargetSize(button)
      }
    })
  })
})

type Document = {
  name: string
  size: number
  text: { status: "ready" | "preparing" } | { status: "none"; reason: string }
}

const folders = (page: Page) =>
  page.evaluate(() => (window as unknown as Window & { loginomFolders: LoginomFolders }).loginomFolders)

/** The product on the page of the project «Склад», with the documents the server lists. */
async function openProjectPage(
  page: Page,
  input: { documents?: Document[]; desktop?: Partial<LoginomFolders>; width?: number } = {},
) {
  const documents = input.documents ?? []
  const asked = { count: 0 }
  await page.setViewportSize({ width: input.width ?? 1440, height: 900 })
  await page.addInitScript((value) => Object.assign(window, { loginomFolders: value }), input.desktop ?? {})
  const workspace = await openLoginomProjects(page, {
    onRpc: ({ rpcID, method }) => {
      if (rpcID !== "loginom.project-documents" || method !== "list") return
      asked.count++

      return { output: documents }
    },
  })
  await expect(page.getByRole("textbox", { name: "Промпт", exact: true })).toBeVisible({ timeout: 30_000 })
  if (input.width === 390) await page.getByRole("button", { name: "Вкладки", exact: true }).click()
  await workspace.sidebar.getByRole("button", { name: stock.name, exact: true }).click()
  await expect(page.getByRole("heading", { level: 1, name: stock.name, exact: true })).toBeVisible()

  return {
    ...workspace,
    documents,
    asked,
    instructions: page.getByRole("region", { name: "Инструкции", exact: true }),
    list: page.getByRole("region", { name: "Документы", exact: true }),
  }
}

test.describe("project page", () => {
  test("instructions and documents are visible without a click", async ({ page }) => {
    const view = await openProjectPage(page, {
      documents: [
        { name: "Описание API.docx", size: 20_480, text: { status: "ready" } },
        { name: "Скан договора.pdf", size: 3_500_000, text: { status: "none", reason: "scan" } },
      ],
      desktop: { instructions: { [stock.directory]: "Суммы показывай в тысячах." }, other: ["выгрузка.csv"] },
    })
    await expect(view.instructions.getByText("Суммы показывай в тысячах.")).toBeVisible()
    await expect(view.instructions.getByText("Действуют во всех разговорах этого проекта")).toBeVisible()
    await expect(view.instructions.getByRole("button", { name: "Изменить", exact: true })).toBeVisible()
    await expect(view.list.getByText("Word · 20 кБ")).toBeVisible()
    await expect(view.list.getByText("PDF · 3,3 МБ")).toBeVisible()
    await expect(view.list.getByText("В этом PDF нет текста, агент его не прочитает")).toBeVisible()
    await expect(page.getByRole("main").getByRole("region", { name: "Разговоры", exact: true })).toBeVisible()
    await expect(page.getByRole("tab")).toHaveCount(0)
    await expect(page.getByText("выгрузка.csv")).toBeHidden()
    await page.getByText("Другие файлы в папке").click()
    await expect(page.getByText("выгрузка.csv")).toBeVisible()
  })

  test("an empty project says what documents and instructions are for", async ({ page }) => {
    const view = await openProjectPage(page)
    await expect(view.instructions.getByRole("button", { name: "Добавить", exact: true })).toBeVisible()
    await expect(view.instructions.getByText(/^Например:/)).toBeVisible()
    await expect(view.list.getByText("Описание API, справочники, правила. Агент сам откроет нужное.")).toBeVisible()
    await expect(view.list.getByRole("button", { name: "Добавить документы" })).toBeVisible()
    await expect(page.getByText("Другие файлы в папке")).toHaveCount(0)
  })

  for (const close of ["Escape", "outside", "cross"]) {
    test(`unsaved instructions survive closing the window by ${close}`, async ({ page }) => {
      const view = await openProjectPage(page)
      await view.instructions.getByRole("button", { name: "Добавить", exact: true }).click()
      const dialog = page.getByRole("dialog", { name: "Инструкции проекта" })
      await expect(dialog.getByText(`Только для проекта «${stock.name}».`, { exact: false })).toBeVisible()
      await dialog.getByRole("textbox").fill("Отвечай коротко")
      if (close === "Escape") await page.keyboard.press("Escape")
      if (close === "outside") await page.mouse.click(5, 450)
      if (close === "cross") await dialog.getByRole("button", { name: /close|закрыть/i }).click()
      await expect(dialog).toBeHidden()
      await view.instructions.getByRole("button", { name: "Добавить", exact: true }).click()
      await expect(dialog.getByRole("textbox")).toHaveValue("Отвечай коротко")
      await expect(dialog.getByText("Не сохранено")).toBeVisible()
      await dialog.getByRole("button", { name: "Сохранить", exact: true }).click()
      await expect(dialog.getByText("Не сохранено")).toHaveCount(0)
      await page.keyboard.press("Escape")
      await expect(view.instructions.getByText("Отвечай коротко")).toBeVisible()
    })
  }

  test("adding tells what was replaced and what failed, each by name", async ({ page }) => {
    const view = await openProjectPage(page, {
      desktop: {
        added: [
          { name: "a.txt", status: "replaced" },
          { name: "b.txt", status: "failed", reason: "unavailable" },
          { name: "папка", status: "failed", reason: "notFile" },
        ],
      },
    })
    await expect(view.list.getByText(/^Описание API/)).toBeVisible()
    view.documents.push({ name: "a.txt", size: 10, text: { status: "preparing" } })
    await view.list.getByRole("button", { name: "Добавить документы" }).click()
    await expect(view.list.getByText("Готовим текст для агента…")).toBeVisible()
    await expect(view.list.getByText("Заменён: a.txt")).toBeVisible()
    await expect(view.list.getByRole("alert")).toHaveText([
      "Не получилось с файлом «b.txt»: не удалось прочитать или записать его",
      "Не добавлен «папка»: это не файл",
    ])
    view.documents[0] = { name: "a.txt", size: 10, text: { status: "ready" } }
    await expect(view.list.getByText("Готовим текст для агента…")).toHaveCount(0)
    const asked = view.asked.count
    await page.waitForTimeout(1500)
    expect(view.asked.count).toBe(asked)
  })

  test("dropped files are added by their paths and a failed replace still refreshes", async ({ page }) => {
    const view = await openProjectPage(page, {
      documents: [{ name: "old.pdf", size: 10, text: { status: "ready" } }],
      desktop: { replaced: { name: "old.pdf", status: "failed", reason: "unavailable" } },
    })
    const data = await page.evaluateHandle(() => {
      const transfer = new DataTransfer()
      transfer.items.add(new File(["x"], "api.json"))

      return transfer
    })
    await expect(view.list.getByText("old.pdf")).toBeVisible()
    const still = await view.list.boundingBox()
    await view.list.dispatchEvent("dragover", { dataTransfer: data })
    await expect(view.list.getByText("Отпустите файлы, чтобы добавить")).toBeVisible()
    // Nothing moves under the pointer: a drop on what has slid away would be lost.
    expect(await view.list.boundingBox()).toEqual(still)
    await view.list.dispatchEvent("drop", { dataTransfer: data })
    await expect.poll(async () => (await folders(page)).calls).toContain(
      `addProjectDocuments ${JSON.stringify({ directory: stock.directory, files: ["/data/api.json"] })}`,
    )
    await expect(view.list.getByText("Отпустите файлы, чтобы добавить")).toHaveCount(0)

    view.documents.push({ name: "new.pdf", size: 10, text: { status: "ready" } })
    await view.list.getByRole("button", { name: "Заменить — old.pdf" }).click()
    await expect(view.list.getByRole("alert")).toContainText("old.pdf")
    await expect(view.list.getByText("new.pdf")).toBeVisible()

    await view.list.getByRole("button", { name: "Открыть — old.pdf" }).press("Enter")
    view.documents.splice(0, 1)
    await view.list.getByRole("button", { name: "Удалить — old.pdf" }).click()
    await expect(page.getByText("Файл «old.pdf» перемещён в корзину")).toBeVisible()
    await expect(view.list.getByRole("button", { name: "Удалить — old.pdf" })).toHaveCount(0)
  })

  test("«⋯» renames a project and offers no settings", async ({ page }) => {
    const view = await openProjectPage(page)
    const updates: unknown[] = []
    page.on("request", (request) => {
      if (request.method() === "PATCH" && request.url().includes("/api/project/")) updates.push(request.postDataJSON())
    })
    await view.sidebar.getByRole("button", { name: stock.name, exact: true }).hover()
    await view.sidebar.getByRole("button", { name: `Действия — ${stock.name}`, exact: true }).click()
    await expect(page.getByRole("menuitem", { name: "Настройки проекта" })).toHaveCount(0)
    await page.getByRole("menuitem", { name: "Переименовать", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: "Переименовать" })
    await expect(dialog.getByRole("textbox")).toHaveValue(stock.name)
    await dialog.getByRole("textbox").fill("Остатки")
    await page.keyboard.press("Enter")
    await expect.poll(() => updates).toEqual([{ name: "Остатки" }])
    await expect(dialog).toBeHidden()
  })
})

test.describe("new project", () => {
  const start = async (page: Page, desktop: Partial<LoginomFolders> = {}) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.addInitScript((value) => Object.assign(window, { loginomFolders: value }), desktop)
    const workspace = await openLoginomProjects(page, {
      onRpc: ({ rpcID }) => (rpcID === "loginom.project-documents" ? { output: [] } : undefined),
    })
    await expect(page.getByRole("textbox", { name: "Промпт", exact: true })).toBeVisible({ timeout: 30_000 })
    await workspace.sidebar.getByRole("button", { name: "Новый проект", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: "Новый проект" })
    await expect(dialog.getByRole("textbox", { name: "Название проекта" })).toBeFocused()

    return { ...workspace, dialog }
  }
  const directory = "C:/Loginom/Loginom AI Agent/Проекты/Выручка"
  const heading = (page: Page) => page.getByRole("heading", { level: 1, name: "Выручка", exact: true })

  test("a name and Enter are enough, and the project's page opens", async ({ page }) => {
    const { dialog } = await start(page)
    await expect(dialog.getByRole("textbox", { name: "Инструкции" })).toBeHidden()
    await dialog.getByRole("textbox", { name: "Название проекта" }).fill("Выручка")
    await page.keyboard.press("Enter")
    await expect(heading(page)).toBeVisible()
    expect((await folders(page)).calls.filter((call) => /^(save|add)/.test(call))).toEqual([])
  })

  test("cancelling makes no folder", async ({ page }) => {
    const { dialog } = await start(page)
    await dialog.getByRole("textbox", { name: "Название проекта" }).fill("Выручка")
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    expect((await folders(page)).calls.filter((call) => call.startsWith("project "))).toEqual([])
  })

  test("instructions and documents typed at once reach the project, and a failed one is told", async ({ page }) => {
    const { dialog } = await start(page, {
      added: [{ name: "api.json", status: "failed", reason: "unavailable" }],
    })
    await dialog.getByRole("textbox", { name: "Название проекта" }).fill("Выручка")
    await dialog.getByText("Добавить инструкции и документы (можно позже)").click()
    await dialog.getByRole("textbox", { name: "Инструкции" }).fill("Считай в рублях")
    const chooser = page.waitForEvent("filechooser")
    await dialog.getByRole("button", { name: "Добавить документы" }).click()
    await (await chooser).setFiles([
      { name: "api.json", mimeType: "application/json", buffer: Buffer.from("{}") },
      { name: "лишний.txt", mimeType: "text/plain", buffer: Buffer.from("x") },
    ])
    await dialog.getByRole("button", { name: "Убрать — лишний.txt" }).click()
    await dialog.getByRole("button", { name: "Создать", exact: true }).click()

    await expect(heading(page)).toBeVisible()
    await expect(page.getByRole("region", { name: "Инструкции", exact: true }).getByText("Считай в рублях")).toBeVisible()
    await expect(page.getByRole("region", { name: "Документы", exact: true }).getByRole("alert")).toContainText("api.json")
    expect((await folders(page)).calls).toContain(
      `addProjectDocuments ${JSON.stringify({ directory, files: ["/data/api.json"] })}`,
    )
  })

  test("moving a conversation into a new project asks with the same window", async ({ page }) => {
    const { dialog, sidebar } = await start(page)
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    await sidebar.getByRole("button", { name: `Действия — ${conversations.loose.title}`, exact: true }).click()
    await page.getByRole("menuitem", { name: "Перенести в проект" }).click()
    await page.getByRole("menuitem", { name: "Новый проект…" }).click()
    await expect(dialog.getByRole("textbox", { name: "Название проекта" })).toBeFocused()
    await expect(dialog.getByText("Добавить инструкции и документы (можно позже)")).toBeVisible()
  })
})
