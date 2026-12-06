import type { MockResponse } from "../utils/mock-api"
import type { SessionMessageInfo } from "@opencode/client/promise"
import { timelinePresets } from "@opencode/session-ui/timeline/detail"
import { expect, test, type Locator, type Page } from "@playwright/test"
import { expectPath, SERVER, sessionHref } from "../utils/app"
import { currentSession } from "../utils/mock-server"
import { idleLoginomHeaderRpc } from "../utils/loginom-windows"
import { assistantMessage, session, sessionID, setupTimeline, textPart, userMessage } from "../utils/timeline"
import { expectSessionTitle } from "../utils/waits"
import { mockWorkspace } from "../utils/workspace"

const directory = "C:/OpenCode/SubagentNavigation"

const projectID = "proj_subagentnavigation"

const serverPort = new URL(SERVER).port

const parentID = "ses_subagent_parent"

const childID = "ses_subagent_child"

const grandchildID = "ses_subagent_grandchild"

const greatGrandchildID = "ses_subagent_great_grandchild"

const parentTitle = "Parent session"

const childTitle = "Subagent child session"

const grandchildTitle = "Nested subagent session"

const greatGrandchildTitle =
  "Deep research subagent session investigating a very long chain of agent registry failures and navigation breadcrumbs"

// Child session pages derive their heading from the task part that spawned them.
const taskDescription = "Inspect child navigation"

test.use({ viewport: { width: 1440, height: 900 } })

test("navigates to a subagent child session missing from the session list", async ({ page }) => {
  await setup(page)
  await openChildFromParent(page)

  await expectSessionTitle(page, taskDescription)
  await expect(page.getByRole("heading", { name: parentTitle })).toHaveCount(0)

  await expect(page.getByRole("button", { name: "Toggle review", exact: true })).toBeVisible()

  // Escape returns to the parent session.
  await page.keyboard.press("Escape")
  await Promise.all([expect(page).toHaveURL(sessionHref(parentID)), expectSessionTitle(page, parentTitle)])
})

test("keeps the parent title anchored when opening a subagent", async ({ page }) => {
  await setup(page)

  for (const direction of ["ltr", "rtl"] as const) {
    await page.goto(sessionHref(parentID))
    await page.evaluate((direction) => (document.documentElement.dir = direction), direction)
    await expectSessionTitle(page, parentTitle)

    // The title first renders in the loading header, which the timeline replaces once messages arrive.
    // Measuring before then can read the detached heading, whose empty bounds put the start at 0.
    const card = page.locator(`a[href="${sessionHref(childID)}"]`)
    await expect(card).toBeVisible()
    const start = await titleInlineStart(page.locator("[data-session-title]").getByRole("heading", { name: parentTitle }))

    await card.click()
    await expectSessionTitle(page, taskDescription)

    const breadcrumb = page.locator('[data-slot="session-title-parent"]')

    await expect(breadcrumb).toHaveText(parentTitle)
    await expect.poll(() => titleInlineStart(breadcrumb)).toBeCloseTo(start, 0)
    await breadcrumb.click()
    await expectSessionTitle(page, parentTitle)
    await expect
      .poll(() => titleInlineStart(page.locator("[data-session-title]").getByRole("heading", { name: parentTitle })))
      .toBeCloseTo(start, 0)
  }
})

test("navigates from a running subagent card without a background control", async ({ page }) => {
  const runningChildID = "ses_running_child"
  await setupTimeline(page, {
    settings: { timelineDetail: { ...timelinePresets[2].value, subagents: { placement: "separate" } } },
    sessionMessages: [
      { id: "msg_user", type: "user", text: "Run it", time: { created: 1 } },
      {
        id: "msg_assistant",
        type: "assistant",
        agent: "build",
        model: { id: "model", providerID: "provider" },
        content: [
          {
            type: "tool",
            id: "call_subagent",
            name: "subagent",
            state: {
              status: "completed",
              input: { description: "Inspect code" },
              metadata: { status: "running", sessionID: runningChildID },
              content: [{ type: "text", text: "The subagent is working in the background." }],
            },
            time: { created: 2, completed: 3 },
          },
        ],
        time: { created: 2 },
      },
    ],
    sessions: [session(), session({ id: runningChildID, parentID: sessionID, title: "Sleep for 5 minutes" })],
    sessionStatus: { [sessionID]: { type: "busy" }, [runningChildID]: { type: "busy" } },
  })
  const hint = page.getByRole("button", { name: /move running work to the background/i })
  await expect(hint).toHaveCount(0)
  await page.locator('[data-component="task-tool-card"]').click()
  await expect(page).toHaveURL(new RegExp(`/session/${runningChildID}$`))
  await expect(hint).toHaveCount(0)
})

test("opens a directly linked nested subagent in its root session tab", async ({ page }) => {
  await setup(page, 1)
  await page.goto(sessionHref(grandchildID), { waitUntil: "domcontentloaded" })

  await expect(page.locator('[data-slot="session-title-parent"]')).toHaveText(childTitle)
  await expect(page.locator('[data-slot="session-title-child"]')).toHaveText(grandchildTitle)
  const tabs = page.locator('[data-slot="titlebar-tabs"] [data-titlebar-tab-slot]')
  await expect(tabs.locator(`a[href="${sessionHref(grandchildID)}"]`)).toHaveCount(1)
  await expect(tabs).toHaveCount(1)
  await expect(tabs.locator('[data-slot="tab-title"]')).toHaveText(parentTitle)
})

test("shows the full ancestor path and navigates to an earlier subagent", async ({ page }) => {
  await setup(page, 2)
  await page.goto(sessionHref(greatGrandchildID), { waitUntil: "domcontentloaded" })

  const header = page.locator("[data-session-title]")
  await expect(header.locator('[data-slot="session-title-ancestor"]')).toHaveText([parentTitle, childTitle])
  await expect(header.locator('[data-slot="session-title-parent"]')).toHaveText(grandchildTitle)
  await expect(header.getByRole("heading", { name: greatGrandchildTitle })).toBeVisible()
  // Project, each ancestor and the title are all split by the same slash.
  const separators = header.locator('[data-slot="session-title-separator"]')
  await expect(separators).toHaveCount(4)
  await expect(separators.locator('[data-component="slash"]')).toHaveCount(4)

  await header.getByRole("button", { name: childTitle, exact: true }).click()
  await expect(page).toHaveURL(sessionHref(childID))
  await expect(page.locator("[data-session-title]").getByRole("heading", { name: childTitle })).toBeVisible()
  await expect(page.locator('[data-slot="titlebar-tabs"] [data-titlebar-tab-slot]')).toHaveCount(1)
})

test("keeps the active nested session visible in a narrow desktop header", async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 720 })
  await setup(page, 2)
  await page.goto(sessionHref(greatGrandchildID), { waitUntil: "domcontentloaded" })

  const header = page.locator("[data-session-title]")
  const heading = header.getByRole("heading", { name: greatGrandchildTitle })
  const separator = header.locator('[data-slot="session-title-ancestors"] + [data-slot="session-title-separator"]')
  await expect(header.locator('[data-slot="session-title-ancestor"]')).toHaveText([parentTitle, childTitle])
  await expect(heading).toBeInViewport()
  // The header stays one row, so the trail still ends in a separator before the title.
  await expect(separator).toBeVisible()
  const bounds = await heading.boundingBox()
  expect(bounds).not.toBeNull()
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(820)

  await page.evaluate(() => document.documentElement.setAttribute("dir", "rtl"))
  await expect(heading).toBeInViewport()
  await expect(separator).toBeVisible()

  const root = header.locator(`[data-slot="session-title-ancestor"][data-session-id="${parentID}"]`)
  await root.focus()
  await expect(root).toBeFocused()
  await root.press("Enter")
  await expect(page).toHaveURL(sessionHref(parentID))
})

test("keeps the project name while toggling review in a nested session", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockWorkspace(page, {
    name: "Project with a moderately long display name",
    directory,
    sessions: [
      { id: parentID, title: "Root session outlining repository-wide change analysis and implementation" },
      { id: childID, parentID, title: "Intermediate agent examining architecture and regression coverage" },
      { id: grandchildID, parentID: childID, title: "Review repository" },
    ],
  })
  await page.goto(sessionHref(grandchildID))
  await expectSessionTitle(page, "Review repository")
  const header = page.locator("[data-session-title]")
  const row = header.locator(".session-header-layout")
  const project = header.locator('[data-slot="session-location-project"]')
  const review = page.getByRole("button", { name: "Toggle review", exact: true })
  await expect(header.getByRole("group", { name: "Timeline detail", exact: true })).toBeVisible()
  await expect(project).toBeVisible()
  const width = await row.evaluate((element) => element.getBoundingClientRect().width)
  await header.screenshot({ path: test.info().outputPath("nested-header-before-review.png") })

  await review.click()
  await expect(review).toHaveAttribute("aria-expanded", "true")
  await expect(project).toBeVisible()
  await review.click()
  await expect.poll(() => row.evaluate((element) => element.getBoundingClientRect().width)).toBe(width)
  await expect(project).toBeVisible()
  await expect(header.getByRole("heading", { name: "Review repository", exact: true })).toBeVisible()
  await header.screenshot({ path: test.info().outputPath("nested-header-restored.png") })
})

for (const sidebarOpen of [false, true]) {
  const sidebar = sidebarOpen ? "open" : "closed"

  test(`Loginom keeps the nested session project actionable with the sidebar ${sidebar}`, async ({ page }) => {
    const name = "Проект с длинным названием для проверки заголовка"
    const sessionPath = sessionHref(grandchildID, "sidecar")
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.setViewportSize({ width: 890, height: 900 })
    await mockWorkspace(page, {
      name,
      directory,
      sessions: [
        { id: parentID, title: "Исследование изменений и проверка реализации во всём проекте" },
        { id: childID, parentID, title: "Подробный анализ архитектуры и покрытия регрессионными тестами" },
        { id: grandchildID, parentID: childID, title: grandchildTitle },
      ],
      onRpc: idleLoginomHeaderRpc,
      seed: {
        locale: "ru",
        settings: { appearance: { sidebarOpen } },
        storage: { "opencode.e2e.loginom-navigation": "1" },
      },
    })
    const desktop = new URLSearchParams({ server: SERVER, mode: "stopped", path: sessionPath, loginomWindow: "taskbar" })
    await page.goto(`/e2e/utils/settings-wsl.html?${desktop}`)

    const header = page.locator("[data-session-title]")
    const row = header.locator(".session-header-layout")
    const project = row.locator('[data-slot="session-location-project"]')
    const detail = header.getByRole("group", { name: "Подробность ленты", exact: true })
    const review = page.getByRole("button", { name: "Показать или скрыть изменения", exact: true })
    const projectPage = page.getByRole("tab", { name: "Разговоры", exact: true })

    await expect(header.getByRole("heading", { name: grandchildTitle, exact: true })).toBeVisible()
    await expect(page.locator('[data-slot="vertical-tabs-sidebar"]')).toHaveAttribute("data-state", sidebar)
    if (sidebarOpen) await expect(page.getByRole("region", { name: "Проекты", exact: true })).toBeVisible()

    for (const width of [890, 1280, 1366, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 })
      await expect(project).toHaveText(name)
      await expect(project).toBeVisible()
      await expect(project).toBeInViewport()
      await expect(detail).toBeInViewport()
      await page.screenshot({ path: test.info().outputPath(`loginom-${sidebar}-${width}.png`) })
    }

    await page.setViewportSize({ width: 890, height: 900 })
    await project.click()
    await expect(projectPage).toBeVisible()
    await expect(page.getByRole("heading", { name, exact: true, level: 1 })).toBeVisible()
    await page.keyboard.press("ControlOrMeta+[")
    await expect(header.getByRole("heading", { name: grandchildTitle, exact: true })).toBeVisible()

    await expect(review).toHaveAttribute("aria-expanded", "false")
    await review.click()
    await expect(review).toHaveAttribute("aria-expanded", "true")
    await expect(project).toBeVisible()
    await expect(project).toBeInViewport()
    const detailed = detail.getByRole("button", { name: "Подробно", exact: true })
    await detailed.click()
    await expect(detailed).toHaveAttribute("aria-pressed", "true")
    await review.click()

    await expect(review).toHaveAttribute("aria-expanded", "false")
    await expect(project).toBeVisible()
    await expect(project).toBeInViewport()
    await expect(detail).toBeInViewport()
    await project.click()
    await expect(projectPage).toBeVisible()
    await expect(page.getByRole("heading", { name, exact: true, level: 1 })).toBeVisible()
  })
}

for (const width of [390, 768, 1024, 1280, 1440]) {
  for (const sidebarOpen of [false, true]) {
    const sidebar = sidebarOpen ? "open" : "closed"

    test(`Loginom preserves conversation identity and navigation at ${width}px, sidebar ${sidebar}`, async ({
      page,
    }) => {
      const projectName = "Продажи и отчёты"
      const parentName = "Проверка отчёта"
      const childName = "Разбор данных"
      const parentPath = sessionHref(parentID, "sidecar")
      const childPath = sessionHref(childID, "sidecar")
      await page.emulateMedia({ reducedMotion: "reduce" })
      await page.setViewportSize({ width, height: 900 })
      await mockWorkspace(page, {
        name: projectName,
        directory,
        sessions: [
          { id: parentID, title: parentName },
          { id: childID, parentID, title: childName },
        ],
        pageMessages: (id) => ({ items: id === parentID ? parentMessages(childName) : [] }),
        onRpc: idleLoginomHeaderRpc,
        seed: {
          locale: "ru",
          tabs: [parentID],
          settings: { appearance: { sidebarOpen } },
          storage: { "opencode.e2e.loginom-navigation": "1" },
        },
      })
      const desktop = new URLSearchParams({
        server: SERVER,
        mode: "stopped",
        path: parentPath,
        loginomWindow: "taskbar",
      })
      await page.goto(`/e2e/utils/settings-wsl.html?${desktop}`)

      const mobile = width === 390
      const titlebar = page.locator('[data-slot="mobile-tabs-trigger"]')
      const header = page.locator(mobile ? '[data-slot="session-location-bar"]' : "[data-session-title]")
      const detail = header.getByRole("group", { name: "Подробность ленты", exact: true })
      const currentTitle = (name: string) =>
        mobile ? titlebar.getByText(name, { exact: true }) : header.getByRole("heading", { name, exact: true })
      if (!mobile) {
        await expect(page.locator('[data-slot="vertical-tabs-sidebar"]')).toHaveAttribute("data-state", sidebar)
      }

      await page.locator(`a[href="${childPath}"]`).click()
      await expect(currentTitle(childName)).toBeVisible()
      await header.getByRole("button", { name: "Loginom", exact: true }).click({ trial: true })
      await page.evaluate(async () => {
        await document.fonts.ready
      })

      // Hiding the switch should not free a row above the conversation.
      const heights = await detail.evaluate((element) => {
        const header = element.closest("[data-session-title], [data-slot=session-location-bar]")

        if (!header) throw new Error("Missing session header")

        const withDetail = header.getBoundingClientRect().height
        const previous = element.style.display
        element.style.display = "none"
        const withoutDetail = header.getBoundingClientRect().height
        element.style.display = previous

        return { withDetail, withoutDetail }
      })

      expect(heights.withDetail).toBe(heights.withoutDetail)

      const project = header.locator('[data-slot="session-location-project"]')
      const parent = header.getByRole("button", { name: parentName, exact: true })
      await expect(project).toHaveText(projectName)
      for (const label of [project, parent, currentTitle(childName)]) {
        await expect(label).toBeInViewport({ ratio: 1 })
        await expect
          .poll(() =>
            label.evaluate((element, mobile) => {
              if (element.scrollWidth - element.clientWidth < 2) return true
              if (!mobile) return false

              const style = getComputedStyle(element)
              const canvas = document.createElement("canvas").getContext("2d")
              if (!canvas) return false
              canvas.font = style.font
              const word = element.textContent?.trim().split(/\s/)[0]
              const available =
                element.clientWidth - parseFloat(style.paddingInlineStart) - parseFloat(style.paddingInlineEnd)
              return !!word && canvas.measureText(`${word}…`).width <= available + 1
            }, mobile),
          )
          .toBe(true)
      }

      await page.screenshot({ path: test.info().outputPath(`loginom-${sidebar}-${width}.png`) })

      if (mobile && sidebarOpen) {
        await titlebar.click()
        await expect(page.locator('[data-slot="mobile-tabs-drawer"]')).toBeVisible()
        await page.screenshot({ path: test.info().outputPath("loginom-mobile-drawer.png") })
        await page.keyboard.press("Escape")
        await expect(page.locator('[data-slot="mobile-tabs-drawer"]')).toBeHidden()
      }

      const detailed = detail.getByRole("button", { name: "Подробно", exact: true })
      await detailed.click()
      await expect(detailed).toHaveAttribute("aria-pressed", "true")
      await parent.click()
      await expect(currentTitle(parentName)).toBeVisible()
      await expect(project).toBeInViewport({ ratio: 1 })
    })
  }
}

test("shows parent lineage while the child timeline loads", async ({ page }) => {
  await setup(page)
  const requested = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route(
    (url) => url.pathname === `/api/session/${childID}/message` && url.port === serverPort,
    async (route) => {
      requested.resolve()
      await release.promise
      await route.fallback()
    },
  )

  await page.goto(sessionHref(parentID))
  await expectSessionTitle(page, parentTitle)
  await page.locator(`a[href="${sessionHref(childID)}"]`).click()
  await Promise.all([requested.promise, expect(page).toHaveURL(sessionHref(childID))])
  await Promise.all([
    expect(page.locator('[data-slot="session-title-parent"]')).toHaveText(parentTitle),
    expect(page.locator('[data-slot="session-title-child"]')).toHaveText(childTitle),
  ]).finally(() => release.resolve())
  await expectSessionTitle(page, taskDescription)
})

test("keeps the parent visible while the child session resolves", async ({ page }) => {
  await setup(page)
  const requested = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route(
    (url) => url.pathname === `/api/session/${childID}` && url.port === serverPort,
    async (route) => {
      requested.resolve()
      await release.promise
      await route.fallback()
    },
  )
  await page.goto(sessionHref(parentID))
  await expectSessionTitle(page, parentTitle)

  await page.locator(`a[href="${sessionHref(childID)}"]`).click()
  await requested.promise
  await Promise.all([expect(page).toHaveURL(sessionHref(parentID)), expectSessionTitle(page, parentTitle)]).finally(
    () => release.resolve(),
  )

  await expectSessionTitle(page, taskDescription)
})

test("keeps the parent tab selected while a loaded child session resolves", async ({ page }) => {
  await setup(page)
  await openChildFromParent(page)
  await expectSessionTitle(page, taskDescription)
  await page.goBack()
  await Promise.all([expect(page).toHaveURL(sessionHref(parentID)), expectSessionTitle(page, parentTitle)])

  const requested = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route(
    (url) => url.pathname === `/api/session/${childID}` && url.port === serverPort,
    async (route) => {
      requested.resolve()
      await release.promise
      await route.fallback()
    },
  )

  const parentTab = page.locator("[data-titlebar-tab-slot]", {
    has: page.locator('[data-slot="tab-title"]', { hasText: parentTitle }),
  })

  await page.locator(`a[href="${sessionHref(childID)}"]`).click()
  await Promise.all([requested.promise, expect(page).toHaveURL(sessionHref(childID))])
  await Promise.all([
    expect(parentTab).toHaveAttribute("data-active", "true"),
    expect(page.locator('[data-slot="session-title-parent"]')).toHaveText(parentTitle),
  ]).finally(() => release.resolve())
  await expectSessionTitle(page, taskDescription)

  const home = page.getByRole("button", { name: "Home" })
  await home.click()
  await expect(page).toHaveURL("/")
  const childTab = page.locator(`[data-slot="titlebar-tabs"] a[href="${sessionHref(childID)}"]`)
  await expect(childTab).toHaveCount(1)
  await childTab.click()
  await Promise.all([expect(page).toHaveURL(sessionHref(childID)), expectSessionTitle(page, taskDescription)])
})

test("shows the not found fallback when the viewed session is deleted", async ({ page }) => {
  const workspace = await setup(page)
  await openChildFromParent(page)
  await expectSessionTitle(page, taskDescription)

  const childIndex = workspace.sessions.findIndex((session) => session.id === childID)
  expect(childIndex).toBeGreaterThanOrEqual(0)
  workspace.sessions.splice(childIndex, 1)
  await workspace.push([
    {
      id: "evt_session_deleted",
      created: 1700000003000,
      type: "session.deleted",
      durable: { aggregateID: childID, seq: 1, version: 2 },
      location: { directory },
      data: { sessionID: childID },
    },
  ])

  await expect(page.getByText("This session cannot be found")).toBeVisible()
  await expect(page.getByRole("button", { name: "Close Tab", exact: true })).toBeVisible()
  await expect(page.getByRole("heading", { name: taskDescription })).toHaveCount(0)
})

test.describe("session ID links", () => {
  const target = "ses_0123456789abcdefghijklmnop"
  const missing = "ses_abcdefghijklmnopqrstuvwxyz"

  test("opens a verified session from agent prose or inline code with the keyboard", async ({ page }) => {
    await setupTimeline(page, {
      sessions: [session(), session({ id: target, title: "Linked session" })],
      tabs: [sessionID, target],
      messages: [
        userMessage(),
        assistantMessage([textPart("prt_session_links", `Visit ${target}.\n\nOr \`${target}\` to see the result.`)]),
      ],
    })
    // Visit the target so it is known to the shared session cache before checking its references.
    await page.locator(`[data-titlebar-tab-link][href$="/session/${target}"]`).click()
    await expectSessionTitle(page, "Linked session")
    await page.locator(`[data-titlebar-tab-link][href$="/session/${sessionID}"]`).click()
    await expectSessionTitle(page, "Timeline visual stability")
    const markdown = page.locator('[data-component="markdown"]').filter({ hasText: "Visit" })
    await expect(markdown).toHaveAttribute("data-markdown-ready", "")
    await expect(markdown.getByRole("button", { name: "@Linked session", exact: true })).toHaveCount(2)
    await markdown
      .locator("p")
      .filter({ hasText: "Or" })
      .getByRole("button", { name: "@Linked session", exact: true })
      .press("Enter")
    await expectPath(page, sessionHref(target))
    await expect(page.locator(`[data-titlebar-tab-link][href$="/session/${target}"]`)).toContainText("Linked session")
  })

  test("titles a session this window never loaded and copies its ID from the context menu", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"])
    await setupTimeline(page, {
      sessions: [session(), session({ id: target, title: "Linked session" })],
      messages: [userMessage(), assistantMessage([textPart("prt_session_menu", `Visit ${target}.`)])],
    })
    await expectSessionTitle(page, "Timeline visual stability")
    const markdown = page.locator('[data-component="markdown"]').filter({ hasText: "Visit" })
    await expect(markdown).toHaveAttribute("data-markdown-ready", "")
    await markdown.getByRole("button", { name: "@Linked session", exact: true }).click({ button: "right" })
    await expect(page.getByRole("menuitem", { name: "Open Session", exact: true })).toBeVisible()
    await expect(page.getByRole("menuitem", { name: "Copy Session Title", exact: true })).toBeVisible()
    await page.getByRole("menuitem", { name: "Copy Session ID", exact: true }).click()
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(target)
    await expect(page.getByRole("menu")).toHaveCount(0)
    await expectPath(page, sessionHref(sessionID))
  })

  test("does not navigate to an ID that is absent from the current server", async ({ page }) => {
    await setupTimeline(page, {
      messages: [userMessage(), assistantMessage([textPart("prt_session_missing", `See ${missing}.`)])],
    })
    const markdown = page.locator('[data-component="markdown"]').filter({ hasText: `See ${missing}.` })
    await expect(markdown).toHaveAttribute("data-markdown-ready", "")
    await expect(markdown.getByRole("button")).toHaveCount(0)
    await expect(markdown.locator("code")).toHaveText(missing)
    await expectPath(page, sessionHref(sessionID))
  })
})

async function setup(page: Page, nestedDepth: 0 | 1 | 2 = 0) {
  const workspace = await mockWorkspace(page, {
    name: "SubagentNavigation",
    sessions: [
      { id: parentID, title: parentTitle, created: 1700000000000 },
      { id: childID, title: childTitle, created: 1700000001000, parentID },
      ...(nestedDepth >= 1
        ? [{ id: grandchildID, title: grandchildTitle, created: 1700000002000, parentID: childID }]
        : []),
      ...(nestedDepth >= 2
        ? [{ id: greatGrandchildID, title: greatGrandchildTitle, created: 1700000003000, parentID: grandchildID }]
        : []),
    ],
    pageMessages: (sessionID) => ({ items: sessionID === parentID ? parentMessages() : [] }),
    seed: { tabs: [parentID] },
  })
  // The child session resolves by ID but is absent from the session list,
  // matching a subagent session that has not been loaded into the list cache yet.
  await page.route(
    new RegExp(`^${RegExp.escape(SERVER)}/api/session(?:\\?|$)`),
    (route) => {
      if (route.request().method() !== "GET") return route.fallback()

      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify({
          data: [
            currentSession(
              {
                id: parentID,
                projectID,
                title: parentTitle,
                time: { created: 1700000000000, updated: 1700000000000 },
              },
              directory,
            ),
          ],
          cursor: {},
        } satisfies MockResponse<"sessionList">),
      })
    },
  )

  return workspace
}

function titleInlineStart(title: Locator) {
  return title.evaluate((element) => {
    const range = document.createRange()

    range.selectNodeContents(element)

    const bounds = range.getBoundingClientRect()

    return document.documentElement.dir === "rtl" ? bounds.right : bounds.left
  })
}

async function openChildFromParent(page: Page) {
  await page.goto(sessionHref(parentID))
  await expectSessionTitle(page, parentTitle)

  const card = page.locator(`a[href="${sessionHref(childID)}"]`)
  await expect(card).toBeVisible()
  await card.click()

  await expect(page).toHaveURL(new RegExp(`/server/.+/session/${childID}$`), { timeout: 15_000 })
}

function parentMessages(description = taskDescription): SessionMessageInfo[] {
  const userID = "msg_user_0001"
  const assistantID = "msg_assistant_0001"

  return [
    {
      id: userID,
      type: "user",
      time: { created: 1700000000000 },
      text: "Delegate work to a subagent",
    },
    {
      id: assistantID,
      type: "assistant",
      time: { created: 1700000001000, completed: 1700000002000 },
      model: { id: "claude-opus-4-6", providerID: "opencode" },
      agent: "build",
      cost: 0.01,
      tokens: { input: 100, output: 200, reasoning: 0, cache: { read: 0, write: 0 } },
      finish: "stop",
      content: [
        {
          type: "tool",
          id: "call_subagent_0001",
          name: "subagent",
          time: { created: 1700000001000, ran: 1700000001000, completed: 1700000002000 },
          state: {
            status: "completed",
            input: { description, agent: "explore", prompt: "Inspect the delegated work." },
            content: [{ type: "text", text: "Subagent finished" }],
            metadata: { sessionID: childID },
          },
        },
      ],
    },
  ]
}
