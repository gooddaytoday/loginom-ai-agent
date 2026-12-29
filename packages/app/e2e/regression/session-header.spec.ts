import { SESSION_DESKTOP_MIN_WIDTH } from "@opencode/plugin/gui/builtin"
import type { SessionMessageInfo } from "@opencode/client/promise"
import { idleLoginomHeaderRpc, openLoginomWindowFixture } from "../utils/loginom-windows"
import { expect, test, type Page } from "@playwright/test"
import { holdRoute, NO_PROVIDER, project, REMOTE_SERVER, seed, SERVER, sessionHref, T0 } from "../utils/app"
import { conversations, openLoginomProjects, stock } from "../utils/loginom-projects"
import { fixture, mockStressTimeline } from "../utils/session-fixture"
import { reviewTabs } from "../utils/side-panel"
import { chooseUserMessageAction, openUserMessageMenu, userMessage, userText } from "../utils/timeline"
import { expectAppVisible, expectSessionTitle } from "../utils/waits"
import { mockRemoteServer, mockWorkspace, openSession } from "../utils/workspace"

const tabs = (page: Page) => page.locator('[data-slot="titlebar-tabs"] a')

test("Escape closes Delete session while the source menu still has focus", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const workspace = await mockWorkspace(page, { name: "Delete confirmation", provider: NO_PROVIDER })
  const [session] = workspace.sessions

  const desktop = new URLSearchParams({
    server: workspace.server,
    mode: "ready",
    path: sessionHref(session.id, "sidecar"),
  })

  await page.goto(`/e2e/utils/settings-wsl.html?${desktop}`)
  await expectSessionTitle(page, session.title)
  const editor = page.locator('[data-component="composer-editor"]')
  await expect(editor).toBeEditable()
  await editor.focus()
  await page.keyboard.press("ControlOrMeta+Shift+P")
  const palette = page.getByRole("dialog").filter({ has: page.getByRole("combobox") })
  await expect(palette.getByRole("combobox")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(palette).toBeHidden()
  await expect(editor).toBeFocused()

  await page.getByRole("button", { name: "More options", exact: true }).click()
  const menu = page.getByRole("menu")
  await expect(menu).toBeFocused()

  // Send Escape at mount, before deferred autofocus can move it to Cancel.
  const menuHadFocus = await menu.getByRole("menuitem", { name: "Delete…", exact: true }).evaluate((item) => {
    const menu = item.closest('[role="menu"]')

    return new Promise<boolean>((resolve) => {
      const observer = new MutationObserver(() => {
        const dialog = document.querySelector('[role="dialog"]')

        if (!dialog || dialog.textContent?.includes("Delete session") !== true) return
        observer.disconnect()
        const active = document.activeElement

        if (!active || !menu?.contains(active)) return resolve(false)
        active.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
        resolve(true)
      })

      observer.observe(document.body, { childList: true, subtree: true })
      item.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerType: "mouse" }))
    })
  })

  expect(menuHadFocus).toBe(true)
  await expect(page.getByRole("dialog", { name: "Delete session", exact: true })).toBeHidden()
  await expectSessionTitle(page, session.title)
})

for (const direction of ["ltr", "rtl"] as const) {
  test(`session header groups controls and exposes session details in ${direction}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openSession(page, {
      name: fixture.project.name,
      directory: fixture.directory,
      project: fixture.project,
      sessions: fixture.sessions,
      sessionID: fixture.targetID,
      seed: { tabs: [fixture.sourceID, fixture.targetID], settings: { general: { showStatus: true } } },
    })
    const header = page.locator("[data-session-title]")
    const project = header.locator('[data-slot="session-location-trigger"]')
    const review = page.getByRole("button", { name: "Toggle review", exact: true })
    const details = header.getByRole("button", { name: "Session details", exact: true })
    await expect(header.getByRole("heading")).toHaveText(fixture.expected.targetTitle)
    await page.evaluate((direction) => document.documentElement.setAttribute("dir", direction), direction)
    await expect(review).toBeVisible()
    await expect(details).toBeVisible()
    const options = header.getByRole("button", { name: "More options", exact: true })
    await expect(options).toBeVisible()
    await expect(page.locator('[data-slot="titlebar-v2"]').getByRole("button", { name: "Status" })).toHaveCount(0)
    const titleBounds = await header.getByRole("heading").boundingBox()
    expect(titleBounds).not.toBeNull()

    // The standard controls in the header highlight the same 28px band on hover.
    const usage = header.getByRole("button", { name: "Toggle session context", exact: true })
    await expect(usage).toBeVisible()

    const heights = await Promise.all(
      [project, header.getByRole("heading"), options, usage, details, review].map(
        async (control) => (await control.boundingBox())?.height,
      ),
    )

    expect(heights).toEqual([28, 28, 28, 28, 28, 28])

    for (const editing of [false, true]) {
      if (editing) {
        await header.getByRole("heading").click()
        await expect(header.getByRole("textbox")).toHaveValue(fixture.expected.targetTitle)
        await expect(header.getByRole("textbox")).toBeFocused()
      }

      await expect(header.locator('[data-slot="session-title-child"]')).toHaveCSS("padding-left", "4px")
      await expect(header.locator('[data-slot="session-title-child"]')).toHaveCSS("padding-right", "4px")
      await expect
        .poll(async () => {
          const [icon, title, sidebar, summary] = await Promise.all(
            [project, header.locator('[data-slot="session-title-child"]'), review, details].map((control) =>
              control.boundingBox(),
            ),
          )

          if (!icon || !title || !sidebar || !summary || !titleBounds) return false

          if (Math.abs(title.y - titleBounds.y) > 0.5 || Math.abs(title.height - titleBounds.height) > 0.5) return false

          return direction === "ltr"
            ? title.x > icon.x + icon.width &&
                title.x + title.width <= summary.x &&
                summary.x + summary.width <= sidebar.x
            : icon.x > title.x + title.width &&
                summary.x + summary.width <= title.x &&
                sidebar.x + sidebar.width <= summary.x
        })
        .toBe(true)
    }

    await header.getByRole("textbox").press("Escape")
    await expect(header.getByRole("heading")).toHaveText(fixture.expected.targetTitle)

    // The header stays one row at every width.
    for (const width of [900, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await expect
        .poll(async () => {
          const [location, title, summary, sidebar] = await Promise.all(
            [project, header.getByRole("heading"), details, review].map((control) => control.boundingBox()),
          )

          if (!location || !title || !summary || !sidebar) return false
          const middle = (box: { y: number; height: number }) => box.y + box.height / 2

          return (
            Math.abs(middle(location) - middle(title)) <= 0.5 &&
            Math.abs(middle(summary) - middle(sidebar)) <= 0.5 &&
            Math.abs(summary.height - sidebar.height) <= 0.5
          )
        })
        .toBe(true)

      const screenshot = test.info().outputPath(`header-${width}.png`)
      await page.screenshot({ path: screenshot })
      await test.info().attach(`header-${width}`, { path: screenshot, contentType: "image/png" })
    }

    await review.click()
    await expect(review).toHaveAttribute("aria-expanded", "true")
    await expect(page.locator("#review-panel")).toBeVisible()
    await review.click()
    await expect(review).toHaveAttribute("aria-expanded", "false")

    await options.click()
    const actions = page.getByRole("menu").filter({ has: page.getByRole("menuitem", { name: "Rename", exact: true }) })
    await expect(actions.getByRole("menuitem")).toHaveText(["Rename", "Export…", "Delete…"])
    await expect(actions.locator("svg")).toHaveCount(0)
    await actions.getByRole("menuitem", { name: "Rename", exact: true }).click()
    await expect(header.getByRole("textbox")).toBeFocused()
    await header.getByRole("textbox").press("Escape")

    await details.click()
    const menu = page.getByRole("dialog", { name: "Session details", exact: true })
    await expect(menu.getByRole("heading", { name: "Extensions", exact: true })).toBeVisible()
    await expect(menu.getByRole("button", { name: "MCP", exact: true })).toBeVisible()
    await expect(menu.getByRole("button", { name: "Plugins", exact: true })).toBeVisible()
    await expect(menu).not.toContainText(fixture.project.name)
    await expect(menu.getByText("No changes", { exact: true })).toHaveCount(0)
    await expect(details.locator('use[href="#opencode-v2-icon-window-analytics"]')).toHaveCount(1)

    await page.keyboard.press("Escape")
    await expect(menu).toBeHidden()
  })
}

// A frameless desktop window moves when its titlebar row is dragged. The session header continues that row through one
// area over the empty gap between the title and the actions, so no control sits under it.
for (const direction of ["ltr", "rtl"] as const) {
  test(`the desktop session header drags the window from the gap after the title in ${direction}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const promptCount = 18

    const prompts = Array.from({ length: promptCount }, (_, index) =>
      userMessage([userText(`Prompt ${index + 1}`)], { id: `msg_drag_${index + 1}`, created: T0 + index }),
    )

    await mockWorkspace(page, {
      name: fixture.project.name,
      directory: fixture.directory,
      project: fixture.project,
      sessions: [{ id: fixture.targetID, title: fixture.expected.targetTitle }],
      pageMessages: () => ({ items: prompts }),
    })
    await page.goto(
      `/e2e/utils/windows-menu.html?${new URLSearchParams({ server: fixture.serverKey, path: sessionHref(fixture.targetID, "sidecar") })}`,
    )
    const header = page.locator("[data-session-title]")
    const area = page.locator('[data-slot="session-header-drag"]')
    const options = header.getByRole("button", { name: "More options", exact: true })
    const actions = header.locator(".session-header-actions")
    const timeline = page.locator('[data-slot="session-timeline-scroll"] > .scroll-view__viewport')
    await expect(header.getByRole("heading")).toHaveText(fixture.expected.targetTitle)
    // The last prompt is in view only after the cold timeline has laid out and scrolled to its tail.
    const lastPrompt = timeline.getByText(`Prompt ${promptCount}`, { exact: true })
    await expect(lastPrompt).toBeVisible()
    await expect(lastPrompt).toBeInViewport()
    await page.evaluate((direction) => document.documentElement.setAttribute("dir", direction), direction)
    await expect(area).toHaveCSS("app-region", "drag")
    await expect(page.locator('[data-slot="shell-drag-inset"]')).toHaveCSS("app-region", "drag")

    const gap = header.locator('[data-slot="session-header-gap"]')

    const aligned = async () => {
      const [box, space, end, start, row] = await Promise.all([
        area.boundingBox(),
        gap.boundingBox(),
        options.boundingBox(),
        actions.boundingBox(),
        header.locator(".session-header-layout").boundingBox(),
      ])

      if (!box || !space || !end || !start || !row) return false

      const between =
        direction === "ltr"
          ? space.x >= end.x + end.width && space.x + space.width <= start.x
          : space.x + space.width <= end.x && space.x >= start.x + start.width

      return (
        between &&
        Math.abs(box.x - space.x) <= 0.5 &&
        Math.abs(box.width - space.width) <= 0.5 &&
        Math.abs(box.y - row.y) <= 0.5 &&
        Math.abs(box.height - row.height) <= 0.5
      )
    }

    await expect.poll(aligned).toBe(true)

    // The area lives outside the timeline's scroller, so scrolling leaves it over the header.
    const scrollTop = () => timeline.evaluate((element) => element.scrollTop)
    await expect.poll(scrollTop).toBeGreaterThan(0)
    const offset = await scrollTop()
    await timeline.hover()
    await page.mouse.wheel(0, -400)
    await expect.poll(scrollTop).toBeLessThan(offset)
    await expect.poll(aligned).toBe(true)

    // The rename field takes the gap's place, so the area steps aside until the title is back.
    await header.getByRole("heading").click()
    await expect(header.getByRole("textbox")).toBeFocused()
    await expect(area).toBeHidden()
    await header.getByRole("textbox").press("Escape")
    await expect.poll(aligned).toBe(true)
  })
}

// A new conversation and a project page have no header of their own, so a hidden sidebar left nothing to move the window by.
test("the product moves the window by one bar on pages without a header of their own", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const { sidebar } = await openLoginomProjects(page)
  const bar = page.locator('[data-slot="window-header"]')
  const create = page.locator('[data-action="new-conversation"]')
  const heading = page.getByRole("heading", { level: 1, name: "Что сделать в Loginom?" })
  await expectSessionTitle(page, conversations.sales.title)
  await expect(bar).toBeHidden()

  await sidebar.getByRole("button", { name: stock.name, exact: true }).click()
  await expect(page.getByRole("heading", { level: 1, name: stock.name, exact: true })).toBeVisible()
  await expect(bar).toHaveCSS("app-region", "drag")

  // The name above the button moves the window too; the button still takes its click.
  await expect(create.locator("xpath=..")).toHaveCSS("app-region", "drag")
  await expect(create).toHaveCSS("app-region", "no-drag")
  await create.click()
  await expect(heading).toBeVisible()
  await expect(bar).toHaveCSS("app-region", "drag")

  await page.keyboard.press("Control+b")
  await expect.poll(() => bar.boundingBox()).toMatchObject({ x: 0, width: 1280, height: 48 })

  // A page's name starts after the buttons that float over the bar while the sidebar is hidden.
  await page.keyboard.press("Control+b")
  await page.getByRole("button", { name: "Каталог", exact: true }).click()
  const name = bar.getByText("Каталог", { exact: true })
  const start = async () => (await name.boundingBox())!.x - (await bar.boundingBox())!.x
  await expect.poll(start).toBe(22)
  await page.keyboard.press("Control+b")
  await expect.poll(start).toBeGreaterThan(22)
})

test("the web session header leaves window dragging to the browser", async ({ page, viewport }) => {
  test.skip(
    (viewport?.width ?? 1280) < SESSION_DESKTOP_MIN_WIDTH,
    "Checks the desktop conversation header's drag region",
  )

  await mockStressTimeline(page)
  await seed(page, { tabs: [fixture.targetID] })
  await page.goto(sessionHref(fixture.targetID))
  const header = page.locator("[data-session-title]")
  await expect(header.getByRole("heading")).toHaveText(fixture.expected.targetTitle)
  await expect(page.locator('[data-slot="session-header-drag"]')).toHaveCount(0)
  await expect(page.locator('[data-slot="shell-drag-inset"]')).toHaveCount(0)
})

test.describe("location", () => {
  const root = "C:/OpenCode/Location"
  const worktree = "C:/OpenCode/Worktrees/location/quiet-falcon"
  const trigger = (page: Page) => page.locator('[data-slot="session-location-trigger"]')

  const workspace = {
    name: "Location",
    directory: root,
    project: { sandboxes: [worktree] },
    sessions: [{ id: "ses_location", title: "Location session", directory: worktree }],
  }

  test("collapses the worktree name, then the project, then the usage details, and only then truncates the title", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.clock.install()
    await openSession(page, {
      ...workspace,
      sessions: [{ id: "ses_location", title: "Investigate session header layout regression", directory: worktree }],
    })
    const header = page.locator("[data-session-title]")
    const project = header.locator('[data-slot="session-location-project"]')
    const worktreeName = header.locator('[data-slot="session-location-worktree"]')
    const location = header.locator('[data-slot="session-location-trigger"]')
    const row = header.locator(".session-header-layout")
    const review = page.getByRole("button", { name: "Toggle review", exact: true })
    const tooltip = page.getByRole("tooltip")
    const usage = header.getByRole("button", { name: "Toggle session context", exact: true })
    const usageMenu = header.getByRole("button", { name: "View context usage", exact: true })
    await expect(header.getByRole("button", { name: "More options", exact: true })).toBeVisible()
    await expect(project).toHaveText("Location")
    await expect(worktreeName).toHaveText("quiet-falcon")

    // The 130 px Files and steps button (#1674) shifts the collapse thresholds.
    const worktreeHiddenWidth = 780
    const projectHiddenWidth = 710
    const titleTruncatedWidth = 520

    // Keep the viewport fixed: a pane can narrow a session independently of the window.
    for (const state of [
      { width: 1000, project: true, worktree: true, usage: true, truncated: false },
      { width: worktreeHiddenWidth, project: true, worktree: false, usage: true, truncated: false },
      { width: projectHiddenWidth, project: false, worktree: false, usage: true, truncated: false },
      { width: 650, project: false, worktree: false, usage: false, truncated: false },
      { width: titleTruncatedWidth, project: false, worktree: false, usage: false, truncated: true },
      { width: worktreeHiddenWidth, project: true, worktree: false, usage: true, truncated: false },
      { width: 1000, project: true, worktree: true, usage: true, truncated: false },
    ]) {
      await row.evaluate((element, width) => (element.style.inlineSize = `${width}px`), state.width)
      await expect(project).toBeVisible({ visible: state.project })
      await expect(worktreeName).toBeVisible({ visible: state.worktree })
      await expect(usage).toBeVisible({ visible: state.usage })
      await expect(usageMenu).toBeVisible({ visible: !state.usage })
      await expect(header.locator(".session-location-worktree-icon")).toBeVisible()
      await expect
        .poll(() => header.getByRole("heading").evaluate((element) => element.scrollWidth > element.clientWidth))
        .toBe(state.truncated)
      await expect(header.getByRole("button", { name: "More options", exact: true })).toBeInViewport()
      await header.getByRole("heading").hover()
      await location.hover()

      if (state.project && state.worktree) {
        // Advance past the shared tooltip delay, so absence is not just its initial waiting period.
        await page.clock.fastForward(500)
        await expect(tooltip).toBeHidden()
      }

      if (!state.project || !state.worktree) await expect(tooltip).toHaveText("Location / quiet-falcon")
      await expect
        .poll(() =>
          location.evaluate((element) => {
            const icon = element.querySelector(".session-location-worktree-icon")?.getBoundingClientRect()
            const bounds = element.getBoundingClientRect()

            const separator = element
              .closest(".session-header-location")
              ?.querySelector(':scope > [data-slot="session-title-separator"]')
              ?.getBoundingClientRect()

            const label = element.querySelector('[data-slot="session-location-worktree"]')

            const end = label?.checkVisibility({ checkVisibilityCSS: true })
              ? label.getBoundingClientRect().right
              : icon?.right

            return !!end && !!separator && Math.abs(bounds.right - end - 6) <= 0.5 && bounds.right <= separator.left
          }),
        )
        .toBe(true)
      await header.screenshot({ path: test.info().outputPath(`location-${state.width}.png`) })
    }

    // Find takes room from the title, so the usage details give way, and come back once Find closes.
    const search = header.locator('[data-component="timeline-search-bar"] input')
    await row.evaluate((element, width) => (element.style.inlineSize = `${width}px`), worktreeHiddenWidth)
    await expect(usage).toBeVisible()
    await page.keyboard.press("ControlOrMeta+f")
    await expect(search).toBeFocused()
    await expect(usageMenu).toBeVisible()
    await header.screenshot({ path: test.info().outputPath("location-find-open.png") })
    await search.press("Escape")
    await expect(search).toHaveCount(0)
    await expect(project).toBeVisible()
    await expect(usage).toBeVisible()
    await header.screenshot({ path: test.info().outputPath("location-find-closed.png") })

    await row.evaluate((element) => element.style.removeProperty("inline-size"))
    await review.click()
    await expect(review).toHaveAttribute("aria-expanded", "true")
    await expect(worktreeName).toBeHidden()
    await review.click()
    await expect(worktreeName).toBeVisible()

    // A title change must refit even when the session container itself never resizes.
    await row.evaluate((element, width) => (element.style.inlineSize = `${width}px`), projectHiddenWidth)
    await expect(project).toBeHidden()
    await header.getByRole("heading").click()
    await header.getByRole("textbox").fill("Short title")
    await expect(project).toBeVisible()
    await expect(worktreeName).toBeVisible()
    await header.getByRole("textbox").press("Escape")
    await expect(project).toBeHidden()
    await expect(location).toHaveAccessibleName("Location / quiet-falcon")
    await expect(location).not.toHaveAttribute("title")
    await location.hover()
    await expect(tooltip).toHaveText("Location / quiet-falcon")
    await page.screenshot({ path: test.info().outputPath("location-tooltip.png") })
    await location.click()
    await expect(page.locator('[data-slot="session-location-card"]')).toBeVisible()
    await expect(tooltip).toBeHidden()
    await page.keyboard.press("Escape")
    await expect(page.locator('[data-slot="session-location-card"]')).toBeHidden()

    // The compact usage opens its details in a menu, which also opens the context panel.
    await row.evaluate((element, width) => (element.style.inlineSize = `${width}px`), titleTruncatedWidth)
    await usageMenu.click()
    const details = page.getByRole("menu", { name: "View context usage", exact: true })
    await expect(details).toContainText("Tokens0")
    await expect(details).toContainText("Cost$0.00")
    await expect(details).toContainText("Context0%")
    await page.screenshot({ path: test.info().outputPath("usage-menu.png") })
    await details.getByRole("menuitem", { name: "View context usage", exact: true }).click()
    await expect(details).toBeHidden()
    await expect(page.getByRole("tab", { name: "Context", exact: true })).toHaveAttribute("aria-selected", "true")
  })

  test("collapses to the project avatar when there is no worktree", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openSession(page, {
      ...workspace,
      sessions: [{ id: "ses_location", title: "Investigate session header layout regression", directory: root }],
    })
    const header = page.locator("[data-session-title]")
    const location = header.locator('[data-slot="session-location-trigger"]')
    const project = location.locator('[data-slot="session-location-project"]')
    const row = header.locator(".session-header-layout")
    await expect(header.getByRole("button", { name: "More options", exact: true })).toBeVisible()
    await expect(location.locator(".session-location-worktree-icon")).toHaveCount(0)

    for (const width of [1000, 360, 1000]) {
      await row.evaluate((element, width) => (element.style.inlineSize = `${width}px`), width)
      await expect(project).toBeVisible({ visible: width === 1000 })
      await location.hover()

      if (width === 360) expect(await location.boundingBox()).toMatchObject({ width: 28, height: 28 })
      await header.screenshot({ path: test.info().outputPath(`project-${width}.png`) })
    }
  })

  test("names the project and worktree, and the card copies the full path", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"])
    await openSession(page, { ...workspace, vcs: { current: "", default: "main" } })
    await expect(trigger(page).locator('[data-slot="session-location-project"]')).toHaveText("Location")
    await expect(trigger(page).locator('[data-slot="session-location-worktree"]')).toHaveText("quiet-falcon")
    await expect(trigger(page)).not.toContainText("/")
    await expect(trigger(page).locator('svg:has(use[href="#opencode-v2-icon-outline-worktree"])')).toBeVisible()
    await trigger(page).click()
    const card = page.locator('[data-slot="session-location-card"]')
    const path = card.getByRole("menuitem", { name: worktree, exact: true })
    await expect(card.getByText("No branch", { exact: true })).toBeVisible()
    await expect(card.getByRole("menuitem", { name: "No branch", exact: true })).toHaveCount(0)
    await expect(path).toHaveText(worktree)
    await expect(card.getByRole("menuitem", { name: "Copy path", exact: true })).toHaveCount(0)
    // Select actual text on the first line, not the empty half of a wrapped path's bounding box.
    await path.locator("bdi").dblclick({ position: { x: 32, y: 8 } })
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? "")).not.toBe("")
    await path.press("Enter")
    const actions = page.getByRole("menu", { name: worktree, exact: true })
    await expect(actions.getByRole("menuitem", { name: "Copy path", exact: true })).toBeFocused()
    await page.screenshot({ path: test.info().outputPath("path-flyout.png"), animations: "disabled" })
    await actions.getByRole("menuitem", { name: "Copy path", exact: true }).click()
    await expect(card).toBeHidden()
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(worktree)
  })

  test("Loginom names no worktree in the wide conversation header", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.setViewportSize({ width: 1920, height: 900 })
    await mockWorkspace(page, {
      ...workspace,
      onRpc: idleLoginomHeaderRpc,
      seed: {
        settings: { appearance: { sidebarOpen: false } },
        storage: { "opencode.e2e.loginom-navigation": "1" },
      },
    })

    const desktop = new URLSearchParams({
      server: SERVER,
      mode: "stopped",
      path: sessionHref(workspace.sessions[0].id, "sidecar"),
      loginomWindow: "taskbar",
    })

    await page.goto(`/e2e/utils/settings-wsl.html?${desktop}`)

    const row = page.locator("[data-session-title] .session-header-layout")
    await expect(page.locator('[data-slot="vertical-tabs-sidebar"]')).toHaveAttribute("data-state", "closed")
    await expect(page.getByRole("button", { name: "Toggle review", exact: true })).toHaveAttribute(
      "aria-expanded",
      "false",
    )
    await expect(row.getByRole("heading", { name: "Location session", exact: true })).toBeVisible()
    await expect(row.locator('[data-slot="session-location-project"]')).toBeVisible()
    await expect(row.locator('[data-slot="session-location-worktree"]')).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath("worktree-desktop-1920.png") })
  })

  for (const platform of ["web", "desktop"] as const) {
    test(`keeps the nested conversation project visible beside Files and steps on ${platform}`, async ({ page }, testInfo) => {
      await page.emulateMedia({ reducedMotion: "reduce" })
      await page.setViewportSize({ width: 1200, height: 900 })
      const name = "Quarterly sales and operations reports"
      const title = "Reconcile the imported account totals for the quarterly report"
      const id = "ses_nested_analysis"

      const workspace = {
        name,
        sessions: [
          { id: "ses_root_analysis", title: "Investigate the differences in the quarterly sales numbers" },
          { id: "ses_child_analysis", parentID: "ses_root_analysis", title: "Verify the imported regional transactions" },
          { id, parentID: "ses_child_analysis", title },
        ],
        onRpc: idleLoginomHeaderRpc,
        seed: {
          tabs: ["ses_root_analysis"],
          settings: { appearance: { sidebarOpen: true } },
          storage: { "opencode.e2e.loginom-navigation": "1" },
        },
      }

      await mockWorkspace(page, workspace)

      if (platform === "desktop") {
        const desktop = new URLSearchParams({
          server: SERVER,
          mode: "stopped",
          path: sessionHref(id, "sidecar"),
          loginomWindow: "taskbar",
        })

        await page.goto(`/e2e/utils/settings-wsl.html?${desktop}`)
      } else {
        await page.goto(sessionHref(id))
      }

      const header = page.locator("[data-session-title]")
      const project = header.locator('[data-slot="session-location-project"]')
      const location = header.locator('[data-slot="session-location-trigger"]')
      const trigger = header.getByRole("button", { name: "Files and steps", exact: true })
      await expect(header.getByRole("heading", { name: title, exact: true })).toBeVisible()
      await expect(header.getByRole("button", { name: "Verify the imported regional transactions" })).toBeVisible()
      await expect(trigger).toHaveAttribute("aria-expanded", "false")

      for (const width of [1200, 1024, 1280, 1440]) {
        await page.setViewportSize({ width, height: 900 })

        for (const expanded of [false, true]) {
          await test.step(`${width}px, panel ${expanded ? "open" : "closed"}`, async () => {
            if (expanded) {
              await trigger.click()
              await expect(page.getByRole("region", { name: "Files and steps", exact: true })).toBeVisible()
            }

            await expect(trigger).toHaveAttribute("aria-expanded", String(expanded))
            await page.screenshot({
              path: testInfo.outputPath(`nested-header-${width}-${expanded ? "open" : "closed"}.png`),
            })
            await expect(project).toHaveText(name)
            await expect(project).toBeVisible()
            await expect(project).toBeInViewport({ ratio: 1 })
            // A positive box can still show only padding or an ellipsis.
            await expect
              .poll(() =>
                project.evaluate((element) => {
                  const style = getComputedStyle(element)

                  return element.clientWidth - parseFloat(style.paddingInlineStart) - parseFloat(style.paddingInlineEnd)
                }),
              )
              .toBeGreaterThanOrEqual(24)

            if (width === 1024 && expanded) {
              const control = platform === "desktop" ? project : location
              const tooltip = page.getByRole("tooltip").filter({ hasText: name })
              await expect.poll(() => project.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true)
              await page.mouse.move(0, 0)
              await control.focus()
              await page.keyboard.press("Shift+Tab")
              await expect(control).not.toBeFocused()
              await expect(tooltip).toBeHidden()
              await page.keyboard.press("Tab")
              await expect(control).toBeFocused()
              await expect(tooltip).toBeVisible()
              await expect(control).toHaveAccessibleName(name)
              await expect(control).toHaveAccessibleDescription(name)
              await page.screenshot({ path: testInfo.outputPath("nested-project-tooltip-tab.png") })
              await page.keyboard.press("Tab")
              await expect(tooltip).toBeHidden()
            }

            if (await project.evaluate((element) => element.scrollWidth > element.clientWidth)) {
              const control = platform === "desktop" ? project : location
              await control.hover()
              await expect(page.getByRole("tooltip").filter({ hasText: name })).toBeVisible()
              await page.mouse.move(0, 0)
            }

            if (expanded) await trigger.click()
          })
        }
      }
    })
  }

  test("names another server only in the card, not the breadcrumb", async ({ page }) => {
    await mockWorkspace(page, { name: "Location", sessions: [] })
    await mockRemoteServer(page, {
      name: "apollo",
      directory: "/srv/remote/project",
      sessions: [
        {
          id: "ses_remote",
          title: "Remote session",
          directory: "/srv/remote/project",
          slug: "ses_remote",
          version: "dev",
          time: { created: 1, updated: 1 },
        },
      ],
    })
    await seed(page, { tabs: [{ session: "ses_remote", server: REMOTE_SERVER }] })
    await page.goto(sessionHref("ses_remote", REMOTE_SERVER))
    await expect(trigger(page).locator('[data-slot="session-location-project"]')).toHaveText("project")
    await expect(trigger(page)).not.toContainText("apollo")
    await trigger(page).click()
    await expect(page.locator('[data-slot="session-location-card"]').getByText("apollo", { exact: true })).toBeVisible()
  })

  test("copies the branch name and opens its worktree in the right-panel terminal", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"])
    await page.setViewportSize({ width: 1440, height: 900 })

    const { persistentPty } = await openSession(page, {
      ...workspace,
      vcs: (directory) => ({ current: directory === worktree ? "feature/branch-menu" : "main", default: "main" }),
      persistentPty: {},
    })

    await expect(page.getByRole("button", { name: "More options", exact: true })).toBeVisible()
    await trigger(page).click()
    const card = page.locator('[data-slot="session-location-card"]')
    const branch = card.getByRole("menuitem", { name: "feature/branch-menu", exact: true })
    await page.screenshot({ path: test.info().outputPath("branch-card.png"), animations: "disabled" })
    await branch.press("Enter")
    const actions = page.getByRole("menu", { name: "feature/branch-menu", exact: true })
    await expect(actions.getByRole("menuitem")).toHaveText(["Copy branch name", "Open in terminal"])
    await page.screenshot({ path: test.info().outputPath("branch-actions.png"), animations: "disabled" })
    await actions.getByRole("menuitem", { name: "Copy branch name", exact: true }).click()
    await expect(card).toBeHidden()
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("feature/branch-menu")

    await trigger(page).click()
    await branch.click()
    await actions.getByRole("menuitem", { name: "Open in terminal", exact: true }).click()
    await expect(card).toBeHidden()
    await expect.poll(() => persistentPty.created.map((item) => item.cwd)).toEqual([worktree])
    await expect.poll(() => persistentPty.sockets.length).toBe(1)
    persistentPty.output(persistentPty.created[0]!.id, "$ pwd\r\n" + worktree + "\r\n")
    const terminal = page.locator('[data-component="terminal"]')
    await expect(terminal).toHaveCSS("opacity", "1")
    await expect(terminal.locator("textarea")).toBeFocused()
    await expect
      .poll(async () => {
        const box = await terminal.boundingBox()
        const header = await page.locator("[data-session-title]").boundingBox()

        return !!box && !!header && box.x >= header.x + header.width
      })
      .toBe(true)
    await page.screenshot({ path: test.info().outputPath("branch-terminal.png"), animations: "disabled" })
  })

  for (const app of [
    { id: "vscode", label: "VS Code" },
    { id: "finder", label: "Finder" },
  ]) {
    test(`uses the selected ${app.label} app in the path submenu`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 })

      const mock = await mockWorkspace(page, {
        ...workspace,
        seed: {
          storage: {
            ...reviewTabs(worktree, "ses_location"),
            "opencode.global.dat:plugin.file.app": { app: app.id },
          },
        },
      })

      await page.goto(
        `/e2e/utils/windows-menu.html?${new URLSearchParams({
          server: mock.server,
          path: sessionHref("ses_location", "sidecar"),
          os: "macos",
          openApps: "1",
        })}`,
      )
      await expectSessionTitle(page, "Location session")
      await page.getByRole("button", { name: "Toggle review", exact: true }).click()
      // Opening review hands focus to the panel after its motion; let that finish before opening another menu.
      await expect(page.getByRole("complementary", { name: "Review and files", exact: true })).toBeFocused()
      await expect(page.getByRole("button", { name: `Open in ${app.label}`, exact: true })).toBeVisible()
      await trigger(page).click()
      await page.getByRole("menuitem", { name: worktree, exact: true }).click()
      const actions = page.getByRole("menu", { name: worktree, exact: true })

      if (app.id === "finder") {
        await expect(actions.getByRole("menuitem")).toHaveText(["Copy path", "Reveal in Finder"])

        return
      }

      await page.screenshot({ path: test.info().outputPath("path-open-app.png"), animations: "disabled" })
      await actions.getByRole("menuitem", { name: "Open in VS Code", exact: true }).click()
      await expect(page.getByLabel("Opened paths")).toHaveText(
        JSON.stringify([{ path: worktree, app: "Visual Studio Code" }]),
      )
    })
  }

  test("an app launch that never answers releases the Open in controls", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })

    const mock = await mockWorkspace(page, {
      ...workspace,
      seed: {
        storage: { ...reviewTabs(worktree, "ses_location"), "opencode.global.dat:plugin.file.app": { app: "vscode" } },
      },
    })

    // An editor that does not detach keeps its launch running until the user closes it.
    await page.goto(
      `/e2e/utils/windows-menu.html?${new URLSearchParams({
        server: mock.server,
        path: sessionHref("ses_location", "sidecar"),
        os: "macos",
        openApps: "1",
        holdOpen: "1",
      })}`,
    )
    await expectSessionTitle(page, "Location session")
    await page.getByRole("button", { name: "Toggle review", exact: true }).click()
    await expect(page.getByRole("complementary", { name: "Review and files", exact: true })).toBeFocused()
    // Control the launch timeout, not the page's initial focus and panel animation.
    await page.clock.install()
    const open = page.getByRole("button", { name: "Open in VS Code", exact: true })
    await open.click()
    await expect(page.getByLabel("Opened paths")).toContainText("Visual Studio Code")
    await expect(open).toBeDisabled()

    await page.clock.fastForward(10_000)
    await expect(open).toBeEnabled()
    await expect(page.getByText("Request failed", { exact: true })).toHaveCount(0)
  })

  test.describe("touch", () => {
    test.use({ hasTouch: true })

    test("shows the location bar under the mobile view tabs and opens path actions on tap", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await openSession(page, workspace)
      const bar = page.locator('[data-slot="session-location-bar"]')
      await expect(bar.locator('[data-slot="session-location-worktree"]')).toHaveText("quiet-falcon")
      await bar.locator('[data-slot="session-location-trigger"]').click()
      await expect(page.locator('[data-slot="session-location-card"] [data-slot="session-location-path"]')).toHaveText(
        worktree,
      )
      await page.getByRole("menuitem", { name: worktree, exact: true }).tap()
      const actions = page.getByRole("menu", { name: worktree, exact: true })
      await expect(actions.getByRole("menuitem", { name: "Copy path", exact: true })).toBeVisible()
      await expect
        .poll(() =>
          actions.evaluate((element) => {
            const bounds = element.getBoundingClientRect()

            return (
              bounds.left >= 16 &&
              bounds.right <= innerWidth - 16 &&
              bounds.top >= 16 &&
              bounds.bottom <= innerHeight - 16
            )
          }),
        )
        .toBe(true)
      await page.screenshot({ path: test.info().outputPath("path-flyout-mobile.png"), animations: "disabled" })
    })
  })
})

test.describe("rename", () => {
  test.skip(
    ({ viewport }) => (viewport?.width ?? 1280) < SESSION_DESKTOP_MIN_WIDTH,
    "These scenarios use the inline heading editor and permanent desktop tab strip",
  )

  const heading = (page: Page, name: string) => page.getByRole("heading", { name, exact: true })
  // Rename requests (`PATCH /api/session/:id`); the mock stores the new title for later reads.
  const renames: { sessionID: string; body: unknown }[] = []

  test.beforeEach(async ({ page }) => {
    renames.length = 0
    page.on("request", (request) => {
      const match = new URL(request.url()).pathname.match(/^\/api\/session\/([^/]+)$/)

      if (request.method() === "PATCH" && match) renames.push({ sessionID: match[1]!, body: request.postDataJSON() })
    })
    await openSession(page, {
      name: fixture.project.name,
      directory: fixture.directory,
      project: fixture.project,
      sessions: fixture.sessions,
      sessionID: fixture.targetID,
      seed: { tabs: [] },
    })
  })

  for (const commit of ["Enter", "blur", "click outside"]) {
    test(`saves the session heading on ${commit}`, async ({ page }) => {
      await heading(page, fixture.expected.targetTitle).click()
      const input = page.locator('input[data-slot="session-title-child"]')
      await expect(input).toBeFocused()
      await input.fill("Renamed session")

      const saved = page.waitForResponse(
        (response) =>
          response.request().method() === "PATCH" &&
          new URL(response.url()).pathname === `/api/session/${fixture.targetID}`,
      )

      if (commit === "Enter") await input.press("Enter")

      if (commit === "blur") await input.press("Tab")

      if (commit === "click outside") await page.locator('[data-component="composer-editor"]').click()
      expect((await saved).ok()).toBe(true)
      await expect(heading(page, "Renamed session")).toBeVisible()
      await expect(tabs(page).filter({ hasText: "Renamed session" })).toBeVisible()
      expect(renames).toEqual([{ sessionID: fixture.targetID, body: { title: "Renamed session" } }])
      await page.reload()
      await expectAppVisible(heading(page, "Renamed session"))
    })
  }

  for (const edit of [
    { name: "cancelled with Escape", value: "Discard this title", key: "Escape" },
    { name: "left empty", value: "   ", key: "Tab" },
  ]) {
    test(`keeps the session heading when the edit is ${edit.name}`, async ({ page }) => {
      await heading(page, fixture.expected.targetTitle).click()
      const input = page.locator('input[data-slot="session-title-child"]')
      await input.fill(edit.value)
      await input.press(edit.key)
      await expect(heading(page, fixture.expected.targetTitle)).toBeVisible()
      await page.reload()
      await expectAppVisible(heading(page, fixture.expected.targetTitle))
      expect(renames).toEqual([])
    })
  }

  test("keeps the draft when saving the session heading fails", async ({ page }) => {
    await page.route("**/api/session/*", (route) =>
      route.request().method() === "PATCH"
        ? route.fulfill({ status: 500, headers: { "access-control-allow-origin": "*" } })
        : route.fallback(),
    )
    await heading(page, fixture.expected.targetTitle).click()
    const input = page.locator('input[data-slot="session-title-child"]')
    await input.fill("Retry this title")
    await input.press("Tab")
    await expect(page.getByText("Request failed", { exact: true })).toBeVisible()
    await expect(input).toBeEnabled()
    await expect(input).toHaveValue("Retry this title")
    await expect(tabs(page).filter({ hasText: fixture.expected.targetTitle })).toBeVisible()
  })

  test("renames and closes the session tab from its context menu", async ({ page }) => {
    const tab = tabs(page).filter({ hasText: fixture.expected.targetTitle })
    await tab.click({ button: "right" })
    await expect(page.getByRole("menuitem", { name: "Rename", exact: true })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menuitem", { name: "Rename", exact: true })).toBeHidden()
    await expect(tab).toBeFocused()
    await tab.press("Shift+F10")
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click()
    const input = page.locator('[data-slot="tab-title"][contenteditable="plaintext-only"]')
    await expect(input).toBeFocused()
    await input.fill("Renamed from tab")
    await input.press("Enter")
    await expect(heading(page, "Renamed from tab")).toBeVisible()
    await expect.poll(() => renames).toEqual([{ sessionID: fixture.targetID, body: { title: "Renamed from tab" } }])
    await page.reload()
    await expectAppVisible(heading(page, "Renamed from tab"))
    const renamed = tabs(page).filter({ hasText: "Renamed from tab" })
    await renamed.click({ button: "right" })
    await page.getByRole("menuitem", { name: "Close tab", exact: true }).click()
    await expect(renamed).toBeHidden()
    await page.getByRole("button", { name: "Home", exact: true }).click()
    await expect(
      page.locator('[data-component="home-session-row"]').filter({ hasText: "Renamed from tab" }),
    ).toBeVisible()
  })

  test("renames an inactive tab without switching sessions", async ({ page }) => {
    await page.getByRole("button", { name: "Home", exact: true }).click()
    await page.locator('[data-component="home-session-row"]').filter({ hasText: fixture.expected.sourceTitle }).click()
    await expect(heading(page, fixture.expected.sourceTitle)).toBeVisible()
    await tabs(page).filter({ hasText: fixture.expected.targetTitle }).click({ button: "right" })
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click()
    const input = page.locator('[data-slot="tab-title"][contenteditable="plaintext-only"]')
    await expect(input).toBeFocused()
    await input.fill("Inactive tab renamed")
    await input.press("Tab")
    await expect(heading(page, fixture.expected.sourceTitle)).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`/session/${fixture.sourceID}$`))
    await tabs(page).filter({ hasText: "Inactive tab renamed" }).click()
    await expect(heading(page, "Inactive tab renamed")).toBeVisible()
    expect(renames).toEqual([{ sessionID: fixture.targetID, body: { title: "Inactive tab renamed" } }])
    await page.reload()
    await expectAppVisible(heading(page, "Inactive tab renamed"))
  })
})

test.describe("revert", () => {
  const messages = [
    { id: "msg_first", type: "user", text: "First prompt", time: { created: 1 } },
    {
      id: "msg_first_reply",
      type: "assistant",
      agent: "build",
      model: { id: "test", providerID: "opencode" },
      content: [{ type: "text", text: "First reply" }],
      time: { created: 2, completed: 3 },
    },
    { id: "msg_second", type: "user", text: "Second prompt", time: { created: 4 } },
  ] satisfies SessionMessageInfo[]

  const workspace = {
    name: "SessionMessageRevert",
    pageMessages: () => ({ items: messages }),
  }

  test("reverts directly to the selected user message", async ({ page }) => {
    const staged: { sessionID: string; messageID: string }[] = []
    const { session } = await openSession(page, { ...workspace, onRevertStage: (input) => staged.push(input) })
    const settles: string[] = []
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname
      const step = ["/interrupt", "/wait", "/revert/stage"].find((suffix) => path.endsWith(`/${session.id}${suffix}`))

      if (step) settles.push(step)
    })
    const message = page.locator('[data-message-id="msg_second"]')

    const response = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/session/${session.id}/revert/stage`,
    )

    // The newest prompt's revert undoes the last turn.
    await chooseUserMessageAction(page, message, "Edit question")
    expect((await response).ok()).toBe(true)

    await expect(page.getByRole("textbox", { name: "Prompt" })).toHaveText("Second prompt")
    expect(staged).toEqual([{ sessionID: session.id, messageID: "msg_second" }])
    // Interrupt acknowledges before the run settles, and the server refuses to stage while it is active.
    expect(settles).toEqual(["/interrupt", "/wait", "/revert/stage"])
  })

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    test(`Put it back on the question-edit toast restores the draft during its entrance at ${viewport.width}px`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport)
      const { session, editor } = await openSession(page, workspace)
      const prompt = page.getByRole("textbox", { name: "Prompt" })
      await editor.pressSequentially("Unsent draft")

      // Seek the real entrance between pointer down and up so the press does not depend on frame timing.
      await page.evaluate(() => {
        const pauseEntrance = (event: TransitionEvent) => {
          const toast = event.target

          if (!(toast instanceof HTMLElement) || !toast.matches('[data-sonner-toast][data-mounted="true"]')) return

          if (toast.querySelector("[data-title]")?.textContent !== "You can edit your question") return

          document.removeEventListener("transitionrun", pauseEntrance)

          for (const animation of toast.getAnimations()) {
            const duration = Number(animation.effect?.getComputedTiming().duration)

            if (!Number.isFinite(duration)) continue

            animation.pause()
            animation.currentTime = duration * 0.3
          }
        }

        document.addEventListener("transitionrun", pauseEntrance)
      })

      const message = page.locator('[data-message-id="msg_second"]')
      await chooseUserMessageAction(page, message, "Edit question")
      await expect(prompt).toHaveText("Second prompt")

      const toast = page.locator('[data-sonner-toast][data-mounted="true"]').filter({
        has: page.getByText("You can edit your question", { exact: true }),
      })

      await expect(toast).toBeVisible()
      await expect
        .poll(() =>
          toast.evaluate((element) => element.getAnimations().some((animation) => animation.playState === "paused")),
        )
        .toBe(true)

      const undo = toast.getByRole("button", { name: "Put it back", exact: true })

      const point = await undo.evaluate((button) => {
        const rect = button.getBoundingClientRect()

        return { x: rect.x + rect.width / 2, y: rect.y + 4 }
      })

      // The mock server never sends session.revert.staged, so Undo must work before that event.
      const cleared: string[] = []
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname

        if (request.method() === "DELETE" && path === `/api/session/${session.id}/revert`) cleared.push(path)
      })

      await page.mouse.move(point.x, point.y)
      await page.mouse.down()
      await toast.evaluate(async (element) => {
        for (const animation of element.getAnimations()) {
          const duration = Number(animation.effect?.getComputedTiming().duration)

          if (animation.playState === "paused" && Number.isFinite(duration)) animation.currentTime = duration * 0.6
        }

        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      })
      await page.mouse.up()

      await expect(prompt).toHaveText("Unsent draft")
      await expect.poll(() => cleared).toEqual([`/api/session/${session.id}/revert`])
    })
  }

  test("a second /undo before the staged event rewinds one prompt further, and /redo retires the toast", async ({
    page,
  }) => {
    const staged: { sessionID: string; messageID: string }[] = []
    const { session, editor } = await openSession(page, { ...workspace, onRevertStage: (input) => staged.push(input) })
    const prompt = page.getByRole("textbox", { name: "Prompt" })
    const undoToast = page.getByRole("button", { name: "Put it back", exact: true })

    const slash = async (command: string) => {
      await editor.press("ControlOrMeta+a")
      await editor.press("Backspace")
      await editor.pressSequentially(`/${command}`)
      await expect(
        page.locator('[data-component="composer-suggestions"] [data-suggestion-id][data-active]'),
      ).toContainText(`/${command}`)
      await editor.press("Enter")
    }

    // The mock server never sends session.revert.staged, so each step must build on the last request's result.
    await slash("undo")
    await expect(prompt).toHaveText("Second prompt")
    await expect(undoToast).toBeVisible()
    await slash("undo")
    await expect(prompt).toHaveText("First prompt")
    expect(staged).toEqual([
      { sessionID: session.id, messageID: "msg_second" },
      { sessionID: session.id, messageID: "msg_first" },
    ])

    const cleared = page.waitForResponse(
      (response) =>
        response.request().method() === "DELETE" &&
        new URL(response.url()).pathname === `/api/session/${session.id}/revert`,
    )

    await slash("redo")
    expect((await cleared).ok()).toBe(true)
    await expect(undoToast).toHaveCount(0)
  })

  test("the offer to undo a question edit leaves with its conversation", async ({
    page,
    viewport,
  }) => {
    const narrow = (viewport?.width ?? 1280) < SESSION_DESKTOP_MIN_WIDTH

    const switchTab = async (title: string) => {
      if (narrow) await page.locator('[data-slot="mobile-tabs-trigger"]').click()
      const links = narrow ? page.locator('[data-slot="mobile-tabs-drawer"] [data-titlebar-tab-link]') : tabs(page)
      await links.filter({ hasText: title }).click()
    }

    const staged: { sessionID: string; messageID: string }[] = []
    const cleared: string[] = []

    const { editor } = await openSession(page, {
      ...workspace,
      sessions: [
        { id: "ses_rewind_a", title: "Rewind source", revert: { messageID: "msg_second" } },
        { id: "ses_rewind_b", title: "Rewind other" },
      ],
      onRevertStage: (input) => staged.push(input),
    })

    page.on("request", (request) => {
      if (request.method() === "DELETE") cleared.push(new URL(request.url()).pathname)
    })
    const prompt = page.getByRole("textbox", { name: "Prompt" })
    await editor.pressSequentially("Draft in source")
    // The session is already reverted to msg_second, so msg_first is the newest prompt left.
    const message = page.locator('[data-timeline-row="UserMessage"][data-message-id="msg_first"]')
    await chooseUserMessageAction(page, message, "Edit question")
    await expect(prompt).toHaveText("First prompt")

    await switchTab("Rewind other")
    await expectSessionTitle(page, "Rewind other")

    // The offer to put it back leaves with its conversation, and what was rewound stays rewound.
    await expect(page.getByRole("button", { name: "Put it back", exact: true })).toHaveCount(0)
    expect(staged).toEqual([{ sessionID: "ses_rewind_a", messageID: "msg_first" }])
    expect(cleared).toEqual([])

    await switchTab("Rewind source")
    await expectSessionTitle(page, "Rewind source")
    await expect(prompt).toHaveText("First prompt")
  })

  test("redo restores every reverted message at once, as in the TUI", async ({ page }) => {
    const staged: { sessionID: string; messageID: string }[] = []

    const { editor } = await openSession(page, {
      ...workspace,
      sessions: [{ id: "ses_revert_redo", title: "Session message revert", revert: { messageID: "msg_first" } }],
      onRevertStage: (input) => staged.push(input),
    })

    const cleared = page.waitForResponse(
      (response) =>
        response.request().method() === "DELETE" &&
        new URL(response.url()).pathname === "/api/session/ses_revert_redo/revert",
    )

    await editor.pressSequentially("/redo")
    await expect(
      page.locator('[data-component="composer-suggestions"] [data-suggestion-id][data-active]'),
    ).toContainText("/redo")
    await editor.press("Enter")

    expect((await cleared).ok()).toBe(true)
    expect(staged).toEqual([])
  })

  test("hides revert actions in a child session", async ({ page }) => {
    await mockWorkspace(page, {
      ...workspace,
      sessions: [
        { id: "ses_parent", title: "Parent session" },
        { id: "ses_child", title: "Session message revert", parentID: "ses_parent" },
      ],
    })
    await page.goto(sessionHref("ses_child"))
    await expectSessionTitle(page, "Session message revert")
    const menu = await openUserMessageMenu(page, page.locator('[data-message-id="msg_second"]'))
    await expect(menu.getByRole("menuitem", { name: /^(Revert to here|Edit question)$/ })).toHaveCount(0)
  })
})

for (const [width, height] of [
  [360, 740],
  [390, 844],
  [1440, 900],
] as const) {
  test(`Loginom copies the confirmed path from the working package row at ${width}px`, async ({ page, context }, testInfo) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"])
    await page.setViewportSize({ width, height })
    await page.emulateMedia({ reducedMotion: "reduce" })
    const loginom = await openLoginomWindowFixture(page, 1, { canCopy: true })
    const row = page.getByRole("status", { name: "Рабочий пакет", exact: true })
    // The package is one line; a click opens it for the path and its copy button.
    const strip = row.locator("xpath=ancestor::details")
    const copy = strip.getByRole("button", { name: "Скопировать путь", exact: true })
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
    const newPath = "/demo/Продажи — версия 2.lgp"

    await expect(row.getByText("Продажи", { exact: true })).toBeVisible()
    await expect(copy).toBeHidden()
    await row.click()
    await expect(strip.getByText("/demo/Продажи.lgp", { exact: true })).toBeVisible()
    await expect(copy).toBeVisible()
    await expect(strip.getByText("Путь последнего сохранения", { exact: true })).toBeVisible()
    await copy.click()
    await expect.poll(clipboard).toBe("/demo/Продажи.lgp")

    const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Скопировано" })
    await toast.getByRole("button", { name: "Закрыть", exact: true }).click({ trial: true })

    const header = width < 768
      ? page.getByRole("tablist", { name: "Вид разговора", exact: true })
      : page.getByRole("button", { name: "Файлы и шаги", exact: true })

    const [notice, navigation, workingPackage] = await Promise.all([
      toast.boundingBox(), header.boundingBox(), strip.boundingBox(),
    ])

    if (!notice || !navigation || !workingPackage) throw new Error("Missing session control or notification bounds")

    expect.soft(notice.y).toBeGreaterThanOrEqual(navigation.y + navigation.height)
    expect.soft(notice.y).toBeGreaterThanOrEqual(workingPackage.y + workingPackage.height)
    await page.screenshot({ path: testInfo.outputPath(`working-package-toast-${width}.png`), animations: "disabled" })

    await loginom.save(newPath)
    await copy.click()
    await expect.poll(clipboard).toBe(newPath)
    await expect(strip.getByText(newPath, { exact: true })).toBeVisible()
    await expect(strip.getByText("Путь последнего сохранения", { exact: true })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath(`working-package-copy-${width}.png`), animations: "disabled" })

    await loginom.closePackage()
    await expect(strip.getByText("Путь последнего сохранения", { exact: true })).toBeVisible()
    await page.evaluate(() => navigator.clipboard.writeText(""))
    await copy.click()
    await expect.poll(clipboard).toBe(newPath)

    loginom.setUnavailable(true)
    await copy.click()
    await expect(page.getByText("Путь пакета недоступен", { exact: true })).toBeVisible()
    expect(await clipboard()).toBe(newPath)
    await expect(copy).toHaveCount(0)
  })
}

for (const width of [1280, 390]) {
  test(`Loginom package state and window menu at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await page.clock.install()
    const loginom = await openLoginomWindowFixture(page, 1, { accessFailures: 1, storedPath: true })
    const row = page.getByRole("status", { name: "Рабочий пакет", exact: true })
    await expect(row).toBeInViewport({ timeout: 30_000 })
    await expect(row.getByText("Продажи", { exact: true })).toBeVisible()
    await expect(row.getByText("не сохранено", { exact: true })).toBeVisible()
    const strip = row.locator("xpath=ancestor::details")
    await expect(strip.getByText("/common/demo/Продажи.lgp", { exact: true })).toBeHidden()
    await row.click()
    await expect(strip.getByText("/common/demo/Продажи.lgp", { exact: true })).toBeVisible()
    await expect(strip.getByText(/Правка обнаружена|окно открыто/)).toHaveCount(0)
    expect(loginom.snapshotRequests[0]).toEqual({
      directory: fixture.directory,
      body: { input: { sessionID: fixture.targetID } },
    })

    await loginom.save()
    await expect(row.getByText("не сохранено", { exact: true })).toHaveCount(0)
    await expect(strip.getByText(/Сохранение подтверждено: .+/)).toBeVisible()
    await expect(row.getByText("только чтение", { exact: true })).toBeVisible()
    expect(loginom.accessRequests).toEqual([
      { input: { sessionID: fixture.targetID, packagePath: "/common/demo/Продажи.lgp" } },
      { input: { sessionID: fixture.targetID, packagePath: "/common/demo/Продажи.lgp" } },
    ])

    loginom.setBusy()
    loginom.setBusyUnavailable(true)
    loginom.setUnavailable(true)
    await expect(row.getByText("только чтение", { exact: true })).toHaveCount(0)
    await expect(strip.getByText("/common/demo/Продажи.lgp", { exact: true })).toBeVisible()
    loginom.setBusyUnavailable(false)
    loginom.setUnavailable(false)
    await expect(row.getByText("только чтение", { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`package-row-${width}.png`) })

    const variables = page.getByText("Переменные", { exact: true })
    await expect(variables).toBeVisible()
    const table = page.getByRole("table", { name: "Переменные", exact: true })
    await expect(table).toHaveCount(0)
    expect(loginom.variableRequests).toHaveLength(0)
    await variables.click()
    await expect(page.getByText("Из сохранённого файла · список может быть неполным")).toBeVisible()
    const period = table.getByRole("row", { name: /Период/ })
    await expect(period).toContainText("Ноябрь")
    await expect(period.getByText("Фильтр продаж · Filter.Expression", { exact: true })).toBeVisible()
    await expect(period.getByRole("button")).toHaveCount(0)
    await expect(table.getByRole("row", { name: /Режим/ }).getByRole("cell", { name: "—", exact: true })).toHaveCount(2)
    expect(loginom.variableRequests).toEqual([
      { directory: fixture.directory, body: { input: { path: "/common/demo/Продажи.lgp", generation: 7 } } },
    ])
    await page.screenshot({ path: testInfo.outputPath(`conversation-variables-${width}.png`) })

    const trigger = page.getByRole("button", { name: "Loginom", exact: true })
    await trigger.click()
    const menu = page.getByRole("menu", { name: "Loginom", exact: true })
    const showWindows = menu.getByRole("menuitem", { name: /Показать окно/ })
    const own = menu.getByRole("menuitem", { name: /Продажи по регионам.*Показать окно/ })
    const other = menu.getByRole("menuitem", { name: /Проверка импорта.*Показать окно/ })
    await expect(showWindows).toHaveCount(2)
    // The name goes without the extension; the path under it stays the file's.
    await expect(own).toContainText("Продажи · ")
    await expect(own).toContainText("только чтение")
    await expect(other).toContainText("Нет открытого пакета")
    await expect(other).not.toContainText("не сохранено")
    await expect(other).toContainText("свёрнуто")
    await expect(own.getByText("Показать окно", { exact: true })).toBeInViewport({ ratio: 1 })
    await expect(other.getByText("Показать окно", { exact: true })).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: testInfo.outputPath(`windows-menu-${width}.png`) })

    await other.click()
    await expect(page.getByText("Выберите окно Loginom на панели задач", { exact: true })).toBeVisible()
    await expect(menu).toBeHidden()
    expect(JSON.parse((await loginom.showRequest()) ?? "")).toEqual({
      sessionID: fixture.sourceID,
      location: { directory: fixture.directory },
      identity: { generation: 7, openedAt: T0 },
      fromSessionID: fixture.targetID,
    })

    await trigger.press("Enter")
    await expect(other).toBeVisible()
    loginom.replaceOther()
    await other.click()
    await expect(page.getByText("Для этого разговора пока нет окна Loginom.", { exact: true })).toBeVisible()
    await expect(menu).toBeHidden()
    expect(JSON.parse((await loginom.showRequest()) ?? "").identity).toEqual({ generation: 7, openedAt: T0 })
    await trigger.press("Enter")
    await expect(menu).toBeVisible()
    await loginom.closePackage()
    await expect(showWindows).toHaveCount(1)
    await expect(own).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(menu).toBeHidden()
    // A closed package is no longer marked as unsaved.
    await expect(row.getByText("не сохранено", { exact: true })).toHaveCount(0)
    await expect(row.getByText("Пакет без имени", { exact: true })).toHaveCount(0)
    await expect(variables).toHaveCount(0)
    await expect(table).toHaveCount(0)

    if (width === 1280) {
      await page.getByRole("button", { name: "Главная", exact: true }).click()
      await expect(row).toHaveCount(0)
      const calls = loginom.snapshotRequests.length
      await page.clock.fastForward(10_000)
      expect(loginom.snapshotRequests).toHaveLength(calls)
    }
  })
}

for (const width of [1280, 390]) {
  test(`Loginom untitled package shows unread variables until it has a saved file at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    const loginom = await openLoginomWindowFixture(page, 1, { untitled: true, storedPath: true })
    const row = page.getByRole("status", { name: "Рабочий пакет", exact: true })
    const unread = page.getByRole("region", { name: "Переменные", exact: true })
    const table = page.getByRole("table", { name: "Переменные", exact: true })

    await expect(row.getByText("Пакет без имени", { exact: true })).toBeVisible()
    await expect(row.getByText("не сохранено", { exact: true })).toBeVisible()
    await row.click()
    await expect(unread).toHaveCount(0)
    await expect(page.getByText("Переменные", { exact: true })).toHaveCount(0)
    await expect(table).toHaveCount(0)
    expect(loginom.variableRequests).toHaveLength(0)
    expect(loginom.schemaRequests).toHaveLength(0)
    await page.screenshot({ path: testInfo.outputPath(`untitled-variables-${width}.png`) })

    await loginom.save()
    await expect(row.getByText("Продажи", { exact: true })).toBeVisible()
    await expect(unread).toHaveCount(0)
    expect(loginom.variableRequests).toHaveLength(0)
    await page.getByText("Переменные", { exact: true }).click()
    await expect(table.getByRole("row", { name: /Период/ })).toContainText("Ноябрь")
    expect(loginom.variableRequests).toHaveLength(1)

    await loginom.closePackage()
    // The line keeps the last saved name; a closed package offers no variables.
    await expect(row.getByText("Продажи", { exact: true })).toBeVisible()
    await expect(page.getByText("Переменные", { exact: true })).toHaveCount(0)
  })

  test(`Loginom working package variables open schema nodes at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    const loginom = await openLoginomWindowFixture(page, 1, { savedSchema: true, storedPath: true })
    const graph = page.getByRole("region", { name: "Схема пакета" })
    const row = page.getByRole("status", { name: "Рабочий пакет", exact: true })

    for (const label of ["Фильтр продаж", "Внутренняя проверка"]) {
      loginom.setSchemaAvailable(true)
      const before = loginom.schemaRequests.length
      // Coming back from the diagram may or may not have kept the line and its section open.
      await expect(row).toBeVisible()
      const section = page.getByText("Переменные", { exact: true })

      if (!(await section.isVisible())) await row.click()
      const table = page.getByRole("table", { name: "Переменные", exact: true })
      await expect(section).toBeVisible()

      if (!(await table.isVisible())) await section.click()
      const usage = table.getByRole("button", { name: `${label} · Filter.Expression`, exact: true })

      await expect(usage).toBeVisible()
      loginom.setSchemaAvailable(false)
      await usage.click()
      await expect(graph.getByRole("button", { name: label, exact: true })).toHaveAttribute("aria-pressed", "true")
      await expect(page.getByRole("heading", { name: label, exact: true })).toBeVisible()
      // The first node reads the saved diagram; a later one may reuse it.

      if (label === "Фильтр продаж") expect(loginom.schemaRequests).toHaveLength(before + 1)

      if (label === "Внутренняя проверка")
        await page.screenshot({ path: testInfo.outputPath(`conversation-schema-node-${width}.png`) })

      // In a narrow window the diagram covers the chat; in a wide one it closes with its own button.
      if (width === 390) await page.keyboard.press("Escape")
      else await page.getByRole("button", { name: "Схема", exact: true }).click()
      await expect(row).toBeVisible()
      await expect(graph).toBeHidden()
    }
  })
}

test("Loginom package state leaves the menu hidden without the windows RPC", async ({ page }) => {
  await page.clock.install()

  const reply = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/rpc/loginom.windows/list",
  )

  const loginom = await openLoginomWindowFixture(page, 1, { noWindowList: true, accessFailures: 10 })
  expect((await reply).ok()).toBe(false)
  await expect(page.getByRole("status", { name: "Рабочий пакет" }).getByText("Продажи", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Loginom", exact: true })).toHaveCount(0)
  await expect.poll(() => loginom.accessRequests.length).toBe(3)
  await page.clock.fastForward(10_000)
  expect(loginom.accessRequests).toHaveLength(3)
})

test("Loginom package state reads the other window's save status only from its fresh snapshot", async ({ page }) => {
  await page.clock.install()
  const loginom = await openLoginomWindowFixture(page, 1, { peerPackage: true })
  const trigger = page.getByRole("button", { name: "Loginom", exact: true })
  await expect(trigger).toBeVisible({ timeout: 30_000 })
  expect(loginom.peerSnapshotRequests).toHaveLength(0)
  await trigger.click()
  const menu = page.getByRole("menu", { name: "Loginom", exact: true })
  const other = menu.getByRole("menuitem", { name: /Проверка импорта.*Показать окно/ })
  await expect(other).toContainText("Импорт.lgp")
  await expect(other).toContainText(" · сохранено")
  expect(loginom.peerSnapshotRequests[0]).toEqual({
    directory: fixture.directory,
    body: { input: { sessionID: fixture.sourceID } },
  })

  loginom.editPeer()
  await expect(other).toContainText(" · не сохранено")
  loginom.stalePeer()
  await expect(other).toContainText("состояние сохранения неизвестно")
  await expect(other).not.toContainText("сохранено")

  await page.keyboard.press("Escape")
  await expect(menu).toBeHidden()
  const calls = loginom.peerSnapshotRequests.length
  await page.clock.fastForward(10_000)
  expect(loginom.peerSnapshotRequests).toHaveLength(calls)
})

test("Loginom package state stays in the header at the newest message of a long conversation", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await openLoginomWindowFixture(page, 23)

  await expect(page.getByText("Обсуждение отчёта, шаг 23.", { exact: true })).toBeInViewport()
  await expect(page.getByText("Обсуждение отчёта, шаг 1.", { exact: true })).not.toBeInViewport()
  const row = page.getByRole("status", { name: "Рабочий пакет", exact: true })
  await expect(row).toBeInViewport()
  await expect(row.getByText("не сохранено", { exact: true })).toBeVisible()
})

for (const { width, focused } of [
  { width: 1440, focused: "menu" },
  { width: 390, focused: "menu" },
  { width: 390, focused: "path submenu" },
  { width: 390, focused: "trigger" },
  { width: 390, focused: "composer" },
]) {
  test(`the session location preserves focus after the project loads at ${width}px from the ${focused}`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await seed(page, { storage: { "opencode.e2e.loginom-navigation": "1" } })
    const projectResponse = Promise.withResolvers<Awaited<ReturnType<typeof holdRoute>>>()
    await openLoginomWindowFixture(page, 1, {
      beforeOpen: async () => projectResponse.resolve(await holdRoute(page, /\/api\/project(\?|$)/, { method: "GET" })),
    })

    const location = page.locator(width === 390 ? '[data-slot="session-location-bar"]' : "[data-session-title]")
    const trigger = location.locator('[data-slot="session-location-trigger"]')
    const name = fixture.project.name
    const projectButton = location.locator('button[data-slot="session-location-project"]')
    const error = page.getByText("Что-то пошло не так", { exact: true })
    const transcript = page.getByText("Соберём отчёт по продажам.", { exact: true })
    const openMenu = page.locator('[data-slot="session-location-card"]')
    const expectedFocus = focused === "composer" ? page.locator('[data-component="composer-editor"]') : trigger
    const hold = await projectResponse.promise
    const request = await hold.arrived

    try {
      await expectAppVisible(transcript)
      await expect(trigger).toBeVisible()
      await expect(projectButton).toHaveCount(0)

      if (focused === "menu" || focused === "path submenu") {
        await trigger.press("ArrowDown")
        await expect(openMenu.getByRole("menuitem").and(page.locator(":focus"))).toBeVisible()

        if (focused === "path submenu") {
          await openMenu.locator('[data-slot="session-location-path"]').press("ArrowRight")
          await expect(page.getByRole("menuitem", { name: "Скопировать путь", exact: true })).toBeFocused()
        }
      } else {
        await expectedFocus.focus()
        await expect(expectedFocus).toBeFocused()
      }
    } finally {
      hold.release()
    }

    expect((await request.response())?.status()).toBe(200)
    await expect(projectButton.or(error)).toBeVisible()
    expect(await error.allTextContents()).toEqual([])
    await expect(projectButton).toHaveAccessibleName(name)
    await expect(transcript).toBeVisible()
    await expect(openMenu).toHaveCount(0)
    await expect(expectedFocus).toBeFocused()

    await trigger.press("ArrowDown")
    const projectItem = page.getByRole("menu", { name, exact: true }).getByRole("menuitem", { name, exact: true })
    await expect(projectItem).toBeFocused()
    await projectItem.press("Enter")
    await page.getByRole("heading", { name, exact: true, level: 1 }).waitFor()
    await expect(page.getByRole("region", { name: `Новый разговор в проекте «${name}»`, exact: true })).toBeVisible()
  })
}

for (const width of [1440, 390]) {
  test(`project archival restores focus from the folder submenu at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    const checkout = "reports-checkout"
    const directory = `C:/OpenCode/${checkout}`
    const sessionID = "ses_reports"
    const name = "Отчёты"
    const reports = project({ id: "proj_reports", name, directory })

    const { push } = await mockWorkspace(page, {
      name,
      directory,
      project: reports,
      sessions: [{ id: sessionID }],
      onRpc: idleLoginomHeaderRpc,
      seed: { locale: "ru", storage: { "opencode.e2e.loginom-navigation": "1" } },
    })

    const desktop = new URLSearchParams({
      server: SERVER,
      mode: "stopped",
      path: sessionHref(sessionID, "sidecar"),
      loginomWindow: "taskbar",
    })

    await page.goto(`/e2e/utils/settings-wsl.html?${desktop}`)

    // The product names no worktree or branch; its menu keeps the folder's submenu.
    const location = page.locator(
      width === 390 ? '[data-slot="session-location-bar"]' : '[data-slot="session-timeline-scroll"] [data-session-title]',
    )

    const projectButton = location.locator('button[data-slot="session-location-project"]')
    const menuButton = location.locator('[data-slot="session-location-trigger"]')
    const menu = page.getByRole("menu", { name, exact: true })
    const folder = menu.getByRole("menuitem", { name: directory, exact: true })
    const copyPath = page.getByRole("menuitem", { name: "Скопировать путь", exact: true })
    await expect(projectButton).toHaveAccessibleName(name)
    await menuButton.press("ArrowDown")
    await expect(menu.getByRole("menuitem", { name: "Локальный репозиторий", exact: true })).toHaveCount(0)
    await folder.press("ArrowRight")
    await expect(copyPath).toBeFocused()

    await push([
      {
        type: "project.updated",
        id: "evt_reports_archived",
        created: T0 + 1,
        data: { ...reports, time: { ...reports.time, archived: T0 + 1 } },
      },
    ])

    await expect(menu).toBeHidden()
    await expect(copyPath).toBeHidden()
    await expect(location.getByRole("button", { name: checkout, exact: true })).toBeFocused()
  })
}

test("the saved project conversation survives five reloads at 390px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await seed(page, { storage: { "opencode.e2e.loginom-navigation": "1" } })
  await openLoginomWindowFixture(page)

  const transcript = page.getByText("Соберём отчёт по продажам.", { exact: true })
  const location = page.locator('[data-slot="session-location-bar"]')
  const projectButton = location.locator('button[data-slot="session-location-project"]')
  const trigger = location.locator('[data-slot="session-location-trigger"]')
  const error = page.getByText("Что-то пошло не так", { exact: true })
  await expectAppVisible(transcript)

  for (let reload = 1; reload <= 5; reload++) {
    await test.step(`reload ${reload}`, async () => {
      await page.reload()
      await expect(projectButton.or(error)).toBeVisible()
      expect(await error.allTextContents()).toEqual([])
      await expect(transcript).toBeVisible()
      await expect(trigger).toBeVisible()
    })
  }
})

test("a window that has to go asks about its unsaved package while another read of it is still running", async ({ page }) => {
  const loginom = await openLoginomWindowFixture(page)
  await expect(page.getByText("Соберём отчёт по продажам.", { exact: true })).toBeVisible({ timeout: 30_000 })
  await loginom.leave(2)
  const notice = page.getByText("Окно Loginom нужно открыть заново: сохраните пакет или откажитесь от изменений.")
  await expect(notice).toBeVisible()
  expect(await notice.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await expect(page.getByRole("button", { name: "Сохранить в Loginom", exact: true })).toBeVisible()
  await expect(page.getByText("Не удалось проверить состояние пакета в Loginom.", { exact: true })).toHaveCount(0)
})

test("a window with an unfinished step closes without saving, and the question says what is lost", async ({ page }) => {
  const loginom = await openLoginomWindowFixture(page)
  await expect(page.getByText("Соберём отчёт по продажам.", { exact: true })).toBeVisible({ timeout: 30_000 })
  await loginom.leave(0, "unfinished")
  const prompt = page.getByRole("dialog", { name: "Закрыть окно Loginom?" })
  await expect(prompt).toContainText("остался незаконченный шаг. Он пропадёт вместе с изменениями пакета")
  await expect(prompt.getByRole("button")).toHaveText(["Закрыть без сохранения", "Отмена"])
  await prompt.getByRole("button", { name: "Закрыть без сохранения" }).click()
  await expect(prompt).toBeHidden()
  // No target: the package could not be read. The window itself is named by its opening.
  expect(loginom.closeRequests).toEqual([
    { input: expect.objectContaining({ decision: "discard", identity: expect.objectContaining({ generation: expect.any(Number) }) }) },
  ])
  expect(loginom.closeRequests[0]).not.toHaveProperty("input.targetId")
})

// Every way into a project opens the built-in navigation's project page, not Home filtered by the project.
for (const entry of ["header", "sidebar name"] as const) {
  test(`the Loginom ${entry} opens the project page`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    // The sidebar lists the projects this client has used; these scenarios opt into Loginom's navigation.
    await seed(page, {
      usedProjects: { local: [fixture.project.id] },
      storage: { "opencode.e2e.loginom-navigation": "1" },
    })
    await openLoginomWindowFixture(page)
    const name = fixture.project.name
    // Both entries act from the loaded conversation, as the reviewed scenario does.
    await expect(page.getByText("Соберём отчёт по продажам.", { exact: true })).toBeVisible({ timeout: 30_000 })

    if (entry === "header") {
      await page.locator('[data-slot="session-location-trigger"]').click()
      await page.getByRole("menu", { name, exact: true }).getByRole("menuitem", { name, exact: true }).click()
    } else {
      const projects = page.getByRole("region", { name: "Проекты", exact: true })
      await projects.getByRole("button", { name, exact: true }).click()
    }

    await expect(page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible()
    await expect(page.getByRole("region", { name: `Новый разговор в проекте «${name}»`, exact: true })).toBeVisible()

    for (const section of ["Инструкции", "Документы", "Разговоры"])
      await expect(page.getByRole("main").getByRole("region", { name: section, exact: true })).toBeVisible()
  })
}

async function openLoginomNavigation(page: Page, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport)
  await seed(page, {
    usedProjects: { local: [fixture.project.id] },
    storage: { "opencode.e2e.loginom-navigation": "1" },
  })
  await openLoginomWindowFixture(page)
  await expect(page.getByText("Соберём отчёт по продажам.", { exact: true })).toBeVisible({ timeout: 30_000 })

  const tabsButton = page.getByRole("button", { name: "Вкладки", exact: true })

  if (viewport.width === 390) await tabsButton.click()

  const sidebar = page.getByRole("navigation", { name: "Навигация по разговорам" })
  const reports = sidebar.getByRole("button", { name: `Разговоры проекта «${fixture.project.name}»`, exact: true })
  await expect(reports).toBeVisible()

  if ((await reports.getAttribute("aria-expanded")) !== "true") await reports.click()

  await expect(sidebar.getByTitle("Продажи по регионам", { exact: true })).toBeVisible()

  return {
    sidebar,
    tabsButton,
    actions: sidebar.getByRole("button", { name: "Действия — Продажи по регионам", exact: true }),
  }
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`Loginom navigation opens rename and delete dialogs at ${viewport.width}px`, async ({ page }) => {
    const { sidebar, tabsButton, actions } = await openLoginomNavigation(page, viewport)
    await actions.click()
    await page.getByRole("menuitem", { name: "Переименовать", exact: true }).click()
    const rename = page.getByRole("dialog", { name: "Переименовать", exact: true })
    await expect(rename.getByRole("textbox")).toBeFocused()
    await rename.getByRole("button", { name: "Отмена", exact: true }).click()
    await expect(rename).toBeHidden()

    await actions.click()
    await page.getByRole("menuitem", { name: "Закрепить", exact: true }).click()

    if (viewport.width === 390) {
      await expect(sidebar).toBeHidden()
      await tabsButton.click()
    }

    const pinned = sidebar.getByRole("region", { name: "Закреплённые", exact: true })
    await expect(pinned.getByTitle("Продажи по регионам", { exact: true })).toBeVisible()
    await pinned.getByRole("button", { name: /^Действия — / }).click()
    await expect(page.getByRole("menuitem", { name: "Удалить", exact: true })).toBeVisible()
    await page.screenshot({ path: test.info().outputPath(`sidebar-actions-${viewport.width}.png`), animations: "disabled" })
    await page.getByRole("menuitem", { name: "Удалить", exact: true }).click()
    const confirm = page.getByRole("dialog", { name: "Удалить", exact: true })
    await expect(confirm.getByRole("button", { name: "Удалить", exact: true })).toBeEnabled()
    await confirm.getByRole("button", { name: "Отмена", exact: true }).click()
    await expect(confirm).toBeHidden()
  })

  for (const action of ["Переименовать", "Удалить"]) {
    test(`Loginom sidebar restores conversation focus after cancelling ${action} at ${viewport.width}px`, async ({
      page,
    }) => {
      const { actions } = await openLoginomNavigation(page, viewport)
      await actions.click()
      await page.getByRole("menuitem", { name: action, exact: true }).click()

      const dialog = page.getByRole("dialog", { name: action, exact: true })
      await dialog.getByRole("button", { name: "Отмена", exact: true }).click()
      await expect(dialog).toBeHidden()
      await expect(actions).toBeFocused()
    })
  }
}
