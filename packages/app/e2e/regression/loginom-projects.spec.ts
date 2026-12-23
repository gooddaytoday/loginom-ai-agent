import { expect, test, type Page } from "@playwright/test"
import { conversations, openLoginomProjects, sales, stock } from "../utils/loginom-projects"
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
