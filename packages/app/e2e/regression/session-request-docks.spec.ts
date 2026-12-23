import { permissionAutoApproveEnabled } from "../../src/settings/pages"
import type { FormInfo, OpenCodeEvent, SessionMessageInfo } from "@opencode/client/promise"
import { expect, test, type Page } from "@playwright/test"
import { Option, Schema } from "effect"
import { ConflictError, PermissionNotFoundError, RpcError } from "../../../protocol/src/errors"
import { SERVER, sessionHref } from "../utils/app"
import { installSseTransport } from "../utils/sse-transport"
import { expectSessionTitle } from "../utils/waits"
import { mockWorkspace, type WorkspaceInput } from "../utils/workspace"

const directory = "C:/OpenCode/RequestDocks"

const sessionID = "ses_request_docks"

const title = "Request dock regression"

test("shows a pending question dock", async ({ page }) => {
  await mockServer(page, {
    forms: [
      {
        id: "frm_question_request",
        sessionID,
        title: "Questions",
        metadata: { kind: "question" },
        fields: [
          {
            key: "q0",
            type: "string",
            title: "Implementation",
            description: "Which implementation should be used?",
            options: [
              { value: "minimal", label: "Minimal", description: "Use the smallest correct change" },
              { value: "extended", label: "Extended", description: "Include additional behavior" },
            ],
            custom: true,
          },
        ],
      },
    ],
  })

  await page.goto(sessionHref(sessionID))
  await expectSessionTitle(page, title)

  const question = page.locator('[data-component="dock-prompt"][data-kind="question"]')
  await expect(question).toBeVisible()
  await expect(question.getByText("Which implementation should be used?")).toBeVisible()
  await expect(question.getByRole("radio", { name: /Minimal/ })).toBeVisible()
  await expect(question.getByRole("radio", { name: /Extended/ })).toBeVisible()
  await expect(page.locator('[data-component="composer"]')).toHaveCount(0)

  const rejectRequests: string[] = []
  page.on("request", (request) => {
    if (
      request.method() === "DELETE" &&
      new URL(request.url()).pathname === `/api/session/${sessionID}/form/frm_question_request`
    )
      rejectRequests.push(request.url())
  })

  await question.getByRole("button", { name: "Minimize question" }).click()
  await expect(question).toBeVisible()
  await expect(question.getByText("Which implementation should be used?")).toBeVisible()
  await expect(question.getByText("Select one answer")).toBeHidden()
  await expect(question.getByRole("radio", { name: /Minimal/ })).toBeHidden()
  await expect(question.getByRole("radio", { name: /Extended/ })).toBeHidden()
  await expect(question.getByRole("button", { name: "Dismiss" })).toBeVisible()
  await expect(question.getByRole("button", { name: "Submit" })).toBeVisible()
  await expect(page.locator('[data-component="question-minimized-dock"]')).toHaveCount(0)
  expect(rejectRequests).toEqual([])

  await question.getByRole("button", { name: "Restore question" }).click()
  await expect(question).toBeVisible()
  await expect(question.getByText("Which implementation should be used?")).toBeVisible()
  await expect(question.getByRole("radio", { name: /Minimal/ })).toBeVisible()
  expect(rejectRequests).toEqual([])

  await question.getByRole("radio", { name: /Minimal/ }).click()

  const reply = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      new URL(request.url()).pathname === `/api/session/${sessionID}/form/frm_question_request/reply`,
  )

  await question.getByRole("button", { name: "Submit" }).click()
  expect((await reply).postDataJSON()).toEqual({ answer: { q0: "minimal" } })
})

test("replies with predefined choices and the edited custom multiselect answer", async ({ page }) => {
  await mockServer(page, {
    forms: [
      {
        id: "frm_question_multiselect",
        sessionID,
        title: "Questions",
        metadata: { kind: "question" },
        fields: [
          {
            key: "q0",
            type: "multiselect",
            title: "Include",
            description: "Which supporting surfaces should remain visible?",
            options: [
              { value: "files", label: "Changed files" },
              { value: "terminal", label: "Terminal" },
            ],
            custom: true,
          },
        ],
      },
    ],
  })

  await page.goto(sessionHref(sessionID))
  await expectSessionTitle(page, title)
  const question = page.locator('[data-component="dock-prompt"][data-kind="question"]')
  const files = question.getByRole("checkbox", { name: "Changed files", exact: true })
  const terminal = question.getByRole("checkbox", { name: "Terminal", exact: true })
  const custom = question.getByRole("checkbox", { name: "Type your own answer…", exact: true })
  const input = question.getByRole("textbox", { name: "Type your own answer…", exact: true })
  const cancellations: string[] = []
  page.on("request", (request) => {
    if (
      request.method() === "DELETE" &&
      new URL(request.url()).pathname === `/api/session/${sessionID}/form/frm_question_multiselect`
    )
      cancellations.push(request.url())
  })

  await expect(files).not.toBeChecked()
  await files.click()
  await input.fill("Original custom answer")
  await expect(custom).toBeChecked()
  await expect(files).toBeChecked()
  await terminal.click()
  await expect(terminal).toBeChecked()
  await expect(custom).toBeChecked()
  await expect(files).toBeChecked()

  await custom.click()
  await expect(custom).not.toBeChecked()
  await expect(input).toHaveValue("Original custom answer")
  await expect(files).toBeChecked()
  await expect(terminal).toBeChecked()
  await input.focus()
  await expect(custom).not.toBeChecked()
  await expect(files).toBeChecked()
  await expect(terminal).toBeChecked()
  await custom.click()
  await expect(custom).toBeChecked()
  await expect(input).toHaveValue("Original custom answer")
  await expect(files).toBeChecked()
  await expect(terminal).toBeChecked()

  await input.fill("Updated custom answer")
  await input.press("Escape")
  await expect(input).not.toBeFocused()
  await expect(question.getByRole("button", { name: "Submit", exact: true })).toBeEnabled()
  await expect(input).toHaveValue("Updated custom answer")
  await expect(custom).toBeChecked()
  await expect(files).toBeChecked()
  await expect(terminal).toBeChecked()
  expect(cancellations).toEqual([])

  const reply = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      new URL(request.url()).pathname === `/api/session/${sessionID}/form/frm_question_multiselect/reply`,
  )

  await question.getByRole("button", { name: "Submit", exact: true }).press("Control+Enter")
  expect((await reply).postDataJSON()).toEqual({ answer: { q0: ["files", "terminal", "Updated custom answer"] } })
  expect(cancellations).toEqual([])
})

test("keeps a choice when a custom answer with its value is turned off, and replies once", async ({ page }) => {
  const form = {
    id: "frm_question_once",
    sessionID,
    title: "Questions",
    metadata: { kind: "question" },
    fields: [
      {
        key: "q0",
        type: "multiselect",
        title: "Include",
        description: "Which supporting surfaces should remain visible?",
        options: [
          { value: "files", label: "Changed files" },
          { value: "terminal", label: "Terminal" },
        ],
        custom: true,
      },
    ],
  } satisfies FormInfo

  const replies: unknown[] = []
  const transport = await installSseTransport(page, { server: SERVER, retry: 20 })
  await mockServer(page, { forms: () => (replies.length > 0 ? [] : [form]) })
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === `/api/session/${sessionID}/form/frm_question_once/reply`
    )
      replies.push(request.postDataJSON())
  })
  await page.goto(sessionHref(sessionID))
  await transport.waitForConnection()
  await expectSessionTitle(page, title)

  const question = page.locator('[data-component="dock-prompt"][data-kind="question"]')
  const files = question.getByRole("checkbox", { name: "Changed files", exact: true })
  const custom = question.getByRole("checkbox", { name: "Type your own answer…", exact: true })
  const input = question.getByRole("textbox", { name: "Type your own answer…", exact: true })
  const submit = question.getByRole("button", { name: "Submit", exact: true })
  const dismiss = question.getByRole("button", { name: "Dismiss", exact: true })

  await files.click()
  await input.fill("files")
  await expect(custom).toBeChecked()
  await custom.click()
  await expect(custom).not.toBeChecked()
  await expect(files).toBeChecked()

  const reply = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/session/${sessionID}/form/frm_question_once/reply`,
  )

  await submit.click()
  expect((await reply).request().postDataJSON()).toEqual({ answer: { q0: ["files"] } })

  // The server has the answer but has not announced the form settled yet, so nothing can send it again.
  await expect(submit).toBeDisabled()
  await expect(dismiss).toBeDisabled()
  await expect(files).toHaveAttribute("aria-disabled", "true")

  await transport.send({
    id: "evt_form_replied_once",
    created: 1700000003000,
    type: "form.replied",
    location: { directory },
    data: { sessionID, id: "frm_question_once", answer: { q0: ["files"] } },
  })
  await expect(question).toHaveCount(0)
  expect(replies).toEqual([{ answer: { q0: ["files"] } }])
})

test("offers only one-time consent for a terminal permission", async ({ page }) => {
  const replies: { sessionID: string; permissionID: string; body: unknown }[] = []
  await mockServer(page, {
    onPermissionReply: (reply) => replies.push(reply),
    sessionPermissions: {
      [sessionID]: [
        {
          id: "permission-request",
          sessionID,
          permission: "shell",
          patterns: ["git status", "git diff"],
          metadata: {},
          always: ["git status"],
        },
      ],
    },
  })

  await page.goto(sessionHref(sessionID))
  await expectSessionTitle(page, title)

  const permission = page.locator('[data-component="dock-prompt"][data-kind="permission"]')
  await expect(permission).toBeVisible()
  await expect(permission.getByText("git status")).toBeVisible()
  await expect(permission.getByText("git diff")).toBeVisible()
  await expect(permission.getByRole("button", { name: "Allow once" })).toBeVisible()
  await expect(permission.getByRole("button", { name: "Decline" })).toBeVisible()
  const feedback = permission.getByRole("textbox", { name: "What to do instead" })
  const discloseFeedback = permission.getByRole("button", { name: "Say what to do instead", exact: true })
  await expect(feedback).toHaveCount(0)
  await discloseFeedback.click()
  await expect(feedback).toBeFocused()
  await expect(permission.getByRole("button", { name: /Allow in this conversation/ })).toHaveCount(0)
  await expect(page.locator('[data-component="composer"]')).toHaveCount(0)

  const reply = page.waitForResponse((response) => response.request().method() === "POST")
  await permission.getByRole("button", { name: "Allow once" }).click()
  const response = await reply
  expect(new URL(response.url()).pathname).toBe(`/api/session/${sessionID}/permission/permission-request/reply`)
  const body = { decision: "once", notice: "You allowed once: Run shell commands" }
  expect(response.request().postDataJSON()).toEqual(body)
  expect(response.status()).toBe(204)
  expect(replies).toEqual([{ sessionID, permissionID: "permission-request", body }])
  await expect(permission).toHaveCount(0)
  await expect(page.locator('[data-component="composer"]')).toBeVisible()
})

test("offers conversation consent when reading project files requires approval", async ({ page }, info) => {
  const request = { id: "per_project_read", sessionID, action: "read", resources: ["inside.txt"] }
  const grants: unknown[] = []
  await mockServer(page, {
    sessionPermissions: { [sessionID]: [request] },
    onRpc({ rpcID, method, body }) {
      if (rpcID !== "loginom.permission" || method !== "conversation") return

      grants.push(body)

      return { output: { kind: "read" } }
    },
  })

  await page.goto(sessionHref(sessionID))
  await expectSessionTitle(page, title)
  const dock = page.locator('[data-component="dock-prompt"][data-kind="permission"]')
  const allowOnce = dock.getByRole("button", { name: "Allow once", exact: true })
  const allowConversation = dock.getByRole("button", { name: "Allow in this conversation", exact: true })
  await expect(allowOnce).toBeEnabled()
  await expect(allowConversation).toHaveAccessibleDescription("In this conversation: read project files")
  await dock.getByText("Permission details", { exact: true }).click()
  await expect(dock.getByText("inside.txt", { exact: true })).toBeVisible()

  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height })
    await expect(allowOnce).toBeInViewport({ ratio: 1 })
    await expect(allowConversation).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: info.outputPath(`project-read-${width}x${height}.png`), animations: "disabled" })
  }

  await allowConversation.click()
  await expect(dock).toHaveCount(0)
  expect(grants).toEqual([
    {
      input: {
        sessionID,
        requestID: request.id,
        notice: "You allowed in this conversation: Reading a file (matches the file path). Permission scope: read project files.",
        onceNotice: "You allowed once: Reading a file (matches the file path)",
      },
    },
  ])
})

test("requests one-time consent for access outside the project directory", async ({ page }) => {
  const request = {
    id: "per_external_directory",
    sessionID,
    action: "external_directory",
    resources: ["C:/Shared/report.csv"],
    save: ["C:/Shared/*"],
  }

  const replies: { sessionID: string; permissionID: string; body: unknown }[] = []

  await mockServer(page, {
    onPermissionReply: (reply) => replies.push(reply),
    sessionPermissions: { [sessionID]: [request] },
  })
  await page.goto(sessionHref(sessionID))
  await expectSessionTitle(page, title)

  const dock = page.locator('[data-component="dock-prompt"][data-kind="permission"]')
  const allow = dock.getByRole("button", { name: "Allow once", exact: true })
  await expect(dock.getByText("Access files outside the project directory?", { exact: true })).toBeVisible()
  await expect(dock.getByRole("button", { name: "Allow in this conversation", exact: true })).toHaveCount(0)
  await expect(dock.getByText(request.resources[0], { exact: true })).toBeVisible()
  await expect(dock.getByRole("button", { name: "Decline", exact: true })).toBeEnabled()
  await allow.click()
  await expect(dock).toHaveCount(0)
  expect(replies).toEqual([
    {
      sessionID,
      permissionID: request.id,
      body: { decision: "once", notice: "You allowed once: Access files outside the project directory" },
    },
  ])
})

test("sends one permission reply and closes the dock when it lands, before permission.replied", async ({ page }) => {
  await mockServer(page, {
    sessionPermissions: {
      [sessionID]: [
        {
          id: "permission-request",
          sessionID,
          permission: "shell",
          patterns: ["git status"],
          metadata: {},
          always: ["git status"],
        },
      ],
    },
  })
  const replies: unknown[] = []
  const released = Promise.withResolvers<void>()
  // Answers without the `permission.replied` event the server also publishes, so only the reply can close the dock.
  await page.route(/\/api\/session\/ses_request_docks\/permission\/permission-request\/reply/, async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    replies.push(route.request().postDataJSON())
    await released.promise
    await route.fulfill({ status: 204 })
  })

  await page.goto(sessionHref(sessionID))
  await expectSessionTitle(page, title)

  const permission = page.locator('[data-component="dock-prompt"][data-kind="permission"]')
  const actions = permission.locator('[data-slot="permission-footer-actions"]')
  await permission.getByRole("button", { name: "Allow once" }).dblclick()
  await expect.poll(() => replies.length).toBe(1)

  await expect(actions.getByRole("button", { name: "Allow once", exact: true })).toBeDisabled()

  released.resolve()
  await expect(permission).toHaveCount(0)
  await expect(page.locator('[data-component="composer"]')).toBeVisible()
  await expect(page.getByText("Request failed", { exact: true })).toHaveCount(0)
  expect(replies).toEqual([{ decision: "once", notice: "You allowed once: Run shell commands" }])
})

test("asks for every terminal permission with auto-accept enabled", async ({ page }) => {
  test.skip(!permissionAutoApproveEnabled, "C1.2 disables automatic permission approval")

  const initialShell = { id: "per_manual_shell", sessionID, action: "shell", resources: ["git status"] }
  const nextShell = { id: "per_next_shell", sessionID, action: "shell", resources: ["git diff"] }
  const edit = { id: "per_auto_edit", sessionID, action: "edit", resources: ["notes.md"] }
  const replies: { permissionID: string; body: unknown }[] = []

  const { push } = await mockWorkspace(page, {
    name: "RequestDocks",
    directory,
    sessions: [{ id: sessionID, title }],
    seed: { settings: { permissions: { autoApprove: true } } },
    sessionPermissions: { [sessionID]: [initialShell, edit] },
    onPermissionReply: ({ permissionID, body }) => replies.push({ permissionID, body }),
  })

  await page.goto(sessionHref(sessionID))
  await expectSessionTitle(page, title)

  const dock = page.locator('[data-component="dock-prompt"][data-kind="permission"]')
  const allow = dock.getByRole("button", { name: "Allow once", exact: true })
  await expect.poll(() => replies).toEqual([{ permissionID: edit.id, body: { decision: "once" } }])
  await expect(dock.getByText("git status", { exact: true })).toBeVisible()
  await allow.click()
  await expect(dock).toHaveCount(0)

  await push([
    {
      id: "evt_next_shell",
      created: 1700000001000,
      type: "permission.asked",
      location: { directory },
      data: nextShell,
    },
  ])
  await expect(dock.getByText("git diff", { exact: true })).toBeVisible()
  expect(replies).toEqual([
    { permissionID: edit.id, body: { decision: "once" } },
    { permissionID: initialShell.id, body: { decision: "once", notice: "You allowed once: Run shell commands" } },
  ])
  await dock.getByRole("button", { name: "Decline", exact: true }).click()
  await expect(dock).toHaveCount(0)
  expect(replies.at(-1)).toEqual({
    permissionID: nextShell.id,
    body: { decision: "reject", notice: "You declined: Run shell commands" },
  })
})

test("shows an auto-accepted permission in the dock once its replies stop answering", async ({ page }) => {
  test.skip(!permissionAutoApproveEnabled, "C1.2 disables automatic permission approval")
  const permissionID = "permission-hung"
  const attempts = { count: 0 }
  await page.clock.install()
  await mockWorkspace(page, {
    name: "RequestDocks",
    directory,
    sessions: [{ id: sessionID, title }],
    sessionPermissions: {
      [sessionID]: [
        { id: permissionID, sessionID, action: "read", resources: ["notes.md"], metadata: {}, save: [] },
      ],
    },
    seed: { settings: { permissions: { autoApprove: true } } },
  })
  // Every reply reaches the server and never answers.
  await page.route(new RegExp(`/api/session/${sessionID}/permission/${permissionID}/reply(\\?|$)`), (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    attempts.count++
  })

  await page.goto(sessionHref(sessionID))
  await expectSessionTitle(page, title)
  const permission = page.locator('[data-component="dock-prompt"][data-kind="permission"]')

  // Each reply times out, then the next one starts after its retry delay.
  await expect.poll(() => attempts.count).toBe(1)
  await page.clock.fastForward(15_000)
  await page.clock.fastForward(1_000)
  await expect.poll(() => attempts.count).toBe(2)
  await page.clock.fastForward(15_000)
  await page.clock.fastForward(2_000)
  await expect.poll(() => attempts.count).toBe(3)
  await expect(permission).toHaveCount(0)

  await page.clock.fastForward(15_000)
  await expect(permission.getByText("notes.md")).toBeVisible()
  expect(attempts.count).toBe(3)
})

test("keeps a typed MCP elicitation answer across a session switch and submits it once", async ({ page }) => {
  const other = { id: "ses_request_docks_other", title: "Other request session" }

  const form = {
    id: "frm_mcp_draft",
    sessionID,
    title: "Deploy",
    metadata: { kind: "mcp-elicitation", server: "release" },
    fields: [{ key: "env", type: "string", title: "Environment" }],
  } satisfies FormInfo

  const replies: unknown[] = []
  await mockWorkspace(page, {
    name: "RequestDocks",
    directory,
    sessions: [{ id: sessionID, title }, other],
    forms: () => (replies.length > 0 ? [] : [form]),
    onFormReply: (reply) => replies.push(reply.body),
    seed: { tabs: [sessionID, other.id] },
  })

  await page.goto(sessionHref(sessionID))
  await expectSessionTitle(page, title)
  const dock = page.locator('[data-component="session-elicitation-dock"]')
  const input = dock.getByRole("textbox", { name: "Environment", exact: true })
  await input.fill("staging")

  const narrow = (page.viewportSize()?.width ?? 1280) < 768
  const drawer = page.getByRole("dialog", { name: "Tabs", exact: true })
  const tabs = narrow ? drawer : page
  const selectSession = async (id: string) => {
    if (narrow) await page.getByRole("button", { name: "Tabs", exact: true }).click()
    await tabs.locator(`[data-titlebar-tab-link][href="${sessionHref(id)}"]`).click()
    if (narrow) await expect(drawer).toBeHidden()
  }

  await selectSession(other.id)
  await expectSessionTitle(page, other.title)
  await expect(dock).toHaveCount(0)
  await selectSession(sessionID)
  await expectSessionTitle(page, title)
  await expect(input).toHaveValue("staging")

  await dock.getByRole("button", { name: "Submit", exact: true }).dblclick()
  await expect(dock).toHaveCount(0)
  await expect(page.locator('[data-component="composer"]')).toBeVisible()
  expect(replies).toEqual([{ answer: { env: "staging" } }])
})

test("gives a Location elicitation's hung reply back after 30 s and closes it on form.replied", async ({ page }) => {
  const form = {
    id: "frm_mcp_global",
    sessionID: "global",
    title: "Deploy",
    metadata: { kind: "mcp-elicitation", server: "release" },
    fields: [{ key: "env", type: "string", title: "Environment" }],
  } satisfies FormInfo

  const replies: { body: unknown; directory: string | undefined }[] = []
  const transport = await installSseTransport(page, { server: SERVER, retry: 20 })
  await page.clock.install()
  await mockServer(page, { forms: [form] })
  // The server takes the reply and never answers it.
  await page.route(/\/api\/session\/global\/form\/frm_mcp_global\/reply(\?|$)/, (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    replies.push({ body: route.request().postDataJSON(), directory: route.request().headers()["x-opencode-directory"] })
  })

  await page.goto(sessionHref(sessionID))
  await transport.waitForConnection()
  await expectSessionTitle(page, title)
  const dock = page.locator('[data-component="session-elicitation-dock"]')
  const input = dock.getByRole("textbox", { name: "Environment", exact: true })
  const submit = dock.getByRole("button", { name: "Submit", exact: true })
  await input.fill("prod")

  await submit.dblclick()
  await expect.poll(() => replies.length).toBe(1)
  await expect(submit).toBeDisabled()
  expect(replies).toEqual([{ body: { answer: { env: "prod" } }, directory: encodeURIComponent(directory) }])

  await page.clock.fastForward(30_000)
  await expect(submit).toBeEnabled()
  await expect(input).toHaveValue("prod")
  await expect(page.getByText("Request failed", { exact: true })).toBeVisible()

  await transport.send({
    id: "evt_form_replied_global",
    created: 1700000004000,
    type: "form.replied",
    location: { directory },
    data: { sessionID: "global", id: "frm_mcp_global", answer: { env: "prod" } },
  })
  await expect(dock).toHaveCount(0)
  await expect(page.locator('[data-component="composer"]')).toBeVisible()
  expect(replies).toHaveLength(1)
})

test("names the MCP tool, the hook's message and the full input in the permission dock", async ({ page }) => {
  const body = "x".repeat(3000)
  await mockServer(page, {
    sessionPermissions: {
      [sessionID]: [
        {
          id: "permission-request",
          sessionID,
          action: "linear_save_comment",
          resources: ["*"],
          save: ["*"],
          metadata: { input: { issueId: "ENG-1", labels: ["bug"], body } },
          message: "Posts a comment on a Linear issue",
        },
      ],
    },
  })

  await page.goto(sessionHref(sessionID))
  await expectSessionTitle(page, title)

  const permission = page.locator('[data-component="dock-prompt"][data-kind="permission"]')
  const input = permission.locator('[data-slot="permission-input"]')
  await expect(permission.getByText("linear_save_comment")).toBeVisible()
  await expect(permission.getByText("Posts a comment on a Linear issue")).toBeVisible()
  await expect(input.getByText("issueId: ENG-1")).toBeVisible()
  await expect(input.getByText('labels: ["bug"]')).toBeVisible()
  // The user approves these arguments, so a long one stays whole and scrolls inside the dock instead of being cut
  await expect(input.getByText(`body: ${body}`, { exact: true })).toBeVisible()
  await expect.poll(() => input.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)
  // The effective resource stays visible next to the call input.
  await expect(permission.locator('[data-slot="permission-patterns"]').getByText("*", { exact: true })).toBeVisible()
})

for (const width of [1280, 390]) {
  test(`labels a conversation-only package permission at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    const grants: unknown[] = []
    const { push } = await mockWorkspace(page, {
      name: "RequestDocks",
      directory,
      sessions: [{ id: sessionID, title }],
      seed: { locale: "ru" },
      sessionPermissions: {
        [sessionID]: [
          {
            id: "copy-permission",
            sessionID,
            action: "loginom_dock_prepare:copy",
            resources: ["*"],
            save: [],
            metadata: { approvalScope: "conversation", loginom: { path: "/user/Демо.lgp" } },
            message: "Сделать копию «Демо.lgp» в «Копии агента»?",
          },
        ],
      },
    })

    await page.route("**/api/rpc/loginom.permission/conversation**", async (route) => {
      grants.push(route.request().postDataJSON().input)
      await push([
        {
          id: "evt_copy_permission_replied",
          created: Date.now(),
          type: "permission.replied",
          location: { directory },
          data: { sessionID, requestID: "copy-permission", reply: "once" },
        },
      ])
      await route.fulfill({ json: { output: { kind: "save" } } })
    })
    await page.goto(sessionHref(sessionID))
    const permission = page.locator('[data-component="dock-prompt"][data-kind="permission"]')
    await expect(permission.getByText("Сделать копию «Демо.lgp» в «Копии агента»?", { exact: true })).toBeVisible()
    const allow = permission.getByRole("button", { name: "Разрешать в этом разговоре", exact: true })
    await expect(allow).toBeInViewport({ ratio: 1 })
    await expect(permission.getByRole("button", { name: "Разрешить один раз", exact: true })).toBeInViewport({ ratio: 1 })
    await expect(permission.getByRole("button", { name: "Отклонить", exact: true })).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: testInfo.outputPath(`package-permission-${width}.png`) })
    await allow.click()
    await expect(permission).toHaveCount(0)
    expect(grants).toEqual([expect.objectContaining({ sessionID, requestID: "copy-permission" })])
  })
}

test("loads a running subagent's question without polling idle subagents on every update", async ({ page }) => {
  const runningID = "ses_request_running_subagent"
  const idleIDs = Array.from({ length: 20 }, (_, index) => `ses_request_idle_${index}`)

  const workspace = await mockWorkspace(page, {
    name: "RequestDocks",
    directory,
    sessions: [
      { id: sessionID, title },
      { id: runningID, title: "Running subagent", parentID: sessionID },
      ...idleIDs.map((id) => ({ id, title: id, parentID: sessionID })),
    ],
    seed: { tabs: [sessionID] },
    // The mock reports a Session with a pending form as running.
    forms: [
      {
        id: "frm_subagent_question",
        sessionID: runningID,
        title: "Questions",
        metadata: { kind: "question" },
        fields: [{ key: "q0", type: "string", title: "Direction", description: "Which way should the subagent go?" }],
      },
    ],
  })

  // Idle subagents whose worktrees were deleted; a failed read is retried on its next sync.
  await page.route(/\/api\/session\/ses_request_idle_\d+\/form$/, (route) =>
    route.fulfill({ status: 404, json: { message: "Location not found" } }),
  )

  const forms: string[] = []
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname

    if (request.method() === "GET" && path.startsWith("/api/session/") && path.endsWith("/form")) forms.push(path)
  })

  await page.goto(sessionHref(sessionID))
  await expectSessionTitle(page, title)
  await expect(
    page.locator('[data-component="dock-prompt"][data-kind="question"]').getByText("Which way should the subagent go?"),
  ).toBeVisible()

  // Every session update used to re-request the forms of the whole subagent tree.
  const renamedTitle = "Renamed request docks"
  await workspace.push(
    [...idleIDs, sessionID].map(
      (id, index) =>
        // SAFETY: the fixture event matches the generated OpenCodeEvent shape for its type.
        ({
          id: `evt_request_rename_${index}`,
          created: index + 2,
          type: "session.renamed",
          durable: { aggregateID: id, seq: 1, version: 1 },
          data: { sessionID: id, title: id === sessionID ? renamedTitle : `${id} renamed` },
        }) as OpenCodeEvent,
    ),
  )
  if ((page.viewportSize()?.width ?? 1280) < 768) {
    await expectSessionTitle(page, renamedTitle)
  } else {
    await expect(page.getByRole("heading", { name: renamedTitle, exact: true })).toBeVisible()
  }
  expect(forms.toSorted()).toEqual([`/api/session/${runningID}/form`, `/api/session/${sessionID}/form`].toSorted())
})

test("restores the draft caret before typing after a request dock closes", async ({ page }) => {
  const transport = await installSseTransport(page, { server: SERVER, retry: 20 })
  await mockServer(page, { forms: [] })
  await page.goto(sessionHref(sessionID))
  await transport.waitForConnection()
  await expectSessionTitle(page, title)

  const editor = page.locator('[data-component="composer-editor"][contenteditable="true"]')
  const draft = "keep the caret at the end"

  const caret = () =>
    editor.evaluate((element) => {
      const selection = window.getSelection()

      if (!selection?.rangeCount || !element.contains(selection.anchorNode)) return -1
      const range = selection.getRangeAt(0).cloneRange()
      range.selectNodeContents(element)
      range.setEnd(selection.anchorNode!, selection.anchorOffset)

      return range.toString().length
    })

  await editor.fill(draft)
  // The editor places the caret after the filled text; move it only from that known position.
  await expect.poll(caret).toBe(draft.length)

  for (let index = 0; index < 4; index++) await page.keyboard.press("ArrowLeft")
  const cursor = draft.length - 4
  await expect.poll(caret).toBe(cursor)
  await transport.send({
    id: "evt_form_created",
    created: 1700000001000,
    type: "form.created",
    location: { directory },
    data: {
      form: {
        id: "frm_question_caret",
        sessionID,
        title: "Questions",
        metadata: { kind: "question", tool: { messageID: "message-caret", id: "call-caret" } },
        fields: [
          {
            key: "q0",
            type: "string",
            title: "Continue",
            description: "Continue?",
            options: [{ value: "yes", label: "Yes", description: "Continue the session" }],
            custom: true,
          },
        ],
      },
    },
  })
  const question = page.locator('[data-component="dock-prompt"][data-kind="question"]')
  await expect(question).toBeVisible()
  await expect(editor).toHaveCount(0)

  await transport.send({
    id: "evt_form_cancelled",
    created: 1700000002000,
    type: "form.cancelled",
    location: { directory },
    data: { sessionID, id: "frm_question_caret" },
  })
  await expect(question).toHaveCount(0)
  await expect(editor).toBeVisible()
  await page.keyboard.press("x")

  await expect(editor).toHaveText(`${draft.slice(0, cursor)}x${draft.slice(cursor)}`)
})

function mockServer(
  page: Page,
  requests: Pick<WorkspaceInput, "sessionPermissions" | "onPermissionReply" | "forms" | "onRpc">,
) {
  return mockWorkspace(page, { name: "RequestDocks", directory, sessions: [{ id: sessionID, title }], ...requests })
}

const decodeNotice = Schema.decodeUnknownOption(Schema.Struct({ notice: Schema.String }))

for (const [file, serverName, action] of [
  ["sales#2025.csv", "sales_2025.csv", "loginom_dock_artifact_deliver"],
  ["sales#2025.tsv", "sales_2025.tsv", "loginom_dock_artifact_deliver"],
  ["Analysis.lgp", "Analysis.lgp", "loginom_dock_prepare"],
] as const) {
  for (const width of [1280, 390]) {
    test(`Loginom product upload permission records a one-time decision for ${file} at ${width}px`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height: 844 })
      const locale = width === 1280 ? "en" : "ru"
      const destination = `/user/${"a".repeat(64)}-0-${serverName}`
      const id = "per_product_upload"
      const history: SessionMessageInfo[] = [
        { id: "msg_before", type: "user", text: "Upload file", time: { created: 1700000000000 } },
      ]
      const replies: unknown[] = []
      const { push } = await mockWorkspace(page, {
        name: "RequestDocks",
        directory,
        sessions: [{ id: sessionID, title }],
        seed: { locale, settings: { permissions: { autoApprove: true } } },
        sessionPermissions: {
          [sessionID]: [
            {
              id,
              sessionID,
              action,
              resources: [action === "loginom_dock_prepare" ? "local_package" : destination],
              save: [],
              metadata: { requireUserDecision: true, input: { file, destination } },
            },
          ],
        },
        pageMessages: () => ({ items: history }),
        onPermissionReply: ({ body }) => {
          replies.push(body)
          const description = Option.getOrThrow(decodeNotice(body)).notice
          const created = 1700000001000
          history.push({
            id: "msg_permission_receipt",
            type: "system",
            time: { created },
            description,
            text: "",
            metadata: { notice: "permission-replied" },
          })
          void push([
            {
              id: "evt_permission_receipt",
              created,
              type: "session.permission.replied",
              location: { directory },
              durable: { aggregateID: sessionID, seq: 0, version: 1 },
              data: { sessionID, requestID: id, description },
            },
          ])
        },
      })

      await page.goto(sessionHref(sessionID))
      await expectSessionTitle(page, title)
      const dock = page.locator('[data-component="dock-prompt"][data-kind="permission"]')
      const uploadLabel = action === "loginom_dock_prepare"
        ? (locale === "ru" ? `Загрузить копию «${file}» в Loginom` : `Upload a copy of “${file}” to Loginom`)
        : `${locale === "ru" ? "Загрузить в Loginom" : "Upload to Loginom"} «${file}»`
      const fileLabel = locale === "ru" ? "Файл" : "File"
      const destinationLabel = locale === "ru" ? "Место назначения" : "Destination"
      await expect(dock.getByText(`${uploadLabel}?`, { exact: true })).toBeVisible()
      await expect(dock.getByRole("row", { name: new RegExp(fileLabel) })).toHaveText(`${fileLabel}${file}`)
      await expect(
        dock.getByRole("row", { name: new RegExp(destinationLabel) }).getByText(destination, { exact: true }),
      ).toBeInViewport({ ratio: 1 })
      await expect(dock.getByText(destination, { exact: true })).toHaveCount(1)
      await expect(dock.getByText(action, { exact: true })).toHaveCount(0)
      await expect(dock.getByRole("button", {
        name: /Allow always|Allow in this conversation|Разрешить всегда|Разрешать в этом разговоре/,
      })).toHaveCount(0)
      const once = dock.getByRole("button", { name: locale === "ru" ? "Разрешить один раз" : "Allow once", exact: true })
      await expect(once).toBeInViewport({ ratio: 1 })
      await page.screenshot({ path: info.outputPath(`product-upload-${file.split(".").at(-1)}-${width}.png`) })
      const notice = `${locale === "ru" ? "Вы разрешили один раз" : "You allowed once"}: ${uploadLabel}`
      const receipt = page.getByText(notice, { exact: true })
      const delivered = page.getByText(
        locale === "ru" ? `Загрузил «${file}»` : `Uploaded “${file}”`,
        { exact: true },
      )
      expect(replies).toEqual([])
      await expect(receipt).toHaveCount(0)
      await expect(delivered).toHaveCount(0)
      await once.click()
      await expect(receipt).toHaveCount(1)
      await expect(receipt).toBeVisible()
      expect(replies).toEqual([{ decision: "once", notice }])
      await expect(delivered).toHaveCount(0)

      const operationId = "transfer:upload"
      const created = 1700000002000
      history.push({
        id: "msg_upload_verified",
        type: "assistant",
        agent: "build",
        model: { id: "test-model", providerID: "test" },
        time: { created, completed: created + 1 },
        content: [{
          id: "call_verified_upload",
          type: "tool",
          name: action === "loginom_dock_prepare" ? action : "loginom_dock_artifact_delivery_status",
          time: { created, ran: created, completed: created + 1 },
          state: {
            status: "completed",
            input: {},
            content: [{ type: "text", text: "Upload confirmed." }],
            metadata: { loginom: {
              v: 1, kind: "upload", state: "settled", status: "SUCCEEDED", operationId,
              upload: { operationId, name: file, folder: "/user", destination },
            } },
          },
        }],
      })
      await page.reload()
      await expect(receipt).toBeVisible()
      await expect(receipt).toHaveCount(1)
      // The finished turn folds the upload with its other steps.
      await page.getByRole("button", { name: /^(Done in|Готово за) / }).click()
      await expect(delivered).toBeVisible()
      await expect(delivered).toHaveCount(1)
      await page.screenshot({ path: info.outputPath(`product-upload-verified-${file.split(".").at(-1)}-${width}.png`) })
    })
  }
}

test("shows the Loginom upload folder before asking to upload a local package copy", async ({ page }, info) => {
  const replies: unknown[] = []
  await mockWorkspace(page, {
    name: "RequestDocks",
    directory,
    sessions: [{ id: sessionID, title }],
    seed: { locale: "ru" },
    onPermissionReply: (reply) => replies.push(reply.body),
    sessionPermissions: {
      [sessionID]: [
        {
          id: "per_upload_package",
          sessionID,
          action: "loginom_dock_prepare",
          resources: ["local_package"],
          save: ["*"],
          metadata: {
            loginom: {
              path: "C:\\Исходники\\Продажи.lgp",
              upload: { name: "Продажи.lgp", folder: "/sales-user" },
            },
          },
        },
      ],
    },
  })

  await page.goto(sessionHref(sessionID))
  await expectSessionTitle(page, title)
  const dock = page.locator('[data-component="dock-prompt"][data-kind="permission"]')
  const once = dock.getByRole("button", { name: "Разрешить один раз", exact: true })
  const folder = dock.getByText("Папка в Loginom: /sales-user", { exact: true })
  await expect(dock.getByText("Загрузить копию «Продажи.lgp» в Loginom?", { exact: true })).toBeVisible()
  await expect(folder).toBeVisible()
  await expect(dock.getByText(/Исходники/)).toHaveCount(0)
  await expect(dock.getByRole("button", { name: "Разрешать в этом разговоре" })).toHaveCount(0)

  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height })
    await expect(folder).toBeInViewport({ ratio: 1 })
    await expect(once).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: info.outputPath(`package-upload-${width}x${height}.png`), animations: "disabled" })
  }

  await once.click()
  await expect(dock).toHaveCount(0)
  expect(replies).toEqual([
    { decision: "once", notice: "Вы разрешили один раз: Загрузить копию «Продажи.lgp» в Loginom" },
  ])
})

for (const decision of [
  "once",
  "conversation",
  "copy-conversation",
  "conversation-save-failed",
  "conversation-closed",
  "reject",
  "feedback",
] as const) {
  const name =
    decision === "conversation-closed"
      ? "dismisses a cancelled permission without reporting a one-time approval"
      : `answers package permission with ${decision} and records it in the conversation`

  test(name, async ({ page }, info) => {
    const id = "per_save_package"
    const copying = decision === "copy-conversation"
    const copyQuestion = "Сделать копию «Продажи.lgp» в «Копии агента»?"
    const conflictPolicy = decision === "once" ? "replace" : "fail"
    const replies: unknown[] = []

    const history: SessionMessageInfo[] = [
      { id: "msg_before", type: "user", text: "Before permission", time: { created: 1700000000000 } },
    ]

    const { push } = await mockWorkspace(page, {
      name: "RequestDocks",
      directory,
      sessions: [{ id: sessionID, title }],
      seed: { locale: "ru" },
      pageMessages: () => ({ items: history }),
      onPermissionReply: (reply) => {
        replies.push(reply.body)

        const answer = Option.getOrThrow(decodeNotice(reply.body))
        record(answer.notice)
      },
      sessionPermissions: {
        [sessionID]: [
          {
            id,
            sessionID,
            action: copying ? "loginom_dock_prepare:copy" : "loginom_dock_action_run",
            resources: ["*"],
            save: copying ? [] : ["*"],
            message: copying ? copyQuestion : undefined,
            metadata: copying
              ? {
                  approvalScope: "conversation",
                  loginomQuestion: copyQuestion,
                  input: { Пакет: "/user/Продажи.lgp", Папка: "Копии агента" },
                }
              : { loginom: { path: "C:\\Проекты\\ABC-анализ.lgp", operation: "package.save_as", conflictPolicy } },
          },
        ],
      },
    })

    const created = 1700000001000

    function record(description: string) {
      history.push({
        id: "msg_permission_receipt",
        type: "system",
        time: { created },
        description,
        text: "",
        metadata: { notice: "permission-replied" },
      })
      void push([
        {
          id: "evt_permission_receipt",
          created,
          type: "session.permission.replied",
          location: { directory },
          durable: { aggregateID: sessionID, seq: 0, version: 1 },
          data: { sessionID, requestID: id, description },
        },
      ])
    }

    const grants: unknown[] = []
    const releaseFailedGrant = Promise.withResolvers<void>()
    await page.route("**/api/rpc/loginom.permission/conversation**", async (route) => {
      const body = route.request().postDataJSON()
      grants.push(body)

      if (decision === "conversation-closed") {
        const error = new RpcError({
          type: "request_closed",
          message: "Permission request is no longer pending",
          data: { requestID: id },
        })

        await route.fulfill({
          status: 400,
          json: Schema.encodeSync(Schema.toCodecJson(RpcError))(error),
        })

        return
      }

      const failed = decision === "conversation-save-failed"

      if (failed) {
        await push([
          {
            id: "evt_permission_replied",
            created,
            type: "permission.replied",
            location: { directory },
            data: { sessionID, requestID: id, reply: "once" },
          },
        ])
      }

      record(failed ? body.input.onceNotice : body.input.notice)

      if (failed) {
        await push([
          {
            id: "evt_followup_permission",
            created: created + 1,
            type: "permission.asked",
            location: { directory },
            data: { id: "per_followup_shell", sessionID, action: "shell", resources: ["git status --short"] },
          },
        ])
        await releaseFailedGrant.promise
      }

      await route.fulfill({ json: { output: failed ? { kind: "save", saved: false } : { kind: "save" } } })
    })
    await page.goto(sessionHref(sessionID))
    await expectSessionTitle(page, title)
    const dock = page.locator('[data-component="dock-prompt"][data-kind="permission"]')
    const details = dock.getByText("Подробности разрешения", { exact: true })
    const allowOnce = dock.getByRole("button", { name: "Разрешить один раз", exact: true })
    const allowConversation = dock.getByRole("button", { name: "Разрешать в этом разговоре", exact: true })
    const deny = dock.getByRole("button", { name: "Отклонить", exact: true })
    const scope = copying
      ? "делать копии пакетов для редактирования"
      : "сохранять пакеты в Loginom и публиковать дашборды"
    const scopeDescription = `В этом разговоре: ${scope}`
    await expect(page.getByText("Жду вашего разрешения — внизу")).toBeVisible()
    await expect(details).toBeVisible()
    await expect(dock.getByRole("table")).toBeHidden()
    await expect(dock.getByText(scopeDescription, { exact: true })).toBeHidden()
    await expect(allowConversation).toHaveAccessibleDescription(scopeDescription)
    await expect(page.locator('[data-component="composer"]')).toHaveCount(0)

    const saveAction =
      conflictPolicy === "replace"
        ? "Сохранить или заменить пакет в Loginom «ABC-анализ.lgp»"
        : "Сохранить пакет в Loginom «ABC-анализ.lgp»"

    const action = copying ? "Сделать копию пакета" : saveAction
    const conversationNotice = `Вы разрешили в этом разговоре: ${action}. Область разрешения: ${scope}.`
    await expect(dock.getByText(copying ? copyQuestion : `${action}?`, { exact: true })).toBeVisible()

    if (copying) {
      await details.click()
      await expect(dock.getByText(scopeDescription, { exact: true })).toBeVisible()

      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 900 })
        await expect(allowConversation).toBeInViewport({ ratio: 1 })
        await page.screenshot({ path: info.outputPath(`copy-permission-${width}.png`), animations: "disabled" })
      }
    }

    if (decision === "once") {
      for (const [width, height] of [
        [1440, 900],
        [390, 844],
      ]) {
        await page.setViewportSize({ width, height })

        for (const response of [allowOnce, allowConversation, deny])
          await expect(response).toBeInViewport({ ratio: 1 })

        await page.screenshot({ path: info.outputPath(`permission-${width}x${height}.png`), animations: "disabled" })
      }

      await details.click()
      await expect(dock.getByRole("table")).toBeVisible()
      await expect(dock.getByRole("table")).toContainText("ABC-анализ.lgp")
      await expect(dock.getByRole("table")).toContainText("C:\\Проекты")
      await expect(dock.getByRole("row", { name: /Изменится/ })).toContainText(
        "Если пакет по этому пути уже существует, он будет заменён",
      )
      await expect(dock.getByText(scopeDescription, { exact: true })).toBeVisible()
      await expect(allowOnce).toBeInViewport({ ratio: 1 })
      await details.click()
      await expect(dock.getByRole("table")).toBeHidden()

      await allowOnce.click()
      await expect(page.getByText(/^Вы разрешили один раз:/)).toBeVisible()
      expect(replies).toEqual([{ decision: "once", notice: `Вы разрешили один раз: ${action}` }])
    } else if (
      decision === "conversation" ||
      copying ||
      decision === "conversation-save-failed" ||
      decision === "conversation-closed"
    ) {
      if (decision === "conversation") {
        await details.click()
        await expect(dock.getByRole("row", { name: /Изменится/ })).toContainText(
          "Пакет будет сохранён, если по этому пути ещё нет пакета",
        )
        await details.click()
      }

      await allowConversation.click()

      if (decision === "conversation-save-failed") {
        const nextPermission = dock.getByText("git status --short", { exact: true })
        const toast = page.getByText("Разрешение на разговор не сохранилось. Действие разрешено один раз.")

        try {
          await expect(nextPermission).toBeVisible()
          await expect(dock.getByText(`${action}?`, { exact: true })).toHaveCount(0)
          await expect(page.getByText(/^Вы разрешили один раз:/)).toBeVisible()
          await expect(page.getByText(/^Вы разрешили в этом разговоре:/)).toHaveCount(0)
          await expect(toast).toHaveCount(0)
        } finally {
          releaseFailedGrant.resolve()
        }

        await expect(toast).toBeVisible()
        await expect(nextPermission).toBeVisible()
      } else if (decision === "conversation-closed") {
        await expect(page.getByText("Запрос разрешения уже закрыт. Ваш ответ не применён.")).toBeVisible()
        await expect(page.getByText(/Вы разрешили|Действие разрешено один раз/)).toHaveCount(0)
      } else {
        await expect(page.getByText(conversationNotice, { exact: true })).toBeVisible()
      }

      expect(grants).toEqual([
        {
          input: {
            sessionID,
            requestID: id,
            notice: conversationNotice,
            onceNotice: `Вы разрешили один раз: ${action}`,
          },
        },
      ])
      expect(replies).toEqual([])
    } else if (decision === "feedback") {
      const feedback = dock.getByRole("textbox", { name: "Что сделать иначе" })
      await expect(feedback).toHaveCount(0)
      await dock.getByRole("button", { name: "Сказать, что сделать иначе", exact: true }).click()
      await expect(feedback).toBeFocused()
      const send = dock.getByRole("button", { name: "Отправить", exact: true })
      const receipt = (message: string) => `Вы попросили иначе: «${message}»`
      const message = "😀".repeat(1978)
      const tooLong = `${message}😀`
      await feedback.fill(tooLong)
      await expect(dock.getByRole("alert")).toHaveText("Сократите ответ до 2000 символов.")
      await expect(send).toBeDisabled()
      await feedback.press("Enter")
      await expect(feedback).toHaveValue(tooLong)
      await expect(dock.getByRole("button", { name: "Отклонить" })).toBeEnabled()
      expect(replies).toEqual([])

      await feedback.fill(message)
      await expect(dock.getByRole("alert")).toHaveCount(0)
      await send.click()
      await expect(page.getByText(receipt(message), { exact: true })).toBeVisible()
      expect(replies).toEqual([{ decision: "reject", message, notice: receipt(message) }])
      expect([...receipt(message)]).toHaveLength(2000)
    } else {
      await dock.getByRole("button", { name: "Отклонить" }).click()
      await expect(page.getByText(/^Вы отклонили:/)).toBeVisible()
      expect(replies).toEqual([{ decision: "reject", notice: `Вы отклонили: ${action}` }])
    }

    if (decision !== "conversation-save-failed") await expect(dock).toHaveCount(0)

    if (copying) {
      await page.reload()
      await expect(page.getByText(conversationNotice, { exact: true })).toBeVisible()
    }

    if (decision === "once") {
      history.push({ id: "msg_later", type: "user", text: "After permission", time: { created: created + 1 } })
      await page.reload()
      const earlier = page.getByText("Before permission", { exact: true })
      const receipt = page.getByText(/^Вы разрешили один раз:/)
      const later = page.getByText("After permission", { exact: true })
      await expect(earlier).toBeVisible()
      await expect(receipt).toBeVisible()
      await expect(later).toBeVisible()
      expect((await earlier.boundingBox())!.y).toBeLessThan((await receipt.boundingBox())!.y)
      expect((await receipt.boundingBox())!.y).toBeLessThan((await later.boundingBox())!.y)
    }
  })
}

test("explains a policy lock and lets the user retry a one-time answer", async ({ page }) => {
  const replies: unknown[] = []
  await mockServer(page, {
    onPermissionReply: (reply) => replies.push(reply.body),
    sessionPermissions: {
      [sessionID]: [{ id: "per_locked", sessionID, action: "webfetch", resources: ["https://example.test"] }],
    },
  })
  await page.route("**/api/rpc/loginom.permission/conversation**", (route) =>
    route.fulfill({ status: 400, json: { type: "not_grantable", message: "locked", data: { action: "webfetch" } } }),
  )
  await page.goto(sessionHref(sessionID))
  await expectSessionTitle(page, title)
  const dock = page.locator('[data-component="dock-prompt"][data-kind="permission"]')
  await expect(dock.getByText("Fetch content from a URL?")).toBeVisible()
  const grant = dock.getByRole("button", { name: /Allow in this conversation/ })
  await grant.click()
  await expect(dock.getByRole("alert")).toContainText("Administrator policy")
  await expect(grant).toHaveCount(0)
  const once = dock.getByRole("button", { name: "Allow once" })
  await expect(once).toBeEnabled()
  await expect(dock.getByRole("button", { name: "Decline" })).toBeEnabled()

  await page.route(/\/permission\/per_locked\/reply(\?|$)/, (route) => route.fulfill({ status: 500 }), { times: 1 })
  await once.click()
  await expect(dock.getByRole("alert").filter({ hasText: "Could not submit the response" })).toBeVisible()
  await expect(dock.getByRole("alert").filter({ hasText: "Administrator policy" })).toBeVisible()
  await expect(grant).toHaveCount(0)
  await once.click()
  await expect(dock).toHaveCount(0)
  expect(replies).toEqual([{ decision: "once", notice: "You allowed once: Fetch content from a URL" }])
})

for (const choice of ["Allow once", "Allow in this conversation"]) {
  test(`re-enables permission actions after a stalled ${choice} reply`, async ({ page }) => {
    await page.clock.install()
    const permissionID = "per_hung_reply"
    const replies: unknown[] = []
    const stalled = Promise.withResolvers<void>()
    await mockServer(page, {
      onPermissionReply: (reply) => replies.push(reply.body),
      sessionPermissions: {
        [sessionID]: [{ id: permissionID, sessionID, action: "webfetch", resources: ["https://example.test"] }],
      },
    })
    const replyURL = new RegExp(`/permission/${permissionID}/reply(\\?|$)`)
    const stalledURL = choice === "Allow once" ? replyURL : "**/api/rpc/loginom.permission/conversation**"
    await page.route(
      stalledURL,
      async (route) => {
        await stalled.promise
        await route.abort()
      },
      { times: 1 },
    )

    try {
      await page.goto(sessionHref(sessionID))
      await expectSessionTitle(page, title)
      const dock = page.locator('[data-component="dock-prompt"][data-kind="permission"]')
      const submitted = page.waitForRequest(stalledURL)
      const allow = dock.getByRole("button", { name: choice, exact: true })
      const decline = dock.getByRole("button", { name: "Decline", exact: true })
      await allow.click()
      await submitted
      await expect(allow).toBeDisabled()
      await expect(decline).toBeDisabled()

      await page.clock.fastForward(15_000)
      await expect(dock.getByRole("alert")).toContainText("Could not submit the response")
      await expect(allow).toBeEnabled()
      await expect(decline).toBeEnabled()

      if (choice === "Allow in this conversation") {
        await page.route(replyURL, (route) =>
          route.fulfill({
            status: 409,
            json: Schema.encodeSync(Schema.toCodecJson(ConflictError))(
              new ConflictError({ resource: permissionID, message: "Permission reply is in progress" }),
            ),
          }),
          { times: 1 },
        )
        await decline.click()
        await expect(dock.getByRole("alert")).toHaveText("A response to this request is already being processed.")
        await expect(page.locator('[data-component="composer"]')).toHaveCount(0)
        await expect(decline).toBeEnabled()
      }

      await decline.click()
      await expect(dock).toHaveCount(0)
      expect(replies).toEqual([{ decision: "reject", notice: "You declined: Fetch content from a URL" }])
    } finally {
      stalled.resolve()
    }
  })
}

test("closes a permission request already answered elsewhere before the stream catches up", async ({ page }) => {
  const permissionID = "per_answered_elsewhere"
  await mockServer(page, {
    sessionPermissions: {
      [sessionID]: [{ id: permissionID, sessionID, action: "edit", resources: ["test.md"], save: ["test.md"] }],
    },
  })
  const replyURL = new RegExp(`/permission/${permissionID}/reply(\\?|$)`)
  await page.route(replyURL, (route) =>
    route.fulfill({
      status: 404,
      json: Schema.encodeSync(Schema.toCodecJson(PermissionNotFoundError))(
        new PermissionNotFoundError({ requestID: permissionID, message: "Permission request not found" }),
      ),
    }),
  )

  await page.goto(sessionHref(sessionID))
  await expectSessionTitle(page, title)
  const dock = page.locator('[data-component="dock-prompt"][data-kind="permission"]')
  const reply = page.waitForResponse(replyURL)
  await dock.getByRole("button", { name: "Allow once", exact: true }).click()
  expect((await reply).status()).toBe(404)
  await expect(dock).toHaveCount(0)
  await expect(page.locator('[data-component="composer"]')).toBeVisible()
})
