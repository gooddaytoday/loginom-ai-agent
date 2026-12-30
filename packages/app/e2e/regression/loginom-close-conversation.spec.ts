import { SESSION_DESKTOP_MIN_WIDTH } from "@opencode/plugin/gui/builtin"
import { expect, test, type Page } from "@playwright/test"
import { SERVER, sessionHref, type session } from "../utils/app"
import { loginomProductPlugin } from "../utils/loginom-settings"
import { MockServiceUnavailable } from "../utils/mock-api"
import { userMessage, userText } from "../utils/timeline"
import { expectSessionTitle } from "../utils/waits"
import { mockWorkspace, type WorkspaceInput } from "../utils/workspace"

const conversation = { id: "ses_loginom_close", title: "Импорт продаж" }

const other = { id: "ses_loginom_other", title: "Отчёт по продажам" }

const child = { id: "ses_loginom_child", title: "Детали импорта" }

const path = "/user/sales.lgp"

const target = (id: string) => `package:${id}`

const treePath = (sessionID: string) => `/api/experimental/session/${sessionID}/tree`

const packageRPC = "/api/rpc/loginom.package-state"

type CloseFixtureSession = ReturnType<typeof session> & { parentID?: string; time: { archived?: number } }

type State = "absent" | "clean" | "dirty" | "unfinished" | "unregistered" | "unavailable"

async function openConversation(
  page: Page,
  state: State,
  saveResult: "saved" | "blocked" | "no-receipt" = "saved",
  holdDiscard = false,
  options: {
    batch?: "tabs" | "tree"
    holdSnapshot?: boolean
    legacy?: boolean
    dirtyDescendants?: boolean
    checkedDeletion?: boolean
    plugins?: WorkspaceInput["plugins"]
    timelineText?: string
    draft?: boolean
    sidebar?: "conversation" | "project"
    projectDeletion?: { failsOn?: string; cleanupFailsOn?: string }
  } = {},
) {
  const records = options.batch
    ? [conversation, other, options.batch === "tree" ? { ...child, parentID: conversation.id } : child]
    : [conversation, other]

  const timelineText = options.timelineText
  const packagePath = options.draft ? null : path
  const savedPath = packagePath ?? "/user/package-new.lgp"
  const projectDeletion = options.projectDeletion
  const running = new Set<string>()

  const { sessions: mockedSessions, directory } = await mockWorkspace(page, {
    name: "Loginom",
    directory: options.sidebar === "project" ? "C:/OpenCode/Loginom AI Agent/Проекты/Loginom" : undefined,
    sessions: records,
    checkedDeletion: options.checkedDeletion,
    forgetProjects: !!projectDeletion,
    onSessionTreeRemove: projectDeletion ? (id) => id !== projectDeletion.failsOn : undefined,
    sessionStatus: () => Object.fromEntries([...running].map((id) => [id, { type: "running" as const }])),
    pageMessages: () => ({ items: timelineText ? [userMessage([userText(timelineText)])] : [] }),
    plugins:
      options.plugins ??
      (state === "unregistered"
        ? []
        : [
            state === "unavailable"
              ? { ...loginomProductPlugin, state: { status: "failed", error: "Startup failed" } }
              : loginomProductPlugin,
          ]),
    seed: options.sidebar
      ? {
          locale: "ru",
          storage: {
            "opencode.e2e.loginom-navigation": "1",
            "opencode.window.settings-wsl-test.dat:tabs": records.map(({ id }) => ({
              type: "session",
              server: "sidecar",
              sessionId: id,
            })),
          },
        }
      : { locale: "ru" },
  })

  const sessions: CloseFixtureSession[] = mockedSessions
  const snapshots: string[] = []
  const decisions: string[] = []
  const closedSessions: string[] = []
  const earlyCloses: string[] = []
  const preparedDiscards: string[] = []
  const closeTickets = new Map<string, { record: CloseFixtureSession; decision: "clean" | "discard" }>()
  const confirmedRemovals = new Set<string>()
  const releaseSave = Promise.withResolvers<void>()
  const releaseClose = Promise.withResolvers<void>()
  const releaseSnapshot = Promise.withResolvers<void>()
  const answeredSnapshot = Promise.withResolvers<void>()
  const packageRequests: string[] = []
  const removeRequests: string[] = []

  if (!holdDiscard) releaseClose.resolve()

  if (!options.holdSnapshot) releaseSnapshot.resolve()

  page.on("request", (request) => {
    const { pathname } = new URL(request.url())

    if (request.method() === "POST" && pathname.startsWith(packageRPC) && !request.headers()["x-opencode-session"])
      packageRequests.push(pathname)

    if (
      request.method() === "DELETE" &&
      (pathname.startsWith("/api/session/") || pathname.startsWith("/api/experimental/session/"))
    )
      removeRequests.push(pathname)
  })

  page.on("response", (response) => {
    if (response.status() === 204 && response.request().method() === "DELETE") {
      const body = response.request().postDataJSON()
      for (const id of body?.confirmedSessionIDs ?? []) confirmedRemovals.add(id)
    }
  })

  await page.route(
    (url) => url.origin === SERVER && url.pathname.startsWith(packageRPC),
    async (route) => {
      const request = route.request()

      // The window panel independently polls the active conversation using this header.
      if (request.headers()["x-opencode-session"]) {
        return route.fulfill({
          json: {
            output: {
              open: false,
              path: null,
              modified: null,
              modifiedDetectedAt: null,
              lastSave: null,
              staleForSeconds: null,
            },
          },
        })
      }

      if (request.method() !== "POST" || state === "unregistered" || state === "unavailable") return route.fallback()

      const method = new URL(request.url()).pathname.split("/").pop()
      const location = new URL(request.url()).searchParams.get("location[directory]")
      expect(location).toBe(directory)
      const body = request.postDataJSON()
      const record =
        method === "discardRemoved"
          ? closeTickets.get(body.input?.ticket)?.record
          : sessions.find((item) => item.id === body.input?.sessionID)
      const headers = { "access-control-allow-origin": "*" }

      if (!record) throw new Error("Missing fixture conversation")

      if (method === "prepareDiscard") {
        const decision = state === "clean" ? "clean" : "discard"
        expect(body).toEqual({
          input: {
            sessionID: record.id,
            path: state === "unfinished" ? null : packagePath,
            ...(state !== "unfinished" && { targetId: target(record.id) }),
            ...(decision === "clean" && { decision }),
          },
        })
        preparedDiscards.push(record.id)
        await releaseClose.promise
        const ticket = crypto.randomUUID()
        closeTickets.set(ticket, { record, decision })
        return route.fulfill({ headers, json: { output: ticket } })
      }

      if (method === "discardRemoved") {
        expect(confirmedRemovals.has(record.id)).toBe(true)
        const ticket = closeTickets.get(body.input?.ticket)
        if (!ticket) throw new Error("Missing package close ticket")
        closeTickets.delete(body.input?.ticket)
        if (record.id === projectDeletion?.cleanupFailsOn) return route.abort("connectionreset")
        decisions.push(ticket.decision)
        closedSessions.push(record.id)
        return route.fulfill({ headers, json: { output: { status: "closed" } } })
      }

      if (method === "snapshot") {
        expect(body).toEqual({ input: { sessionID: record.id } })
        snapshots.push(record.id)
        await releaseSnapshot.promise

        let packageState = state

        if (options.sidebar === "project" && !projectDeletion && record.id === other.id) packageState = "absent"

        if (options.dirtyDescendants && record.parentID) packageState = "dirty"

        if (options.dirtyDescendants && closedSessions.includes(record.id)) packageState = "absent"

        // A step that nobody settled: neither the package nor its changes can be read.
        if (packageState === "unfinished")
          return route.fulfill({
            headers,
            json: {
              output: {
                open: null,
                path: null,
                modified: null,
                modifiedDetectedAt: null,
                lastSave: null,
                staleForSeconds: null,
                unfinished: true,
              },
            },
          })

        await route.fulfill({
          headers,
          json: {
            output: {
              open: packageState !== "absent",
              path: packageState === "absent" ? null : packagePath,
              modified: packageState === "absent" ? null : packageState === "dirty",
              modifiedDetectedAt: packageState === "dirty" ? 100 : null,
              lastSave: null,
              staleForSeconds: null,
              targetId: options.legacy ? undefined : packageState === "absent" ? null : target(record.id),
            },
          },
        })
        answeredSnapshot.resolve()

        return
      }

      expect(method).toBe("close")
      const decision: unknown = body.input?.decision
      expect(body).toEqual({
        input: {
          sessionID: record.id,
          path: state === "unfinished" ? null : packagePath,
          ...(state !== "unfinished" && { targetId: target(record.id) }),
          decision,
        },
      })

      if (decision !== "save" && decision !== "discard" && decision !== "clean")
        throw new Error("Unknown package decision")

      decisions.push(decision)
      closedSessions.push(record.id)
      if (projectDeletion && decision === "clean" && !confirmedRemovals.has(record.id)) earlyCloses.push(record.id)

      if (decision === "save") {
        await releaseSave.promise

        if (saveResult === "blocked") return route.fulfill({ headers, json: { output: { status: "blocked" } } })

        if (saveResult === "no-receipt") return route.fulfill({ headers, json: { output: { status: "closed" } } })
        const lastSave = { path: savedPath, confirmedAt: 101 }
        Object.assign(record, {
          metadata: { loginom: { lastSave, lastClose: { decision, path: savedPath, sessionID: record.id } } },
        })

        return route.fulfill({ headers, json: { output: { status: "closed", lastSave } } })
      }

      if (decision === "discard") {
        await releaseClose.promise
        Object.assign(record, { metadata: { loginom: { lastClose: { decision, sessionID: record.id } } } })
      }

      return route.fulfill({ headers, json: { output: { status: "closed" } } })
    },
  )

  const href = options.sidebar
    ? `/e2e/utils/settings-wsl.html?${new URLSearchParams({
        server: SERVER,
        mode: "stopped",
        path: sessionHref(conversation.id, "sidecar"),
        loginomWindow: "taskbar",
      })}`
    : sessionHref(conversation.id)

  await page.goto(href)
  await expectSessionTitle(page, conversation.title)

  return {
    directory,
    sessions,
    snapshots,
    decisions,
    closedSessions,
    earlyCloses,
    preparedDiscards,
    releaseSave,
    releaseClose,
    releaseSnapshot,
    answeredSnapshot,
    removeRequests,
    packageRequests,
    startSession: (id: string) => running.add(id),
  }
}

const dialog = (page: Page) => page.getByRole("dialog", { name: "Закрыть разговор?" })

const isNarrow = (page: Page) => (page.viewportSize()?.width ?? 1280) < SESSION_DESKTOP_MIN_WIDTH

const tabsDrawer = (page: Page) => page.getByRole("dialog", { name: "Вкладки", exact: true })

const tab = (page: Page, id = conversation.id) =>
  (isNarrow(page) ? page.locator('[data-slot="mobile-tabs-drawer"]') : page).locator(
    `[data-titlebar-tab-slot]:has(a[href="${sessionHref(id)}"])`,
  )

async function openTabsDrawer(page: Page) {
  if (!isNarrow(page)) return

  const drawer = tabsDrawer(page)

  if (!(await drawer.isVisible())) await page.getByRole("button", { name: "Вкладки", exact: true }).click()
  await expect(drawer).toBeVisible()
}

async function dismissTabsDrawer(page: Page) {
  if (!isNarrow(page)) return

  await page.keyboard.press("Escape")
  await expect(tabsDrawer(page)).toBeHidden()
}

async function expectActiveConversationOpen(page: Page) {
  // A package or delete dialog can cover the Tabs drawer while the active conversation stays open.
  if (isNarrow(page)) {
    await expect(page).toHaveURL(sessionHref(conversation.id))
    await expectSessionTitle(page, conversation.title)
    await expect(tab(page)).toHaveCount(1)
  } else await expect(tab(page)).toBeVisible()
}

async function expectConversationTabRemoved(page: Page, timeout?: number) {
  if (isNarrow(page)) {
    await expect(page).toHaveURL(sessionHref(other.id))
    // The drawer can be closed or covered by a dialog. Check the surviving tab before checking for removal.
    await expect(tab(page, other.id)).toHaveCount(1)
  }

  await expect(tab(page)).toHaveCount(0, { timeout })
}

async function reopenConversation(page: Page) {
  if (!isNarrow(page)) {
    await page.goto(sessionHref(conversation.id))

    return
  }

  await expect(tabsDrawer(page)).toBeHidden()
  await openTabsDrawer(page)
  await tabsDrawer(page).getByRole("button", { name: "Главная", exact: true }).click()
  await page.locator('[data-component="home-session-row"]').filter({ hasText: conversation.title }).click()
}

function projectSidebar(page: Page, narrow: boolean) {
  const sidebar = page.getByRole("navigation", { name: "Навигация по разговорам" })
  const project = sidebar.getByRole("button", { name: "Loginom", exact: true })
  const arrow = sidebar.getByRole("button", { name: "Разговоры проекта «Loginom»", exact: true })
  const confirmation = page.getByRole("dialog", { name: "Удалить проект", exact: true })
  const cancel = confirmation.getByRole("button", { name: "Отмена", exact: true })
  const row = (title: string) => sidebar.getByTitle(title, { exact: true })

  const open = async () => {
    if (narrow) await page.getByRole("button", { name: "Вкладки", exact: true }).click()
  }

  const expand = async () => {
    if (!(await sidebar.isVisible())) await open()

    await expect(arrow).toBeVisible()

    if ((await arrow.getAttribute("aria-expanded")) !== "true") await arrow.click()
  }

  const remove = async () => {
    await expand()
    await sidebar.getByRole("button", { name: "Действия — Loginom", exact: true }).click()
    await page.getByRole("menuitem", { name: "Удалить проект", exact: true }).click()
    await confirmation.getByRole("button", { name: "Удалить проект", exact: true }).click()
  }

  return { sidebar, project, confirmation, cancel, row, open, expand, remove }
}

for (const width of [1440, 390]) {
  test(`focus after actions: keeps focus after choosing a conversation at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await openConversation(page, "absent", "saved", false, { sidebar: "project" })
    const narrow = width === 390
    const navigation = projectSidebar(page, narrow)
    const trigger = page.getByRole("button", { name: "Вкладки", exact: true })

    await navigation.expand()
    const destination = navigation.sidebar.getByRole("button", { name: other.title, exact: true })
    await destination.focus()
    await page.keyboard.press("Enter")
    await expectSessionTitle(page, other.title)

    if (!narrow) {
      await expect(destination).toBeFocused()
      return
    }

    await expect(navigation.sidebar).toBeHidden()
    await expect(page.getByRole("textbox", { name: "Промпт", exact: true })).toBeFocused()
    await trigger.press("Enter")
    await expect(navigation.sidebar).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(navigation.sidebar).toBeHidden()
    await expect(trigger).toBeFocused()
    await expect(trigger).toHaveCSS("outline-style", "solid")
  })
}

const deleteDialog = (page: Page) => page.getByRole("dialog", { name: "Удалить разговор" })

const discard = (page: Page) => dialog(page).getByRole("button", { name: "Закрыть без сохранения" })

const cancel = (page: Page) => dialog(page).getByRole("button", { name: "Отмена" })

const closeByShortcut = (page: Page) => page.keyboard.press("Control+Alt+w")

for (const width of [1440, 390]) {
  test(`closes the deletion dialog and restores focus after an immediate DELETE at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.clock.install()
    await openConversation(page, "dirty")
    const composer = page.getByRole("textbox", { name: "Промпт", exact: true })
    const confirmation = deleteDialog(page)

    await expect(composer).toBeEditable()
    await composer.focus()
    await page.keyboard.press("ControlOrMeta+Shift+P")
    await page.getByRole("combobox").fill("Удалить разговор")
    await page.getByRole("option", { name: "Удалить разговор", exact: true }).click()
    await confirmation.getByRole("button", { name: "Удалить разговор" }).click()
    await expect(discard(page)).toBeVisible()

    // Keep the package prompt's exit timer pending while DELETE and navigation complete.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000)

    const result = page.waitForResponse(
      (response) =>
        response.request().method() === "DELETE" && new URL(response.url()).pathname === treePath(conversation.id),
    )

    await discard(page).click()
    expect((await result).status()).toBe(204)
    await expect(page).toHaveURL(sessionHref(other.id))
    await page.clock.resume()

    await expect(confirmation).toBeHidden({ timeout: 1_000 })
    await expect(composer).toBeFocused()
  })
}

for (const width of [1280, 390]) {
  test(`offers the prototype choices and cancels closing at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 })
    const fixture = await openConversation(page, "dirty")
    await closeByShortcut(page)
    const prompt = dialog(page)

    await expect(prompt).toBeVisible()
    await expect(prompt).toContainText("Пакет «sales.lgp» в разговоре «Импорт продаж» не сохранён.")
    const buttons = prompt.getByRole("button")
    await expect(buttons).toHaveText(["Сохранить в Loginom", "Закрыть без сохранения", "Отмена"])

    for (const button of await buttons.all()) {
      await expect(button).toBeInViewport({ ratio: 1 })
    }

    await page.screenshot({ path: info.outputPath(`loginom-close-${width}.png`) })

    if (width === 390) await page.keyboard.press("Escape")
    else await prompt.getByRole("button", { name: "Отмена" }).click()

    await expect(prompt).toBeHidden()
    await expect(page).toHaveURL(sessionHref(conversation.id))
    expect(fixture.snapshots).toEqual([conversation.id])
    expect(fixture.decisions).toEqual([])
  })
}

test("a cold Loginom registration still intercepts closing a tab", async ({ page }) => {
  let cold = false
  let coldReads = 0

  const fixture = await openConversation(page, "dirty", "saved", false, {
    plugins: () => {
      if (!cold) return [loginomProductPlugin]
      cold = false
      coldReads += 1

      return []
    },
  })

  cold = true
  await closeByShortcut(page)

  await expect(dialog(page)).toBeVisible()
  expect(coldReads).toBe(1)
  expect(fixture.snapshots).toEqual([conversation.id])
  expect(fixture.decisions).toEqual([])
  await cancel(page).click()
  await openTabsDrawer(page)
  await expect(tab(page)).toBeVisible()
})

test("a close note belongs to its original conversation even if metadata was inherited", async ({ page }) => {
  const timelineText = "Проверка ленты разговора"
  const fixture = await openConversation(page, "absent", "saved", false, { batch: "tree", timelineText })
  const note = page.getByText("Вы сохранили «sales.lgp» перед закрытием")
  const metadata = { loginom: { lastClose: { sessionID: conversation.id, decision: "save", path } } }

  for (const record of fixture.sessions) Object.assign(record, { metadata })

  await page.goto(sessionHref(conversation.id))
  await expect(note).toBeVisible()

  for (const derived of [child, other]) {
    await page.goto(sessionHref(derived.id))
    await expectSessionTitle(page, derived.title)
    await expect(page.getByText(timelineText)).toBeVisible()
    await expect(note).toHaveCount(0)
  }
})

for (const action of ["close", "delete"] as const) {
  test(`one Save decision completes ${action} for a package without a path`, async ({ page }) => {
    const fixture = await openConversation(page, "dirty", "saved", false, { draft: true })

    if (action === "close") await closeByShortcut(page)
    else await confirmDelete(page)

    await dialog(page).getByRole("button", { name: "Сохранить в Loginom" }).click()
    await expect.poll(() => fixture.decisions).toEqual(["save"])
    await expect(dialog(page).getByRole("status")).toBeVisible()
    await expectActiveConversationOpen(page)
    expect(fixture.removeRequests).toEqual([])

    fixture.releaseSave.resolve()
    await expectConversationTabRemoved(page)
    await expect(dialog(page)).toBeHidden()

    if (action === "delete") expect(fixture.removeRequests).toEqual([treePath(conversation.id)])
    else {
      await reopenConversation(page)
      await expect(page.getByText("Вы сохранили «package-new.lgp» перед закрытием")).toBeVisible()
    }

    expect(fixture.decisions).toEqual(["save"])
  })
}

test("a transient provider 503 does not block closing on a server without Loginom", async ({ page }) => {
  const fixture = await openConversation(page, "unregistered")

  const locationRequest = (url: URL, path: string) =>
    url.origin === SERVER && url.pathname === path && url.searchParams.get("location[directory]") === fixture.directory

  let readInventory = false
  let failures = 0

  await expect(page.locator('[data-component="composer-editor"]')).toBeEditable()
  await page.route(
    (url) => locationRequest(url, "/api/plugin"),
    async (route) => {
      readInventory = true
      await route.fallback()
    },
  )
  await page.route(
    (url) => locationRequest(url, "/api/provider"),
    async (route) => {
      if (!readInventory || failures) return route.fallback()

      failures += 1

      return route.fulfill({
        status: 503,
        json: new MockServiceUnavailable({ message: "Location is starting", service: "plugin" }),
      })
    },
  )
  await closeByShortcut(page)
  await expectConversationTabRemoved(page)
  expect(failures).toBe(1)
  expect(fixture.packageRequests).toEqual([])
})

test("waits for the Save receipt, closes the tab, and shows the decision when reopened", async ({ page }) => {
  const fixture = await openConversation(page, "dirty")
  await openTabsDrawer(page)
  await tab(page).getByRole("button", { name: "Закрыть вкладку", exact: true }).click()
  await dialog(page).getByRole("button", { name: "Сохранить в Loginom" }).click()
  await expect.poll(() => fixture.decisions).toEqual(["save"])
  await expect(page).toHaveURL(sessionHref(conversation.id))
  await expect(dialog(page).getByRole("status")).toBeVisible()

  fixture.releaseSave.resolve()
  await expect(page).toHaveURL(sessionHref(other.id))
  await expectConversationTabRemoved(page)
  await reopenConversation(page)
  await expect(page.getByText("Вы сохранили «sales.lgp» перед закрытием")).toBeVisible()
})

test("closes without saving and shows that decision when reopened", async ({ page }) => {
  const fixture = await openConversation(page, "dirty")
  await closeByShortcut(page)
  await dialog(page).getByRole("button", { name: "Закрыть без сохранения" }).click()
  await expect(page).toHaveURL(sessionHref(other.id))
  expect(fixture.decisions).toEqual(["discard"])
  await page.goto(sessionHref(conversation.id))
  await expect(page.getByText("Закрыто без сохранения", { exact: true })).toBeVisible()
})

for (const action of ["closing", "deleting"] as const) {
  test(`${action} a conversation with an unfinished step says that it is lost and offers no saving`, async ({ page }) => {
    const fixture = await openConversation(page, "unfinished")
    if (action === "closing") await closeByShortcut(page)
    else await confirmDelete(page)
    const prompt = dialog(page)
    await expect(prompt).toContainText(
      "В разговоре «Импорт продаж» остался незаконченный шаг. Он пропадёт вместе с изменениями пакета после последнего сохранения.",
    )
    await expect(prompt.getByRole("button")).toHaveText(["Закрыть без сохранения", "Отмена"])
    await prompt.getByRole("button", { name: "Закрыть без сохранения" }).click()
    await expect.poll(() => fixture.decisions).toEqual(["discard"])
    if (action === "deleting") await expectConversationTabRemoved(page)
    else await expect(page).toHaveURL(sessionHref(other.id))
  })
}

for (const state of ["absent", "clean"] as const) {
  test(`closes without a question when the package is ${state}`, async ({ page }) => {
    const fixture = await openConversation(page, state)
    await closeByShortcut(page)
    await expect(page).toHaveURL(sessionHref(other.id))
    await expect(dialog(page)).toHaveCount(0)
    expect(fixture.snapshots).toEqual([conversation.id])
    expect(fixture.decisions).toEqual(state === "clean" ? ["clean"] : [])
  })
}

for (const result of ["blocked", "no-receipt"] as const) {
  test(`keeps the tab open with a visible Save error on ${result}`, async ({ page }) => {
    const fixture = await openConversation(page, "dirty", result)
    await closeByShortcut(page)
    await dialog(page).getByRole("button", { name: "Сохранить в Loginom" }).click()
    fixture.releaseSave.resolve()

    await expect(page.getByText("Не удалось подтвердить сохранение и закрытие пакета в Loginom.")).toBeVisible()
    await expect(page.getByText("Разговор остаётся открытым.")).toBeVisible()
    await expect(page).toHaveURL(sessionHref(conversation.id))
    await expectActiveConversationOpen(page)
    expect(fixture.decisions).toEqual(["save"])
  })
}

test("deletes a conversation only after accepting the unsaved package decision", async ({ page }) => {
  const fixture = await openConversation(page, "dirty")

  await confirmDelete(page)
  await dialog(page).getByRole("button", { name: "Отмена" }).click()
  await expect(dialog(page)).toBeHidden()
  expect(fixture.removeRequests).toHaveLength(0)
  expect(fixture.decisions).toEqual([])
  await expect(page).toHaveURL(sessionHref(conversation.id))

  await page.getByRole("dialog", { name: "Удалить разговор" }).getByRole("button", { name: "Удалить разговор" }).click()
  await dialog(page).getByRole("button", { name: "Закрыть без сохранения" }).click()
  await expect.poll(() => fixture.removeRequests.length).toBe(1)
  await expect.poll(() => fixture.decisions).toEqual(["discard"])
  await expectConversationTabRemoved(page)
})

test("starts a new conversation from the screen of a deleted one", async ({ page }) => {
  await openConversation(page, "clean", "saved", false, { sidebar: "conversation" })

  await page.goto(
    `/e2e/utils/settings-wsl.html?${new URLSearchParams({
      server: SERVER,
      mode: "stopped",
      path: sessionHref("ses_loginom_gone", "sidecar"),
      loginomWindow: "taskbar",
    })}`,
  )

  await expect(page.getByText("Разговор не найден", { exact: true })).toBeVisible()

  await page.getByRole("button", { name: "Новый разговор", exact: true }).click()

  await expect(page.getByText("Разговор не найден", { exact: true })).toBeHidden()
  await expect(page.getByRole("heading", { name: "Что сделать в Loginom?", exact: true })).toBeVisible()
})

test("opens the delete conversation confirmation from the command palette at 390px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const fixture = await openConversation(page, "clean")

  await openDeleteFromPalette(page)

  const confirm = deleteDialog(page)
  await expect(confirm).toContainText(conversation.title)
  await confirm.getByRole("button", { name: "Отмена", exact: true }).click()
  await expect(confirm).toBeHidden()
  await expectSessionTitle(page, conversation.title)
  expect(fixture.removeRequests).toEqual([])
})

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  for (const input of ["Enter", "Space", "click"]) {
    test(`opens and dismisses sidebar conversation actions with ${input} at ${viewport.width}px`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await openConversation(page, "clean", "saved", false, { sidebar: "conversation" })

      if (viewport.width === 390) {
        await page.getByRole("button", { name: "Вкладки", exact: true }).click()
        const drawer = page.getByRole("dialog", { name: "Вкладки", exact: true })
        await expect(drawer.getByRole("button", { name: "Новый разговор", exact: true })).toBeFocused()
      }

      const sidebar = page.getByRole("navigation", { name: "Навигация по разговорам" })
      const actions = sidebar.getByRole("button", { name: `Действия — ${conversation.title}`, exact: true })
      if (input === "click") await actions.click()
      else await actions.press(input)

      const remove = page.getByRole("menuitem", { name: "Удалить", exact: true })
      await expect(remove).toBeVisible()
      await expect(remove).toBeEnabled()
      await page.keyboard.press("Escape")
      await expect(remove).toBeHidden()
      await expect(actions).toBeFocused()
    })
  }

  test(`deletes the active conversation from the sidebar after the package decision at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport)
    const fixture = await openConversation(page, "dirty", "saved", false, { sidebar: "conversation" })

    const tabsButton = page.getByRole("button", { name: "Вкладки", exact: true })

    if (viewport.width === 390) await tabsButton.click()

    const sidebar = page.getByRole("navigation", { name: "Навигация по разговорам" })
    const actions = sidebar.getByRole("button", { name: `Действия — ${conversation.title}`, exact: true })
    const confirm = page.getByRole("dialog", { name: "Удалить", exact: true })

    const remove = async () => {
      await actions.click()
      await page.getByRole("menuitem", { name: "Удалить", exact: true }).click()
      await confirm.getByRole("button", { name: "Удалить", exact: true }).click()
    }

    await remove()
    await expect(dialog(page)).toBeVisible()
    expect(fixture.removeRequests).toEqual([])
    await cancel(page).click()
    await expect(dialog(page)).toBeHidden()

    if (viewport.width === 390) {
      await expect(sidebar).toBeHidden()
      await tabsButton.click()
    }

    await expect(actions).toBeVisible()
    expect(fixture.decisions).toEqual([])
    expect(fixture.removeRequests).toEqual([])

    await remove()
    await discard(page).click()
    await expect.poll(() => fixture.removeRequests).toEqual([treePath(conversation.id)])
    await expect.poll(() => fixture.decisions).toEqual(["discard"])
    await expect(actions).toHaveCount(0)
    await expectSessionTitle(page, other.title)
  })

  test(`cancelling project deletion keeps both conversations at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    const fixture = await openConversation(page, "dirty", "saved", false, { sidebar: "project" })
    const navigation = projectSidebar(page, viewport.width === 390)
    const first = navigation.row(other.title)
    const second = navigation.row(conversation.title)

    await navigation.expand()
    await expect(first).toBeVisible()
    await expect(second).toBeVisible()
    await navigation.remove()

    await expect(dialog(page)).toContainText(conversation.title)
    await cancel(page).click()
    await expect(dialog(page)).toBeHidden()
    expect(fixture.removeRequests).toEqual([])
    expect(fixture.closedSessions).toEqual([])

    // The dialog can hide the navigation from role queries before the drawer finishes closing.
    const drawer = page.locator('[data-slot="mobile-drawer-content"][data-side="left"]')

    if (viewport.width === 390) await expect(drawer).toBeHidden()

    await navigation.expand()
    await expect(first).toBeVisible()
    await expect(second).toBeVisible()
    await expectSessionTitle(page, conversation.title)

    if (viewport.width === 390) await expect(drawer).toBeInViewport({ ratio: 1 })

    await page.screenshot({
      path: test.info().outputPath(`project-delete-cancel-${viewport.width}.png`),
      animations: "disabled",
    })
  })

  for (const state of ["dirty", "clean"] as const) {
    for (const [index, failedItem] of [child, other, conversation].entries()) {
      test(`project deletion preserves remaining packages after failure ${index + 1} (${state}) at ${viewport.width}px`, async ({
        page,
      }) => {
        await page.setViewportSize(viewport)
        const narrow = viewport.width === 390

        const fixture = await openConversation(page, state, "saved", false, {
          batch: "tabs",
          sidebar: "project",
          projectDeletion: { failsOn: failedItem.id },
        })

        const navigation = projectSidebar(page, narrow)

        const failed = page.waitForResponse(
          (response) =>
            response.request().method() === "DELETE" && new URL(response.url()).pathname === treePath(failedItem.id),
        )

        await navigation.remove()

        for (const item of state === "dirty" ? [child, other, conversation] : []) {
          await expect(dialog(page)).toContainText(item.title)
          expect(fixture.removeRequests).toEqual([])
          expect(fixture.closedSessions).toEqual([])
          await discard(page).click()
        }

        expect((await failed).status()).toBe(503)
        const items = [child, other, conversation]
        const alert = navigation.confirmation.getByRole("alert")
        await expect(alert).toBeVisible()
        expect(fixture.removeRequests).toEqual(items.slice(0, index + 1).map((item) => treePath(item.id)))
        expect(fixture.earlyCloses).toEqual([])
        expect(fixture.closedSessions).toEqual(items.slice(0, index).map((item) => item.id))
        expect(fixture.decisions).toEqual(items.slice(0, index).map(() => (state === "dirty" ? "discard" : "clean")))
        if (index) {
          await expect(alert).toContainText(
            `Удалено разговоров: ${index}. Осталось в проекте: ${items.length - index}.`,
          )
        } else await expect(alert).toHaveText("Не удалось выполнить действие. Попробуйте снова.")
        await navigation.cancel.click()
        await expect(navigation.confirmation).toBeHidden()
        await navigation.expand()
        for (const item of items.slice(0, index)) await expect(navigation.row(item.title)).toHaveCount(0)
        for (const item of items.slice(index)) await expect(navigation.row(item.title)).toBeVisible()

        if (narrow) {
          const drawer = page.locator('[data-slot="mobile-drawer-content"][data-side="left"]')
          await expect(drawer).toBeInViewport({ ratio: 1 })
        }

        await page.screenshot({
          path: test.info().outputPath(`project-delete-${state}-${index + 1}-${viewport.width}.png`),
          animations: "disabled",
        })
      })
    }
  }

  test(`project deletion reports a package cleanup failure after DELETE at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    const navigation = projectSidebar(page, viewport.width === 390)
    const fixture = await openConversation(page, "dirty", "saved", false, {
      sidebar: "project",
      projectDeletion: { cleanupFailsOn: other.id },
    })

    await navigation.remove()

    for (const item of [other, conversation]) {
      await expect(dialog(page)).toContainText(item.title)
      await discard(page).click()
    }

    const notice = page.getByRole("dialog", { name: "Не удалось закрыть пакет в Loginom." })
    await expect(notice).toBeVisible()
    await expect(page.locator("dialog[open]")).toHaveCount(0)
    await expect(dialog(page)).toBeHidden()
    await expect(notice).toContainText(`Разговор «${other.title}» удалён.`)
    await expect(notice).toContainText("Если пакет остался открыт")
    await expect(notice).toContainText("Alt+Tab")
    if (viewport.width === 1440) await expect(navigation.row(other.title)).toHaveCount(0)
    expect(fixture.removeRequests).toEqual([treePath(other.id)])
    expect(fixture.closedSessions).toEqual([])

    await page.screenshot({
      path: test.info().outputPath(`project-delete-cleanup-failure-${viewport.width}.png`),
      animations: "disabled",
    })

    await notice.getByRole("button", { name: /ок/i }).click()
    await expect(notice).toBeHidden()
    await expect(navigation.confirmation.getByRole("alert")).toContainText(
      "Удалено разговоров: 1. Осталось в проекте: 1.",
    )
    await navigation.cancel.click()
    await navigation.expand()
    await expect(navigation.row(other.title)).toHaveCount(0)
    await expect(navigation.row(conversation.title)).toBeVisible()
  })

  test(`project deletion keeps a conversation that starts running during confirmation at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport)

    const fixture = await openConversation(page, "dirty", "saved", false, {
      sidebar: "project",
      projectDeletion: {},
    })

    const navigation = projectSidebar(page, viewport.width === 390)
    await navigation.remove()

    await expect(dialog(page)).toContainText(other.title)
    fixture.startSession(conversation.id)
    await discard(page).click()
    await expect(dialog(page)).toContainText(conversation.title)
    await discard(page).click()

    await expect(navigation.confirmation.getByRole("alert")).toHaveText(
      "Удалено разговоров: 1. Осталось в проекте: 1. Дождитесь завершения работы агента или остановите его, затем попробуйте снова.",
    )
    expect(fixture.removeRequests).toEqual([treePath(other.id)])
    expect(fixture.closedSessions).toEqual([other.id])
    await expectSessionTitle(page, conversation.title)
  })

  test(`a successfully deleted project leaves the project lists at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    const narrow = viewport.width === 390
    const fixture = await openConversation(page, "absent", "saved", false, { sidebar: "project", projectDeletion: {} })
    const navigation = projectSidebar(page, narrow)

    const forgotten = page.waitForResponse(
      (response) =>
        response.request().method() === "DELETE" &&
        new URL(response.url()).pathname === "/api/experimental/project/proj_loginom",
    )

    await navigation.remove()

    expect((await forgotten).status()).toBe(204)
    expect(fixture.removeRequests).toEqual([treePath(other.id), treePath(conversation.id)])
    await expect(navigation.confirmation).toBeHidden()

    if (narrow && !(await navigation.sidebar.isVisible())) await navigation.open()

    await expect(navigation.sidebar).toBeVisible()
    await expect(navigation.project).toHaveCount(0)

    if (!narrow) {
      const projects = page.getByRole("region", { name: "Проекты", exact: true })
      await expect(projects).toBeVisible()
      await expect(projects.getByText("Loginom", { exact: true })).toHaveCount(0)
    }
  })
}

test("the mobile project deletion error can be dismissed after a package decision", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })

  const fixture = await openConversation(page, "dirty", "saved", false, {
    sidebar: "project",
    projectDeletion: { failsOn: other.id },
  })

  const navigation = projectSidebar(page, true)
  await navigation.remove()
  await expect(dialog(page)).toContainText(other.title)
  await discard(page).click()
  await expect(dialog(page)).toContainText(conversation.title)
  await discard(page).click()

  await expect(navigation.confirmation.getByRole("alert")).toBeVisible()
  await expect(navigation.sidebar).toBeHidden()
  await navigation.cancel.click()
  await expect(navigation.confirmation).toBeHidden()
  expect(fixture.removeRequests).toEqual([treePath(other.id)])
})

for (const decision of ["save", "discard"] as const) {
  test(`Escape cannot dismiss a pending ${decision}`, async ({ page }) => {
    const fixture = await openConversation(page, "dirty", "saved", true)
    const selection = decision === "save" ? "Сохранить в Loginom" : "Закрыть без сохранения"

    try {
      await closeByShortcut(page)
      await dialog(page).getByRole("button", { name: selection }).click()
      await expect.poll(() => fixture.decisions).toEqual([decision])
      await page.keyboard.press("Escape")
      // Observe the dialog after its normal exit would have completed.
      await expect(dialog(page).getByRole("status")).toBeVisible()
      await expect(page).toHaveURL(sessionHref(conversation.id))
    } finally {
      fixture.releaseSave.resolve()
      fixture.releaseClose.resolve()
    }

    await expect(page).toHaveURL(sessionHref(other.id))
    await expect(dialog(page)).toBeHidden()
    expect(fixture.decisions).toEqual([decision])
  })
}

for (const action of ["close", "delete"] as const) {
  test(`can ${action} a conversation on a server with no package RPC registration`, async ({ page }) => {
    const fixture = await openConversation(page, "unregistered")

    if (action === "close") await closeByShortcut(page)
    else await confirmDelete(page)

    await expect(page).toHaveURL(sessionHref(other.id))
    await expect(dialog(page)).toHaveCount(0)
    expect(fixture.removeRequests).toHaveLength(action === "delete" ? 1 : 0)
    expect(fixture.packageRequests).toEqual([])
  })
}

for (const action of ["close", "delete"] as const) {
  test(`legacy snapshot can ${action} a conversation with no package and no target ID`, async ({ page }) => {
    const fixture = await openConversation(page, "absent", "saved", false, { legacy: true })

    if (action === "close") await closeByShortcut(page)
    else await confirmDelete(page)

    await expectConversationTabRemoved(page, 5000)
    await expect(dialog(page)).toHaveCount(0)
    expect(fixture.snapshots).toEqual([conversation.id])
    expect(fixture.packageRequests).toEqual([`${packageRPC}/snapshot`])
    expect(fixture.removeRequests).toHaveLength(action === "delete" ? 1 : 0)
  })
}

test("legacy snapshot blocks closing an open package with no target ID", async ({ page }) => {
  const fixture = await openConversation(page, "clean", "saved", false, { legacy: true })
  await closeByShortcut(page)

  await expect(page.getByText("Не удалось проверить состояние пакета в Loginom.")).toBeVisible()
  await openTabsDrawer(page)
  await expect(tab(page)).toBeVisible()
  expect(fixture.packageRequests).toEqual([`${packageRPC}/snapshot`])
})

test("a failed Loginom plugin registration keeps the conversation open", async ({ page }) => {
  const fixture = await openConversation(page, "unavailable")
  await closeByShortcut(page)
  await expect(page.getByText("Не удалось проверить состояние пакета в Loginom.")).toBeVisible()
  expect(fixture.packageRequests).toEqual([`${packageRPC}/snapshot`])
  await expect(page).toHaveURL(sessionHref(conversation.id))
  await openTabsDrawer(page)
  await expect(tab(page)).toBeVisible()
})

for (const outcome of ["cancel", "confirm"] as const) {
  test(`close other tabs waits for both package decisions before it can ${outcome}`, async ({ page }) => {
    const fixture = await openConversation(page, "dirty", "saved", false, { batch: "tabs" })
    await openTabsDrawer(page)
    await tab(page, other.id).locator('[data-slot="tab-title"]').click({ button: "right" })
    await page.getByRole("menuitem", { name: "Закрыть другие вкладки", exact: true }).click()

    await expect(dialog(page)).toContainText(conversation.title)
    await discard(page).click()
    await expect(dialog(page)).toContainText(child.title)
    expect(fixture.closedSessions).toEqual([])

    if (outcome === "cancel") {
      await cancel(page).click()
      await expect(dialog(page)).toBeHidden()
      if (isNarrow(page)) {
        // The drawer can still look open while its exit animation is running.
        await expect(
          page.locator('[data-slot="mobile-drawer-content"][data-closing] [data-slot="mobile-tabs-drawer"]'),
        ).toHaveCount(0)
      }

      await openTabsDrawer(page)
      await expect(tab(page)).toBeVisible()
      await expect(tab(page, child.id)).toBeVisible()
      expect(fixture.closedSessions).toEqual([])
    } else {
      await discard(page).click()
      await expectConversationTabRemoved(page)
      await expect(tab(page, child.id)).toHaveCount(0)
      await expect.poll(() => fixture.closedSessions).toEqual([conversation.id, child.id])

      if (isNarrow(page)) await expect(tabsDrawer(page)).toBeHidden()
      await openTabsDrawer(page)
    }

    await expect(tab(page, other.id)).toBeVisible()
  })
}

test("cancelling the second package prompt leaves the conversation tree and its packages open", async ({ page }) => {
  const fixture = await openConversation(page, "dirty", "saved", false, { batch: "tree" })
  await openTabsDrawer(page)
  await expect(tab(page, child.id)).toBeVisible()
  await dismissTabsDrawer(page)
  await confirmDelete(page)
  await expect(dialog(page)).toContainText(conversation.title)
  await discard(page).click()
  await expect(dialog(page)).toContainText(child.title)
  await cancel(page).click()

  await expect(dialog(page)).toBeHidden()
  await expect(deleteDialog(page)).toBeVisible()

  for (const id of [conversation.id, child.id]) {
    if (isNarrow(page)) await expect(tab(page, id)).toHaveCount(1)
    else await expect(tab(page, id)).toBeVisible()
  }

  expect(fixture.snapshots).toEqual([conversation.id, child.id])
  expect(fixture.closedSessions).toEqual([])
  expect(fixture.removeRequests).toEqual([])
})

for (const entry of ["timeline", "Home"] as const) {
  test(`cascade from ${entry} checks packages of archived descendants missing from the client`, async ({ page }) => {
    const fixture = await openConversation(page, "dirty")
    const root = fixture.sessions.find((item) => item.id === conversation.id)

    if (!root) throw new Error("Missing fixture conversation")
    const grandchild = { id: "ses_loginom_grandchild", title: "Проверка строк" }
    const home = page.locator('[data-component="home-session-row"]').filter({ hasText: conversation.title })

    if (entry === "Home") {
      await page.goto("/")
      await expect(home).toBeVisible()
    }

    // Another client adds this branch after the app loaded its session list.
    fixture.sessions.push(
      { ...root, ...child, parentID: root.id, time: { ...root.time, archived: 101 } },
      { ...root, ...grandchild, parentID: child.id },
    )
    await openTabsDrawer(page)

    if (isNarrow(page)) await expect(tab(page)).toBeVisible()
    await expect(tab(page, child.id)).toHaveCount(0)
    await expect(tab(page, grandchild.id)).toHaveCount(0)
    await dismissTabsDrawer(page)

    if (entry === "Home") {
      await home.click({ button: "right" })
      await page.getByRole("menuitem", { name: "Удалить…", exact: true }).click()
      await deleteDialog(page).getByRole("button", { name: "Удалить разговор" }).click()
    } else await confirmDelete(page)

    for (const session of [conversation, child, grandchild]) {
      await expect(dialog(page)).toContainText(session.title, { timeout: 5000 })
      expect(fixture.closedSessions).toEqual([])
      expect(fixture.removeRequests).toEqual([])

      if (session.id === grandchild.id && entry === "Home") await cancel(page).click()
      else await discard(page).click()
    }

    expect(fixture.snapshots).toEqual([conversation.id, child.id, grandchild.id])

    if (entry === "Home") {
      await expect(dialog(page)).toBeHidden()
      await expect(deleteDialog(page)).toBeVisible()
      await expect(home).toBeVisible()
      expect(fixture.closedSessions).toEqual([])
      expect(fixture.removeRequests).toEqual([])
    } else {
      await expectConversationTabRemoved(page)
      await expect.poll(() => fixture.closedSessions).toEqual([conversation.id, child.id, grandchild.id])
      expect(fixture.removeRequests).toEqual([treePath(conversation.id)])
    }
  })
}

test("a new descendant during package confirmation stops the cascade before changes", async ({ page }) => {
  const fixture = await openConversation(page, "dirty")
  const root = fixture.sessions.find((item) => item.id === conversation.id)

  if (!root) throw new Error("Missing fixture conversation")

  await confirmDelete(page)
  await expect(dialog(page)).toContainText(conversation.title)
  fixture.sessions.push({ ...root, ...child, parentID: root.id, time: { ...root.time, archived: 101 } })
  await discard(page).click()

  await expect(page.getByText("Список дочерних разговоров изменился. Повторите удаление.")).toBeVisible()
  await expect(deleteDialog(page)).toBeVisible()
  await expectActiveConversationOpen(page)
  expect(fixture.snapshots).toEqual([conversation.id])
  expect(fixture.closedSessions).toEqual([])
  expect(fixture.removeRequests).toEqual([])
})

for (const phase of ["snapshot", "discard"] as const) {
  test(`a new descendant during ${phase === "discard" ? "discard preparation" : "snapshot"} requires another confirmation`, async ({
    page,
  }) => {
    const fixture = await openConversation(
      page,
      phase === "snapshot" ? "absent" : "dirty",
      "saved",
      phase === "discard",
      { holdSnapshot: phase === "snapshot", dirtyDescendants: true },
    )

    const root = fixture.sessions.find((item) => item.id === conversation.id)

    if (!root) throw new Error("Missing fixture conversation")

    const deleted = page.waitForResponse(
      (response) => response.request().method() === "DELETE" && new URL(response.url()).pathname === treePath(root.id),
    )

    try {
      await confirmDelete(page)

      if (phase === "discard") {
        await discard(page).click()
        await expect.poll(() => fixture.preparedDiscards).toEqual([root.id])
      } else await expect.poll(() => fixture.snapshots).toEqual([root.id])

      fixture.sessions.push({ ...root, ...child, parentID: root.id, time: { ...root.time, archived: 101 } })
    } finally {
      fixture.releaseSnapshot.resolve()
      fixture.releaseClose.resolve()
    }

    const response = await deleted
    expect(response.status()).toBe(409)
    expect(response.request().postDataJSON()).toEqual({ confirmedSessionIDs: [root.id] })
    await expect(deleteDialog(page)).toBeVisible()
    await expectActiveConversationOpen(page)
    await expect(page.getByText("Список дочерних разговоров изменился. Повторите удаление.")).toBeVisible()
    expect(fixture.snapshots).toEqual([root.id])
    expect(fixture.closedSessions).toEqual([])

    await deleteDialog(page).getByRole("button", { name: "Удалить разговор" }).click()
    if (phase === "discard") {
      await expect(dialog(page)).toContainText(root.title)
      await discard(page).click()
    }
    await expect(dialog(page)).toContainText(child.title)
    await cancel(page).click()
    await expect(deleteDialog(page)).toBeVisible()
    expect(fixture.snapshots).toEqual([root.id, root.id, child.id])
    expect(fixture.closedSessions).toEqual([])
    expect(fixture.removeRequests).toHaveLength(1)
  })
}

test("a V2 server without Loginom deletes a conversation with the original API", async ({ page }) => {
  const fixture = await openConversation(page, "unregistered", "saved", false, { checkedDeletion: false })
  const checkedRequests: string[] = []
  page.on("request", (request) => {
    const { pathname } = new URL(request.url())

    if (pathname === treePath(conversation.id)) checkedRequests.push(pathname)
  })

  await confirmDelete(page)
  await expect(page).toHaveURL(sessionHref(other.id), { timeout: 5000 })
  await expect(deleteDialog(page)).toBeHidden()
  expect(fixture.packageRequests).toEqual([])
  expect(checkedRequests).toEqual([])
  expect(fixture.removeRequests).toEqual([`/api/session/${conversation.id}`])
})

test("a server without checked deletion keeps the package and conversation open", async ({ page }) => {
  const fixture = await openConversation(page, "dirty", "saved", false, { checkedDeletion: false })

  const result = page.waitForResponse((response) => new URL(response.url()).pathname === treePath(conversation.id))

  await confirmDelete(page)

  expect((await result).status()).toBe(404)
  await expect(page.getByText("Не удалось удалить разговор")).toBeVisible()
  await expect(deleteDialog(page)).toBeVisible()
  await expectActiveConversationOpen(page)
  expect(fixture.packageRequests).toEqual([])
  expect(fixture.removeRequests).toEqual([])
})

test("a cold Loginom registration cannot use the original delete API", async ({ page }) => {
  let cold = false
  let coldReads = 0

  const fixture = await openConversation(page, "dirty", "saved", false, {
    checkedDeletion: false,
    plugins: () => {
      if (!cold) return [loginomProductPlugin]

      cold = false
      coldReads += 1

      return []
    },
  })

  const result = page.waitForResponse((response) => new URL(response.url()).pathname === treePath(conversation.id))

  await openDeleteConfirmation(page)
  cold = true
  await deleteDialog(page).getByRole("button", { name: "Удалить разговор" }).click()

  expect((await result).status()).toBe(404)
  expect(coldReads).toBe(1)
  await expect(page.getByText("Не удалось удалить разговор")).toBeVisible()
  await expect(deleteDialog(page)).toBeVisible()
  expect(fixture.packageRequests).toEqual([])
  expect(fixture.removeRequests).toEqual([])
})

for (const entry of ["timeline", "Home"] as const) {
  test(`Escape while ${entry} deletion awaits a snapshot cancels the entire operation`, async ({ page }) => {
    const fixture = await openConversation(page, "dirty", "saved", false, { holdSnapshot: true })
    const homeRow = page.locator('[data-component="home-session-row"]').filter({ hasText: conversation.title })

    if (entry === "Home") {
      await page.goto("/")
      await homeRow.click({ button: "right" })
      await page.getByRole("menuitem", { name: "Удалить…", exact: true }).click()
      await deleteDialog(page).getByRole("button", { name: "Удалить разговор" }).click()
    } else await confirmDelete(page)

    try {
      await expect.poll(() => fixture.snapshots).toEqual([conversation.id])
      await page.keyboard.press("Escape")
      await expect(deleteDialog(page)).toBeHidden()
    } finally {
      fixture.releaseSnapshot.resolve()
    }

    await fixture.answeredSnapshot.promise
    // A package prompt used to open after the delayed snapshot, even after the outer dialog exited.
    await expect(dialog(page).waitFor({ state: "visible", timeout: 500 })).rejects.toThrow("Timeout")

    if (entry === "timeline") await openTabsDrawer(page)
    await expect(entry === "Home" ? homeRow : tab(page)).toBeVisible()
    expect(fixture.packageRequests).toEqual([`${packageRPC}/snapshot`])
    expect(fixture.removeRequests).toEqual([])
  })
}

async function openDeleteFromPalette(page: Page) {
  await page.keyboard.press("ControlOrMeta+Shift+P")
  const input = page.getByRole("combobox")
  await expect(input).toBeFocused()
  await input.fill("Удалить разговор")
  await page.getByRole("option", { name: "Удалить разговор", exact: true }).click()
}

async function openDeleteConfirmation(page: Page) {
  if (isNarrow(page)) {
    await openDeleteFromPalette(page)

    return
  }

  await page.getByRole("button", { name: "Дополнительные опции", exact: true }).click()
  await page.getByRole("menuitem", { name: "Удалить…", exact: true }).click()
}

async function confirmDelete(page: Page) {
  await openDeleteConfirmation(page)
  await deleteDialog(page).getByRole("button", { name: "Удалить разговор" }).click()
}
