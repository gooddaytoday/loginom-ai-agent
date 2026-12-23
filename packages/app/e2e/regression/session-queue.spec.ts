import { expect, test, type Page } from "@playwright/test"
import type { OpenCodeEvent, SessionInboxInfo, SessionMessageInfo, ShellInfo } from "@opencode/client/promise"
import { SESSION_DESKTOP_MIN_WIDTH } from "@opencode/plugin/gui/builtin"
import { PromptInput } from "@opencode/schema/prompt-input"
import { SessionInbox } from "@opencode/schema/session-inbox"
import { SessionMessage } from "@opencode/schema/session-message"
import { timelinePresets } from "@opencode/session-ui/timeline/detail"
import { Schema } from "effect"
import { holdRoute, provider, seed, SERVER } from "../utils/app"
import { MockInboxConflict } from "../utils/mock-api"
import type { MockServerConfig } from "../utils/mock-server"
import { installSseTransport } from "../utils/sse-transport"
import { chooseUserMessageAction, openUserMessageMenu } from "../utils/timeline"
import { openSession, type WorkspaceInput } from "../utils/workspace"
import { nodeFixture } from "../utils/loginom-node-fixture"

const sessionID = nodeFixture.source.sessionID
const isNarrow = (page: Page) => (page.viewportSize()?.width ?? 1280) < SESSION_DESKTOP_MIN_WIDTH

// The session.prompt payload, as the server's endpoint validates it.
const PromptBody = Schema.Struct({
  id: SessionMessage.ID.pipe(Schema.optional),
  ...PromptInput.Prompt.fields,
  metadata: SessionInbox.UserPayload.fields.metadata,
  delivery: SessionInbox.Delivery.pipe(Schema.optional),
  resume: Schema.Boolean.pipe(Schema.optional),
})

const decodePromptBody = Schema.decodeUnknownSync(PromptBody)

type InboxRow = {
  id: string
  sessionID: string
  time: { created: number }
  type: "user"
  payload: {
    text: string
    metadata?: typeof PromptBody.Type.metadata
    files?: Extract<SessionInboxInfo, { type: "user" }>["payload"]["files"]
    agents?: Extract<SessionInboxInfo, { type: "user" }>["payload"]["agents"]
  }
  delivery: SessionInbox.Delivery
}

function storedFile(file: NonNullable<typeof PromptBody.Type.files>[number]) {
  const inline = file.uri.startsWith("data:")

  const stored: NonNullable<InboxRow["payload"]["files"]>[number] = {
    data: inline ? file.uri.slice(file.uri.indexOf(",") + 1) : "",
    mime: inline ? file.uri.slice("data:".length, file.uri.indexOf(";")) : "text/plain",
    source: inline ? { type: "inline" } : { type: "uri", uri: file.uri },
    name: file.name,
    description: file.description,
    mention: file.mention,
  }

  return stored
}

function createQueueMock(seed: string[], messages: SessionMessageInfo[] = []) {
  const rows: InboxRow[] = seed.map((text, index) => ({
    id: `inb_seed_${index + 1}`,
    sessionID,
    time: { created: 1700000000000 + index },
    type: "user",
    payload: { text },
    delivery: "queue",
  }))

  const events: OpenCodeEvent[] = []
  const prompts: (typeof PromptBody.Type)[] = []
  const edits: (typeof PromptBody.Type)[] = []
  const compactions: SessionInboxInfo[] = []
  const changes: { inboxID: string; action: "cancel" | "steer" | "queue" }[] = []
  const log: string[] = []
  // Live background shell commands (`GET /api/shell`).
  const shells: ShellInfo[] = []
  let sequence = 0

  const emit = <Type extends OpenCodeEvent["type"]>(
    type: Type,
    data: Extract<OpenCodeEvent, { type: Type }>["data"],
  ) => {
    sequence += 1
    // SAFETY: `type` selects `data` from the same OpenCodeEvent member, so the pair is that member.
    events.push({
      id: `evt_queue_${sequence}`,
      type,
      created: Date.now(),
      durable: { aggregateID: sessionID, seq: sequence, version: type === "session.tool.success" ? 2 : 1 },
      data,
    } as OpenCodeEvent)
  }

  return {
    rows,
    compactions,
    prompts,
    edits,
    changes,
    log,
    messages,
    shells,
    emit,
    events: () => events.splice(0),
    onPrompt: (input: Parameters<NonNullable<MockServerConfig["onPrompt"]>>[0]) => {
      const body = decodePromptBody(input.body)
      prompts.push(body)
      log.push(`prompt:${body.delivery ?? "steer"}`)

      const row: InboxRow = {
        id: body.id ?? `inb_mock_${sequence}`,
        sessionID: input.sessionID,
        time: { created: Date.now() },
        type: "user",
        payload: { text: body.text },
        delivery: body.delivery ?? "steer",
      }

      if (body.metadata !== undefined) row.payload.metadata = body.metadata

      // Store attachments the way the server materializes them, so re-admissions round-trip.
      if (body.files !== undefined) row.payload.files = body.files.map(storedFile)

      if (body.agents !== undefined)
        row.payload.agents = body.agents.map((agent) => ({ name: agent.name, mention: agent.mention }))
      rows.push(row)
      emit("session.inbox.enqueued", {
        sessionID: input.sessionID,
        inboxID: row.id,
        item: { type: "user", payload: row.payload, delivery: row.delivery },
      })
    },
    onCompact: (input: Parameters<NonNullable<MockServerConfig["onCompact"]>>[0]) => {
      log.push("compact")
      compactions.push({
        id: Schema.decodeUnknownSync(SessionMessage.ID)(input.body.id),
        sessionID: input.sessionID,
        time: { created: Date.now() },
        type: "compaction",
        payload: {},
        delivery: "steer",
      })
    },
    onBackground: () => {
      log.push("background")
    },
    onInboxEdit: ({ sessionID, inboxID, body }: Parameters<NonNullable<MockServerConfig["onInboxEdit"]>>[0]) => {
      const row = rows.find((entry) => entry.id === inboxID && entry.delivery === "queue")

      if (!row) return false
      const edit = decodePromptBody(body)
      edits.push(edit)
      row.payload = {
        text: edit.text,
        files: edit.files?.map(storedFile),
        metadata: edit.metadata,
        agents: edit.agents?.map((agent) => ({ name: agent.name, mention: agent.mention })),
      }
      row.delivery = edit.delivery ?? "queue"
      emit("session.inbox.edited", { sessionID, inboxID, payload: row.payload, delivery: edit.delivery })
    },
    onInboxChange: (input: { sessionID: string; inboxID: string; action: "cancel" | "steer" | "queue" }) => {
      changes.push({ inboxID: input.inboxID, action: input.action })
      log.push(`${input.action}:${input.inboxID}`)
      const index = rows.findIndex((row) => row.id === input.inboxID)
      const row = rows[index]

      if (!row) return false

      if (input.action === "cancel") {
        rows.splice(index, 1)
        emit("session.inbox.cancelled", { sessionID: input.sessionID, inboxID: input.inboxID })

        return
      }

      row.delivery = input.action
      emit("session.inbox.delivery.changed", {
        sessionID: input.sessionID,
        inboxID: input.inboxID,
        delivery: input.action,
      })
    },
  }
}

async function openQueue(
  page: Page,
  mock: ReturnType<typeof createQueueMock>,
  followUpBehavior?: "queue" | "steer",
  revert?: string,
  status: "idle" | "running" = "running",
  model = { id: "queue-model", name: "Queue Model" },
  config: Pick<WorkspaceInput, "beforeAgentsResponse" | "sessionStatus" | "seed" | "onRpc"> = {},
) {
  const options: Parameters<typeof openSession>[1] = {
    name: "SessionQueueRegression",
    sessions: [
      {
        id: sessionID,
        title: "Session queue regression",
        model: { id: model.id, providerID: "opencode" },
        revert: revert ? { messageID: revert } : undefined,
      },
    ],
    provider: provider(model),
    pageMessages: () => ({ items: mock.messages }),
    sessionStatus: () => ({ [sessionID]: { type: status } }),
    inbox: () => [...mock.rows.map((row) => ({ ...row, payload: { ...row.payload } })), ...mock.compactions],
    onPrompt: mock.onPrompt,
    onCompact: mock.onCompact,
    onInboxChange: mock.onInboxChange,
    onInboxEdit: mock.onInboxEdit,
    onBackground: mock.onBackground,
    shellCommands: () => mock.shells,
    events: mock.events,
    ...config,
  }

  if (followUpBehavior) options.seed = { ...options.seed, settings: { general: { followUpBehavior } } }
  const { push } = await openSession(page, options)
  const composer = page.locator('[data-component="composer"]')
  const editForm = page.locator('[data-component="session-queue-edit-form"]')

  return {
    composer,
    editForm,
    editInput: editForm.getByRole("textbox"),
    input: composer.locator('[data-component="composer-editor"]'),
    rows: page.locator('[data-component="session-queue-row"]'),
    push,
  }
}

async function runSlash(page: Page, input: Awaited<ReturnType<typeof openQueue>>["input"], name: string) {
  await input.pressSequentially(`/${name}`)
  await expect(page.locator('[data-component="composer-suggestions"] [data-suggestion-id][data-active]')).toContainText(
    `/${name}`,
  )
  await input.press("Enter")
}

function userRow(page: Page, messageID: string) {
  return page.locator(
    `[data-timeline-virtual-content] [data-timeline-row="UserMessage"][data-message-id="${messageID}"]`,
  )
}

for (const [locale, description] of [
  ["en", "The Loginom package changed, closed, or could not be verified before delivery."],
  ["ru", "Пакет Loginom сменился, закрылся или его не удалось проверить перед отправкой."],
] as const) {
  test(`explains a Loginom package rejection in ${locale} and keeps the next queued prompt`, async ({ page }) => {
    const mock = createQueueMock(["Inspect the sales node", "Next plain prompt"])
    const view = await openQueue(page, mock, "queue", undefined, "running", undefined, { seed: { locale } })

    await expect(view.rows).toHaveCount(2)

    const [rejected] = mock.rows.splice(0, 1)

    mock.emit("session.inbox.cancelled", { sessionID, inboxID: rejected.id, reason: "loginom.package-changed" })

    await expect(page.getByText(description, { exact: true })).toBeVisible()
    await expect(view.rows.locator('[data-action="session-queue-edit"]')).toHaveText(["Next plain prompt"])
    await expect(page.getByText("Inspect the sales node", { exact: true })).toHaveCount(0)
  })
}

test("an unidentified model limit parks queued prompts until it clears", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  const now = new Date("2026-11-27T02:00:00Z")
  const retryAfterMs = 60_000
  await page.clock.install({ time: now })
  const mock = createQueueMock(["Send this after the limit"])
  const otherSession = "ses_queue_limit_background"
  const model = { id: "queue-model", providerID: "opencode" }

  const view = await openSession(page, {
    name: "Queue model limit",
    sessions: [
      { id: sessionID, title: "Queued follow-up", model },
      { id: otherSession, title: "Background conversation", model },
    ],
    provider: provider({ id: model.id, name: "Queue Model" }),
    sessionStatus: () => ({ [sessionID]: { type: "idle" } }),
    inbox: () => mock.rows,
    onInboxChange: mock.onInboxChange,
    events: mock.events,
  })

  const send = page
    .getByRole("button", { name: "Send", exact: true })
    .and(page.locator('[data-action="session-queue-steer"]'))

  const main = page.locator('[data-action="composer-submit"]')
  await view.editor.fill("Draft to send later")
  await expect(main).toBeEnabled()
  await expect(send).toBeEnabled()

  await view.push([
    {
      id: "evt_queue_unknown_limit",
      type: "session.step.failed",
      created: now.getTime(),
      location: { directory: view.directory },
      durable: { aggregateID: otherSession, seq: 1, version: 1 },
      data: {
        sessionID: otherSession,
        assistantMessageID: "msg_queue_unknown_limit",
        error: { type: "provider.free-limit", message: "Daily limit reached", status: 429, retryAfterMs },
      },
    },
  ])
  const warning = page.getByRole("status").filter({ hasText: "Model unknown, checking this connection" })
  await expect(warning).toBeVisible()
  await expect(main).toBeDisabled()
  await expect(send).toBeDisabled()
  await send.hover()
  await expect(page.getByRole("tooltip")).toHaveText(await warning.innerText())
  await page.screenshot({ path: testInfo.outputPath("queue-limit-desktop.png") })
  await send.click({ force: true })
  await expect(send).toBeVisible()
  expect(mock.changes).toEqual([])

  await page.mouse.move(0, 0)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(send).toBeDisabled()
  await page.screenshot({ path: testInfo.outputPath("queue-limit-390.png") })
  await page.clock.fastForward(retryAfterMs)
  await expect(warning).toHaveCount(0)
  await expect(send).toBeEnabled()
  await send.click()
  await expect.poll(() => mock.changes).toEqual([{ inboxID: "inb_seed_1", action: "steer" }])
})

for (const width of [1280, 390]) {
  test(`after-turn queue shows FIFO history and parks on Stop at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 })
    await page.emulateMedia({ reducedMotion: "reduce" })

    const mock = createQueueMock(
      [],
      [{ id: "msg_start_queue", type: "user", text: "Проверь настройки проекта", time: { created: 1700000000000 } }],
    )

    let status = "running"

    const view = await openQueue(page, mock, undefined, undefined, "running", undefined, {
      seed: { locale: "ru" },
      sessionStatus: () => ({ [sessionID]: { type: status } }),
    })

    const panel = page.getByRole("region", { name: "Очередь поправок" })
    const rows = panel.locator('[data-action="session-queue-edit"]')
    const queued = ["Первая поправка", "Вторая поправка", "Третья поправка"]
    const steer = view.composer.getByRole("button", { name: "Поправка сейчас", exact: true })
    const queue = view.composer.getByRole("button", { name: "В очередь: после хода", exact: true })

    for (const [index, text] of queued.entries()) {
      await view.input.fill(text)
      await expect(steer).toBeVisible()
      await queue.click()
      await expect(rows).toHaveText(queued.slice(0, index + 1))
      await expect(view.input).toHaveText("")
    }

    await expect
      .poll(() => mock.prompts.map(({ text, delivery }) => [text, delivery]))
      .toEqual(queued.map((text) => [text, "queue"]))

    await view.input.fill("Черновик следующей поправки")
    await page.mouse.move(0, 0)
    await expect(steer).toBeInViewport()
    await expect(queue).toBeInViewport()
    await expect(panel).toBeInViewport()
    await expect(rows.nth(2)).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: testInfo.outputPath(`queue-${width}.png`), animations: "disabled" })
    await view.input.press("ControlOrMeta+A")
    await view.input.press("Backspace")

    const interrupted = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith(`/${sessionID}/interrupt`),
    )

    await view.composer.getByRole("button", { name: "Остановить", exact: true }).click()
    await interrupted
    status = "idle"
    mock.emit("session.execution.interrupted", { sessionID, reason: "user" })
    await expect(panel.getByRole("status")).toHaveText("Отправятся после следующего хода")
    await expect(rows).toHaveText(queued)
    await expect(rows.nth(2)).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: testInfo.outputPath(`queue-stopped-${width}.png`), animations: "disabled" })

    status = "running"
    mock.emit("session.execution.started", { sessionID })
    await expect(panel.getByRole("status")).toHaveCount(0)

    for (const [index, text] of queued.entries()) {
      const [delivered] = mock.rows.splice(0, 1)
      mock.emit("session.execution.succeeded", { sessionID })
      mock.emit("session.execution.started", { sessionID })
      mock.emit("session.inbox.delivered", { sessionID, inboxID: delivered.id })
      await expect(rows).toHaveText(queued.slice(index + 1))
      await expect(userRow(page, delivered.id)).toContainText(text)
    }

    expect(mock.prompts).toHaveLength(3)
  })
}

for (const delivery of ["SSE", "no SSE"] as const) {
  test(`removing a delivered row reports the conflict and keeps the next row (${delivery})`, async ({ page }) => {
    const mock = createQueueMock(["Already sent", "Still waiting"])
    const view = await openQueue(page, mock)
    const row = view.rows.filter({ hasText: "Already sent" })
    const path = `/api/session/${sessionID}/inbox/inb_seed_1`
    const removal = await holdRoute(page, new RegExp(`${path}([?]|$)`), { method: "DELETE" })

    await row.hover()
    await row.getByRole("button", { name: "Remove", exact: true }).click()
    const request = await removal.arrived
    expect(new URL(request.url()).searchParams.has("strict")).toBe(false)

    const [delivered] = mock.rows.splice(0, 1)
    mock.messages.push({ id: delivered.id, type: "user", text: delivered.payload.text, time: { created: Date.now() } })

    if (delivery === "SSE") {
      mock.emit("session.inbox.delivered", { sessionID, inboxID: delivered.id })
      const message = userRow(page, delivered.id).locator('[data-component="user-message"]')
      await expect(message).toBeVisible()
      await expect(message).not.toHaveAttribute("data-pending", "true")
    }

    const cancelled = page.waitForResponse(
      (response) => response.request().method() === "DELETE" && new URL(response.url()).pathname === path,
    )

    removal.release()
    expect((await cancelled).status()).toBe(204)
    await expect(page.getByText("This message has already been sent", { exact: true })).toBeVisible()
    await expect(view.rows.locator('[data-action="session-queue-edit"]')).toHaveText(["Still waiting"])
    await expect(userRow(page, delivered.id)).toContainText("Already sent")
  })
}

test("removing a queued row without an SSE acknowledgement does not report delivery", async ({ page }) => {
  const mock = createQueueMock(["Remove me", "Still waiting"])
  const view = await openQueue(page, { ...mock, events: () => [] })
  const row = view.rows.filter({ hasText: "Remove me" })

  const lookup = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname === `/api/session/${sessionID}/message/inb_seed_1`,
  )

  await row.hover()
  await row.getByRole("button", { name: "Remove", exact: true }).click()
  expect((await lookup).status()).toBe(404)
  await expect(view.rows.locator('[data-action="session-queue-edit"]')).toHaveText(["Still waiting"])
  await expect(userRow(page, "inb_seed_1")).toHaveCount(0)
  await expect(page.getByText("This message has already been sent", { exact: true })).toHaveCount(0)
  await expect(page.getByText("Request failed", { exact: true })).toHaveCount(0)
})

test("follow-up preference controls Enter while Mod+Enter uses the alternate delivery", async ({ page }) => {
  const mock = createQueueMock([])
  const view = await openQueue(page, mock, "queue")

  await view.input.fill("queue this follow-up")
  await expect(view.composer.locator('[data-action="composer-alternate-delivery"]')).toContainText("Steer")
  await view.input.press("Enter")
  await expect(view.rows.getByText("queue this follow-up", { exact: true })).toBeVisible()

  await view.input.fill("steer this correction")
  await view.input.press("ControlOrMeta+Enter")
  await expect.poll(() => mock.prompts.map((prompt) => prompt.delivery)).toEqual(["queue", "steer"])
  await expect(view.input).toHaveText("")
})

test("Alt+Enter queues a follow-up first without steering, regardless of the follow-up preference", async ({
  page,
}) => {
  const mock = createQueueMock(["Follow-up A", "Follow-up B"])

  const view = await openQueue(page, mock, "steer")

  await view.input.fill("Follow-up C")
  await view.input.press("Alt+Enter")
  await expect(view.rows.locator('[data-action="session-queue-edit"]')).toHaveText([
    "Follow-up C",
    "Follow-up A",
    "Follow-up B",
  ])
  await expect
    .poll(() => mock.rows.map((row) => [row.payload.text, row.delivery]))
    .toEqual([
      ["Follow-up C", "queue"],
      ["Follow-up A", "queue"],
      ["Follow-up B", "queue"],
    ])
  await expect(view.input).toHaveText("")
  expect(mock.changes.every((change) => change.action === "cancel")).toBe(true)
  await view.input.fill("Another follow-up")
  await view.composer.locator('[data-action="composer-alternate-delivery"]').hover()
  await expect(page.getByRole("tooltip")).toContainText("Queue first")
})

for (const behavior of ["queue", "steer"] as const) {
  test(`an empty Mod+Enter steers only the first queued prompt (${behavior} preference)`, async ({ page }) => {
    const mock = createQueueMock(["Follow-up A", "Follow-up B", "Follow-up C"])

    const view = await openQueue(page, mock, behavior)

    const steer = await holdRoute(page, new RegExp(`/api/session/${sessionID}/inbox/inb_seed_1(\\?|$)`), {
      method: "PATCH",
    })

    await view.input.press("Enter")
    await view.input.press("Alt+Enter")
    await expect(view.rows.locator('[data-action="session-queue-edit"]')).toHaveText([
      "Follow-up A",
      "Follow-up B",
      "Follow-up C",
    ])
    expect(mock.changes).toEqual([])

    await view.input.press("ControlOrMeta+Enter")
    await expect(view.rows.locator('[data-action="session-queue-edit"]')).toHaveText(["Follow-up B", "Follow-up C"])
    await steer.arrived
    // A second press while A is still being steered must not jump to B.
    await view.input.press("ControlOrMeta+Enter")
    steer.release()
    await expect.poll(() => mock.changes).toEqual([{ inboxID: "inb_seed_1", action: "steer" }])
    await expect(view.rows.locator('[data-action="session-queue-edit"]')).toHaveText(["Follow-up B", "Follow-up C"])
    expect(mock.prompts).toEqual([])
  })
}

for (const mode of ["parked", "shell"] as const) {
  test(`empty Mod+Enter leaves the queue alone when ${mode}`, async ({ page }) => {
    const mock = createQueueMock(["Keep queued"])

    const view = await openQueue(page, mock, "queue", undefined, mode === "parked" ? "idle" : "running")

    if (mode === "shell") {
      await view.input.pressSequentially("!")
      await expect(view.composer.locator('[data-action="composer-exit-shell"]')).toBeVisible()
    }

    await view.input.press("ControlOrMeta+Enter")
    await expect(view.rows.locator('[data-action="session-queue-edit"]')).toHaveText(["Keep queued"])
    expect(mock.changes).toEqual([])
  })
}

test("a blank Enter leaves the running session alone while Stop still interrupts it, as in the TUI", async ({
  page,
}) => {
  const mock = createQueueMock([])
  const view = await openQueue(page, mock)
  const interrupts: string[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith(`/${sessionID}/interrupt`)) interrupts.push(request.url())
  })
  const stop = view.composer.getByRole("button", { name: "Stop", exact: true })

  await expect(stop).toBeVisible()
  await view.input.click()
  await view.input.press("Enter")
  await view.input.press("ControlOrMeta+Enter")
  await view.input.pressSequentially("   ")
  await view.input.press("Enter")

  const interrupted = page.waitForRequest((request) =>
    new URL(request.url()).pathname.endsWith(`/${sessionID}/interrupt`),
  )

  await stop.click()
  await interrupted

  expect(interrupts).toHaveLength(1)
  expect(mock.prompts).toEqual([])
})

test.describe("touch keyboard", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test("the touch bar stops, queues and steers a running session while Return only adds a line", async ({ page }) => {
    const mock = createQueueMock([])
    const view = await openQueue(page, mock, "steer")
    const bar = page.locator('[data-slot="composer-touch-bar"]')
    const stop = bar.getByRole("button", { name: "Stop", exact: true })

    const interrupted = page.waitForRequest((request) =>
      new URL(request.url()).pathname.endsWith(`/${sessionID}/interrupt`),
    )

    await stop.tap()
    await interrupted

    await view.input.fill("check the logs")
    await expect(stop).toHaveCount(0)
    await view.input.press("Enter")
    await view.input.pressSequentially("then the tests")
    expect(mock.prompts).toEqual([])
    await bar.getByRole("button", { name: "Queue", exact: true }).tap()
    await expect
      .poll(() => mock.prompts.map((prompt) => [prompt.delivery, prompt.text]))
      .toEqual([["queue", "check the logs\nthen the tests"]])

    await view.input.fill("use the staging database")
    await bar.getByRole("button", { name: "Steer", exact: true }).tap()
    await expect
      .poll(() => mock.prompts.map((prompt) => [prompt.delivery, prompt.text]))
      .toEqual([
        ["queue", "check the logs\nthen the tests"],
        ["steer", "use the staging database"],
      ])
    await expect(view.input).toBeEmpty()

    await view.rows.filter({ hasText: "check the logs" }).locator('[data-action="session-queue-edit"]').tap()
    await expect(view.editInput).toHaveText(/check the logs/)
    await expect(view.editForm.getByRole("button", { name: "Save", exact: true })).toBeVisible()
    await view.editForm.getByRole("button", { name: "Cancel", exact: true }).tap()
    await expect(view.input).toBeEmpty()
    await expect(view.rows).toHaveText(/check the logs/)
  })
})

test("a steer shows as pending in the timeline as the composer clears, before the server admits it", async ({
  page,
}) => {
  // The running execution has delivered input, so a new steer waits behind its work.
  const mock = createQueueMock(
    [],
    [{ id: "msg_queue_delivered", type: "user", text: "First prompt", time: { created: 1 } }],
  )

  const view = await openQueue(page, mock, "steer")
  const commit = await holdRoute(page, (url) => url.pathname === `/api/session/${sessionID}/prompt`, { method: "POST" })

  const prompt = page.locator('[data-timeline-virtual-content] [data-timeline-row="UserMessage"]', {
    hasText: "steer while the model commits",
  })

  await expect(userRow(page, "msg_queue_delivered")).toContainText("First prompt")
  await view.input.fill("steer while the model commits")
  await view.input.press("Enter")
  await commit.arrived
  await expect(view.input).toHaveText("")
  await expect(prompt).toBeVisible()
  await expect(prompt.locator('[data-component="user-message"]')).toHaveAttribute("data-pending", "true")
  // It turns pending at once rather than fading from the delivered color it may have rendered with first.
  await expect(prompt.locator('[data-slot="user-message-text"]')).toHaveCSS("transition-duration", "0s")
  expect(mock.prompts).toEqual([])

  commit.release()
  await expect.poll(() => mock.prompts.map((item) => item.text)).toEqual(["steer while the model commits"])
  await expect(prompt).toHaveCount(1)
  await expect(prompt.locator('[data-component="user-message"]')).toHaveAttribute("data-pending", "true")
})

test("a prompt sent while the session's agents and models load shows as pending at once and sends once they load", async ({
  page,
}) => {
  const mock = createQueueMock(
    [],
    [{ id: "msg_queue_delivered", type: "user", text: "First prompt", time: { created: 1 } }],
  )

  // The Location's agents load only once released, so the composer has no agent or model to send with yet.
  const agents = Promise.withResolvers<void>()

  const view = await openQueue(page, mock, "steer", undefined, "idle", undefined, {
    beforeAgentsResponse: () => agents.promise,
  })

  const prompt = page.locator('[data-timeline-virtual-content] [data-timeline-row="UserMessage"]', {
    hasText: "read the deploy logs",
  })

  await expect(userRow(page, "msg_queue_delivered")).toContainText("First prompt")
  await view.input.fill("read the deploy logs")
  await view.input.press("Enter")
  await expect(prompt.locator('[data-component="user-message"]')).toHaveAttribute("data-pending", "true")
  await expect(view.input).toHaveText("")
  expect(mock.prompts).toEqual([])

  agents.resolve()
  await expect.poll(() => mock.prompts.map((item) => item.text)).toEqual(["read the deploy logs"])
  await expect(prompt).toHaveCount(1)
})

for (const row of [
  { case: "a missed admission echo", reconnect: false },
  { case: "an event stream reconnect", reconnect: true },
]) {
  test(`a steer stops projecting its selection after ${row.case}`, async ({ page }) => {
    const transport = await installSseTransport(page, { server: SERVER })

    const mock = createQueueMock(
      [],
      [{ id: "msg_queue_delivered", type: "user", text: "First prompt", time: { created: 1 } }],
    )

    const admit = mock.onPrompt

    // The server admits the steer, but its session.inbox.enqueued echo never reaches the client.
    mock.onPrompt = (input) => {
      admit(input)
      mock.events()
    }

    await seed(page, { settings: { general: { timelineDetail: timelinePresets[0].value } } })
    const view = await openQueue(page, mock, "steer")
    const connection = await transport.waitForConnection()
    const commit = await holdRoute(page, new RegExp(`/api/session/${sessionID}/prompt(\\?|$)`), { method: "POST" })

    const prompt = page.locator('[data-timeline-virtual-content] [data-timeline-row="UserMessage"]', {
      hasText: "use the staging database",
    })

    await expect(userRow(page, "msg_queue_delivered")).toContainText("First prompt")
    await view.input.fill("use the staging database")
    await view.input.press("Enter")
    await commit.arrived
    await expect(prompt).toBeVisible()

    if (row.reconnect) await transport.disconnect()
    commit.release()
    await expect.poll(() => mock.prompts.map((item) => item.text)).toEqual(["use the staging database"])

    if (row.reconnect) await transport.waitForConnection({ after: connection.id })
    // Another client switches the agent. Only its own notice shows: the admitted steer no longer projects one.
    mock.messages.push({
      id: "msg_queue_agent_plan",
      type: "agent-switched",
      agent: "plan",
      previous: "build",
      time: { created: Date.now() },
    })
    await transport.send({
      id: "evt_queue_agent_plan",
      type: "session.agent.selected",
      created: Date.now(),
      durable: { aggregateID: sessionID, seq: 100, version: 1 },
      data: { sessionID, agent: "plan" },
    })
    const notices = page.locator('[data-slot="session-timeline-notice"]')
    await expect(notices).toHaveText([/^Agent changed\s*Build → Plan$/])
    await expect(prompt).toHaveCount(1)
  })
}

test("a steer into an idle session leaves the finished turn finished until delivery", async ({ page }) => {
  const mock = createQueueMock(
    [],
    [
      { id: "msg_queue_finished_user", type: "user", text: "Inspect the queue.", time: { created: 1700000000000 } },
      {
        id: "msg_queue_finished_assistant",
        type: "assistant",
        agent: "build",
        model: { id: "queue-model", providerID: "opencode" },
        content: [{ type: "text", text: "The queue is fine." }],
        finish: "stop",
        time: { created: 1700000000001, completed: 1700000000002 },
      },
      { id: "msg_queue_finished_idle", type: "idle", outcome: "succeeded", time: { created: 1700000000003 } },
    ],
  )

  const view = await openQueue(page, mock, "steer", undefined, "idle")
  const finished = page.getByRole("button", { name: "Copy response" })
  await expect(finished).toHaveCount(1)

  await view.input.fill("start the next turn")
  await view.input.press("Enter")
  await expect.poll(() => mock.prompts.map((item) => item.text)).toEqual(["start the next turn"])
  await expect(
    page.locator('[data-timeline-virtual-content] [data-timeline-row="UserMessage"]', {
      hasText: "start the next turn",
    }),
  ).toBeVisible()
  // The admitted steer waits for delivery; the finished turn above it keeps its copy action and duration.
  await expect(finished).toHaveCount(1)
})

for (const count of [2, 6]) {
  test(`dragging reorders ${count} queued prompts without bouncing`, async ({ page }) => {
    const order = Array.from({ length: count }, (_, index) => `queued prompt ${index + 1}`)
    const mock = createQueueMock(order)
    mock.rows[0].payload.files = [
      { data: "aGk=", mime: "text/plain", source: { type: "uri", uri: "file:///repo/main.ts" }, name: "main.ts" },
    ]
    const view = await openQueue(page, mock)
    await expect(view.rows).toHaveCount(count)
    const texts = view.rows.locator('[data-action="session-queue-edit"]')
    const panel = page.locator('[data-component="session-queue-panel"]')
    const height = await panel.evaluate((el) => el.getBoundingClientRect().height)

    const geometry = await panel.evaluateHandle((el) => {
      const heights = [el.getBoundingClientRect().height]
      const observer = new ResizeObserver(() => heights.push(el.getBoundingClientRect().height))
      observer.observe(el)

      return { heights, stop: () => observer.disconnect() }
    })

    const admission = await holdRoute(page, new RegExp(`/api/session/${sessionID}/prompt(\\?|$)`), { method: "POST" })

    const cancellation = await holdRoute(page, new RegExp(`/api/session/${sessionID}/inbox/[^/?]+(\\?|$)`), {
      method: "DELETE",
    })

    const first = view.rows.filter({ hasText: order[0] })
    const targetIndex = Math.min(2, count - 1)
    const destination = view.rows.filter({ hasText: order[targetIndex] })
    await first.getByRole("button", { name: "Reorder queued prompt" }).hover()
    await page.mouse.down()
    const target = await destination.boundingBox()

    if (!target) throw new Error("The target queue row is not visible")
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 10 })
    await page.mouse.up()

    const reordered = [...order.slice(1, targetIndex + 1), order[0], ...order.slice(targetIndex + 1)]
    await admission.arrived
    await expect(texts).toHaveText(reordered)
    await expect(view.rows).toHaveCount(count)
    admission.release()

    // All replacements are admitted while the originals still exist. Neither copies nor extra height may leak out.
    await cancellation.arrived
    await expect(texts).toHaveText(reordered)
    await expect(view.rows).toHaveCount(count)

    const reconciliation = await holdRoute(page, new RegExp(`/api/session/${sessionID}/inbox(\\?|$)`), {
      method: "GET",
    })

    cancellation.release()
    await reconciliation.arrived
    await expect(texts).toHaveText(reordered)
    await expect(view.rows).toHaveCount(count)
    reconciliation.release()
    await expect(
      view.rows.filter({ hasText: order[1] }).getByRole("button", { name: "Remove", exact: true }),
    ).toBeEnabled()
    await expect(texts).toHaveText(reordered)
    expect(
      await geometry.evaluate((value) => {
        value.stop()

        return Math.max(...value.heights) - Math.min(...value.heights)
      }),
    ).toBeLessThanOrEqual(1)
    expect(await panel.evaluate((el) => el.getBoundingClientRect().height)).toBeCloseTo(height, 0)
    await geometry.dispose()
    expect(mock.prompts.map((prompt) => prompt.text)).toEqual(reordered)
    // A re-admitted file keeps the URI it came from instead of becoming an inline snapshot.
    expect(mock.prompts[targetIndex].files).toMatchObject([{ uri: "file:///repo/main.ts", name: "main.ts" }])
    expect(mock.changes).toEqual(order.map((_, index) => ({ inboxID: `inb_seed_${index + 1}`, action: "cancel" })))
    // The handoff must leave actions targeting the new inbox IDs, not the optimistic row keys.
    await view.rows.getByText(order[0], { exact: true }).click()
    await expect(view.editInput).toHaveText(order[0])
  })
}

test("a partially cancelled reorder reconciles the server's queue instead of restoring stale rows", async ({
  page,
}) => {
  const mock = createQueueMock(["first queued prompt", "second queued prompt"])
  const change = mock.onInboxChange
  mock.onInboxChange = (input) => {
    if (input.inboxID === "inb_seed_2") throw new Error("Cancellation failed")
    change(input)
  }

  const view = await openQueue(page, mock)
  await expect(view.rows).toHaveCount(2)
  const admission = await holdRoute(page, new RegExp(`/api/session/${sessionID}/prompt(\\?|$)`), { method: "POST" })
  const first = view.rows.filter({ hasText: "first queued prompt" })
  const second = view.rows.filter({ hasText: "second queued prompt" })
  await first.getByRole("button", { name: "Reorder queued prompt" }).hover()
  await page.mouse.down()
  const target = await second.boundingBox()

  if (!target) throw new Error("The target queue row is not visible")
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 10 })
  await page.mouse.up()
  await admission.arrived
  await expect(view.rows.locator('[data-action="session-queue-edit"]')).toHaveText([
    "second queued prompt",
    "first queued prompt",
  ])
  admission.release()

  // One original survived alongside the replacements: do not pretend the failed rewrite was rolled back.
  await expect(view.rows.locator('[data-action="session-queue-edit"]')).toHaveText([
    "second queued prompt",
    "second queued prompt",
    "first queued prompt",
  ])
  await expect(first.getByRole("button", { name: "Remove", exact: true })).toBeEnabled()
  await first.getByRole("button", { name: "Remove", exact: true }).click()
  await expect.poll(() => mock.changes.at(-1)).toEqual({ inboxID: mock.prompts[1].id, action: "cancel" })
})

test("a reorder that cannot re-admit a prompt leaves the queue unchanged", async ({ page }) => {
  const order = ["first queued prompt", "second queued prompt", "third queued prompt"]
  const mock = createQueueMock(order)
  const admit = mock.onPrompt
  // The last prompt's re-admission fails after the server admitted it, so its response is lost.
  mock.onPrompt = (input) => {
    admit(input)

    if (input.body.text === order[2]) throw new Error("Connection lost after admission")
  }

  const view = await openQueue(page, mock)
  await expect(view.rows).toHaveCount(3)

  const first = view.rows.filter({ hasText: order[0] })
  const second = view.rows.filter({ hasText: order[1] })
  await first.getByRole("button", { name: "Reorder queued prompt" }).hover()
  await page.mouse.down()
  const target = await second.boundingBox()

  if (!target) throw new Error("The target queue row is not visible")
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 10 })
  await page.mouse.up()

  // The replacements admitted before the failure are withdrawn; the originals stay in place.
  await expect.poll(() => mock.log.includes(`cancel:${mock.prompts.at(-1)?.id}`)).toBe(true)
  await expect.poll(() => mock.changes.length).toBe(mock.prompts.length)
  expect(mock.changes.every((entry) => entry.action === "cancel" && !entry.inboxID.startsWith("inb_seed_"))).toBe(true)
  await expect(view.rows.locator('[data-action="session-queue-edit"]')).toHaveText(order)
  expect(mock.rows.map((row) => row.payload.text)).toEqual(order)
  await expect(first.getByRole("button", { name: "Remove", exact: true })).toBeEnabled()
})

test("a failed queue edit keeps the original row and offers to recover the edit", async ({ page }) => {
  const order = ["first queued prompt", "second queued prompt", "third queued prompt"]
  const mock = createQueueMock(order)
  mock.onInboxEdit = () => {
    throw new Error("Failed before saving edit")
  }

  const view = await openQueue(page, mock)
  await view.rows.getByText(order[1], { exact: true }).click()
  await expect(view.editInput).toBeFocused()
  await view.editInput.press("End")
  await view.editInput.pressSequentially(", edited")
  await view.editInput.press("Enter")

  await expect(page.getByText("Request failed")).toBeVisible()
  await expect(view.rows.locator('[data-action="session-queue-edit"]')).toHaveText(order)
  await expect(view.input).toBeEmpty()
  await page.getByRole("button", { name: "Restore rejected prompt", exact: true }).click()
  await expect(view.input).toHaveText("second queued prompt, edited")
  expect(mock.prompts).toEqual([])
  expect(mock.changes).toEqual([])
})

for (const width of [1440, 1280, 390]) {
  test(`edits a queued correction in its row at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 })
    await page.emulateMedia({ reducedMotion: "reduce" })
    const original = "Проверь настройки выгрузки"
    const replacement = `${original} и добавь пример`
    const draft = "Черновик следующей поправки"
    const mock = createQueueMock(["Уточни условия фильтра", original, "Сравни число строк"])
    const view = await openQueue(page, mock, "queue", undefined, "running", undefined, { seed: { locale: "ru" } })
    const row = view.rows.nth(1)
    const edit = row.getByRole("button", { name: original, exact: true })
    const editor = row.getByRole("textbox", { name: "Изменить поправку", exact: true })
    const save = row.getByRole("button", { name: "Сохранить", exact: true })
    const cancel = row.getByRole("button", { name: "Отмена", exact: true })

    await view.input.fill(draft)
    await edit.click()
    await expect(editor).toBeFocused()
    await expect(editor).toHaveText(original)
    await expect(view.input).toHaveText(draft)
    await expect(editor).toBeInViewport({ ratio: 1 })
    await expect(save).toBeInViewport({ ratio: 1 })
    await expect(cancel).toBeInViewport({ ratio: 1 })
    await editor.press("End")
    await editor.pressSequentially(" и добавь пример")
    await editor.press("Escape")
    await expect(edit).toBeVisible()
    await expect(view.input).toHaveText(draft)
    expect(mock.edits).toEqual([])

    await edit.click()
    await expect(editor).toBeFocused()
    await editor.press("End")
    await editor.pressSequentially(" и добавь пример")
    await expect(editor).toHaveText(replacement)

    if (width !== 1440)
      await page.screenshot({ path: testInfo.outputPath(`queue-edit-${width}.png`), animations: "disabled" })

    if (width === 1280) await save.click()
    else await editor.press("Enter")

    await expect(view.rows.locator('[data-action="session-queue-edit"]')).toHaveText([
      "Уточни условия фильтра",
      replacement,
      "Сравни число строк",
    ])
    await expect(view.input).toHaveText(draft)
    await expect
      .poll(() => mock.rows.map(({ id, payload }) => [id, payload.text]))
      .toEqual([
        ["inb_seed_1", "Уточни условия фильтра"],
        ["inb_seed_2", replacement],
        ["inb_seed_3", "Сравни число строк"],
      ])
    expect(mock.prompts).toEqual([])
    expect(mock.changes).toEqual([])
  })
}

test("an open queue updates in place when another client edits a queued prompt", async ({ page, browser, baseURL }) => {
  const mock = createQueueMock(["First prompt", "Check the logs", "Last prompt"])
  const clients = { ...mock, events: () => [] }
  const other = await browser.newContext({ baseURL })

  try {
    const observer = await openQueue(await other.newPage(), clients)
    const editor = await openQueue(page, clients)
    const rows = observer.rows.locator('[data-action="session-queue-edit"]')
    await expect(rows).toHaveText(["First prompt", "Check the logs", "Last prompt"])

    await editor.rows.getByText("Check the logs", { exact: true }).click()
    await expect(editor.editInput).toBeFocused()
    await editor.editInput.press("End")
    await editor.editInput.pressSequentially(" before retrying")

    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        new URL(response.url()).pathname === `/api/session/${sessionID}/inbox/inb_seed_2`,
    )

    await editor.editInput.press("Enter")
    expect((await saved).status()).toBe(204)
    await expect(rows).toHaveText(["First prompt", "Check the logs", "Last prompt"])

    await observer.push(mock.events())
    await expect(rows).toHaveText(["First prompt", "Check the logs before retrying", "Last prompt"])
  } finally {
    await other.close()
  }
})

function nodeQueue() {
  const node = nodeFixture.node
  const subject = `Loginom node ${JSON.stringify({ ...node, intent: "ask" })}`

  const comment = {
    type: "note",
    origin: "loginom-gui",
    label: node.name,
    subtitle: node.package,
    icon: "branch",
    subject,
    data: JSON.stringify({ source: { serverID: SERVER, sessionID }, node, intent: "ask" }),
    comment: "",
  }

  const reference = `The user referenced ${subject}.`
  const mock = createQueueMock([reference, "Next queued prompt"])

  mock.rows[0].payload.metadata = { displayText: "", comments: [comment] }

  return { mock, node, reference, comment }
}

for (const delivery of ["queue", "steer", "remove chip"] as const) {
  test(`editing a chip-only queued prompt can ${delivery}`, async ({ page }) => {
    const { mock, node, reference, comment } = nodeQueue()
    const delivered: InboxRow[] = []

    if (delivery === "steer") {
      const save = mock.onInboxEdit
      mock.onInboxEdit = (input) => {
        if (save(input) === false) return false
        // The runner can consume the edited row before the browser receives the HTTP response.
        const [row] = mock.rows.splice(0, 1)
        delivered.push(row)
        mock.emit("session.inbox.delivered", { sessionID: input.sessionID, inboxID: row.id })
      }
    }

    let path = "/Other.lgp"
    let checks = 0

    const view = await openQueue(page, mock, "queue", undefined, "running", undefined, {
      seed: { locale: "en" },
      onRpc(request) {
        if (request.rpcID !== "loginom.package-state" || request.method !== "snapshot") return

        if (request.sessionID === undefined) return { unavailable: true }

        expect(request.sessionID).toBe(sessionID)
        expect(request.body).toEqual({ input: { sessionID } })
        checks++

        return { output: { open: true, path, staleForSeconds: null } }
      },
    })

    const chip = page.getByRole("group", { name: `${node.name} · ${node.package}`, exact: true })

    await expect(view.rows).toHaveCount(2)
    await view.input.fill("my existing draft")
    await view.input.press("ControlOrMeta+ArrowUp")
    await expect(chip).toBeVisible()
    await expect(view.editInput).toHaveText("")

    if (delivery === "remove chip") await chip.getByRole("button", { name: "Remove node", exact: true }).click()

    const edit = "Explain the calculation."
    const submit = delivery === "steer" ? "ControlOrMeta+Enter" : "Enter"

    await view.editInput.fill(edit)

    if (delivery !== "remove chip") {
      await view.editInput.press(submit)
      await expect(
        page.getByText("This conversation is linked to a different Loginom package. Remove the node to send."),
      ).toBeVisible()
      await expect(view.editInput).toHaveText(edit)
      await expect(chip).toBeVisible()
      await expect(view.rows).toHaveCount(2)
      expect(checks).toBe(1)
      expect(mock.prompts).toEqual([])
      expect(mock.edits).toEqual([])
      expect(mock.changes).toEqual([])
      expect(mock.rows[0]).toMatchObject({ id: "inb_seed_1", payload: { text: reference } })
      path = node.path
    }

    await view.editInput.press(submit)
    await expect(view.input).toHaveText("my existing draft")
    await expect(chip).toHaveCount(0)

    const replacement = {
      text: delivery === "remove chip" ? edit : [edit, reference].join("\n"),
      metadata: { displayText: edit, comments: delivery === "remove chip" ? [] : [comment] },
    }

    const next = { id: "inb_seed_2", delivery: "queue", payload: { text: "Next queued prompt" } }

    if (delivery === "steer") {
      await expect.poll(() => mock.rows).toMatchObject([next])
      expect(delivered).toMatchObject([{ id: "inb_seed_1", delivery: "steer", payload: replacement }])
      await expect(page.getByText("This message has already been sent or removed from the queue")).toHaveCount(0)
    } else {
      await expect
        .poll(() => mock.rows)
        .toMatchObject([{ id: "inb_seed_1", delivery: "queue", payload: replacement }, next])
    }

    expect(checks).toBe(delivery === "remove chip" ? 0 : 2)
    expect(mock.prompts).toEqual([])
    expect(mock.edits).toMatchObject([{ ...replacement, delivery: delivery === "steer" ? "steer" : "queue" }])
    expect(mock.changes).toEqual([])
  })
}

for (const { submission, recovery, extra } of [
  { submission: "saved edit", recovery: "the warning", extra: "plain" },
  { submission: "saved edit", recovery: "the command palette after reload", extra: "plain" },
  { submission: "first submission", recovery: "the warning", extra: "plain" },
  { submission: "first submission", recovery: "the command palette after reload", extra: "plain" },
  { submission: "first submission with another chip in the draft", recovery: "the warning", extra: "chip" },
  { submission: "first submission with a commented quote", recovery: "the command palette after reload", extra: "quote" },
  { submission: "saved edit with an unmentioned file", recovery: "the warning", extra: "file" },
] as const) {
  test(`a late package rejection restores the ${submission} from ${recovery}`, async ({ page }, testInfo) => {
    const { node, source } = nodeFixture
    const editing = submission === "saved edit" || extra === "file"

    const mock = editing
      ? nodeQueue().mock
      : createQueueMock([], [{ id: source.messageID, type: "user", text: "Check sales", time: { created: 1 } }])

    const file = { uri: "file:///repo/notes.md", name: "notes.md", description: "Sales notes" }

    if (extra === "file") {
      mock.rows[0].payload.files = [
        {
          data: "bm90ZXM=",
          mime: "text/plain",
          source: { type: "uri", uri: file.uri },
          name: file.name,
          description: file.description,
        },
      ]
    }

    const view = await openQueue(page, mock, "queue", undefined, "running", undefined, {
      seed: { locale: "en", storage: { "opencode.e2e.loginom-node": "1" } },
      onRpc(request) {
        if (request.rpcID !== "loginom.package-state" || request.method !== "snapshot" || request.sessionID !== sessionID)
          return

        return { output: { open: true, path: node.path, staleForSeconds: null } }
      },
    })

    const chip = page.getByRole("group", { name: `${node.name} · ${node.package}`, exact: true })
    const independent = "My independent draft"
    const question = "Explain the calculation"
    const next = "Next queued prompt"
    const warning = page.getByText("The Loginom package changed, closed, or could not be verified before delivery.")
    const rows = view.rows.locator('[data-action="session-queue-edit"]')

    const narrow = isNarrow(page)
    const openPackage = async () => {
      const titlebar = page.locator('[data-slot="titlebar-v2"]')
      if (narrow) await titlebar.getByRole("button", { name: "Tabs", exact: true }).click()

      const tabs = narrow ? page.getByRole("dialog", { name: "Tabs", exact: true }) : titlebar
      await tabs.getByRole("button", { name: "Тестовый пакет", exact: true }).click()
    }

    const quote = { type: "quote", text: "Check sales", comment: "Use the quarter totals" }

    if (editing) {
      await expect(view.rows).toHaveCount(2)
      await view.input.fill(independent)
      await view.input.press("ControlOrMeta+ArrowUp")
    } else {
      await openPackage()
      await page.getByRole("button", { name: "Спросить агента", exact: true }).click()
    }

    await expect(chip).toBeVisible()

    if (extra === "quote") {
      const sourceText = userRow(page, source.messageID).getByText(quote.text, { exact: true })
      await expect(sourceText).toBeVisible()
      await sourceText.evaluate((element) => {
        const range = document.createRange()
        range.selectNodeContents(element)
        const selection = window.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
      })
      await page.getByRole("toolbar", { name: "Quote selection" }).getByRole("button", { name: "Quote", exact: true }).click()
      const comment = page.locator('[data-component="composer-quote-comment"]').getByRole("textbox")
      await expect(comment).toBeFocused()
      await comment.fill(quote.comment)
      await comment.press("Enter")
      await expect(comment).toHaveCount(0)
    }

    const target = editing ? view.editInput : view.input
    await target.fill(question)
    await target.press("Enter")

    if (!editing) {
      await expect(rows).toHaveText([question])
      await expect(view.input).toHaveText("")
      await expect(chip).toHaveCount(0)
      await view.input.fill(next)
      await view.input.press("Enter")
      await expect(view.input).toHaveText("")
      await view.input.fill(independent)
    }

    await expect(rows).toHaveText([question, next])
    await expect(view.input).toHaveText(independent)
    await expect.poll(() => mock.rows).toHaveLength(2)
    const operations = editing ? mock.edits : mock.prompts
    const ask = { origin: "loginom-gui", data: expect.stringContaining('"intent":"ask"') }
    const edit = { origin: "loginom-gui", data: expect.stringContaining('"intent":"edit"') }
    expect(operations[0]).toMatchObject({
      delivery: "queue",
      metadata: {
        displayText: question,
        comments: extra === "quote" ? [ask, quote] : [ask],
      },
    })

    if (extra === "file") expect(mock.edits[0].files).toEqual([file])

    const addIndependentChip = async () => {
      await openPackage()
      await page.getByRole("button", { name: "Изменить узел с агентом", exact: true }).click()
      await expect(chip).toHaveCount(1)
    }

    // The warning can cover the package controls on a narrow screen.
    if (extra === "chip" && narrow) await addIndependentChip()

    const [rejected] = mock.rows.splice(0, 1)

    mock.emit("session.inbox.cancelled", { sessionID, inboxID: rejected.id, reason: "loginom.package-changed" })
    await expect(warning).toBeVisible()
    await expect(rows).toHaveText([next])
    await expect(userRow(page, rejected.id)).toHaveCount(0)
    await expect(view.input).toHaveText(independent)
    await expect(chip).toHaveCount(extra === "chip" && narrow ? 1 : 0)

    if (extra === "chip" && !narrow) await addIndependentChip()

    if (recovery === "the warning") {
      const restore = page.getByRole("button", { name: "Restore rejected prompt", exact: true })
      await expect(restore).toBeVisible()
      await restore.click()
    } else {
      await page.reload()
      await expect(view.input).toBeEditable()
      await expect(view.input).toHaveText(independent)
      await page.keyboard.press("ControlOrMeta+Shift+P")
      const palette = page.getByRole("dialog")
      await palette.getByRole("combobox").fill("Restore rejected prompt")
      const restore = palette.getByRole("option", { name: /Restore rejected prompt/ })
      await expect(restore).toBeVisible()
      await restore.click()
    }

    await expect(view.input).toHaveText(`${independent} ${question}`)
    await expect(chip).toHaveCount(extra === "chip" ? 2 : 1)

    if (extra === "file") {
      await expect(view.composer.locator('[data-slot="composer-context-file"]')).toContainText(file.name)
    }

    if (extra === "quote") {
      const restored = view.composer.locator('[data-component="attachment-card"]').filter({ hasText: quote.comment })

      await expect(restored).toBeVisible()
      await restored.click()
      const comment = page.locator('[data-component="composer-quote-comment"]').getByRole("textbox")

      await expect(comment).toHaveValue(quote.comment)
      await expect
        .poll(() =>
          page.evaluate(() =>
            [...(CSS.highlights.get("timeline-quote-source") ?? [])].map((range) => range.toString()),
          ),
        )
        .toEqual([quote.text])
      await comment.press("Escape")
    }

    await expect(rows).toHaveText([next])
    expect(mock.prompts).toHaveLength(editing ? 0 : 2)
    expect(mock.changes).toEqual([])
    await page.screenshot({ path: testInfo.outputPath("late-package-rejection-restored.png") })

    if (!editing || extra === "file") {
      const comments = extra === "chip" ? [edit, ask] : operations[0].metadata?.comments
      const count = mock.prompts.length

      await view.input.press("Enter")
      await expect.poll(() => mock.prompts.slice(count)).toMatchObject([
        {
          delivery: "queue",
          metadata: { displayText: [independent, question].join("\n\n"), comments },
          files: extra === "file" ? [file] : [],
        },
      ])
    }
  })
}

for (const race of ["delivery event", "save conflict"] as const) {
  test(`a queue edit lost to a ${race} stays separate from the next message`, async ({ page }) => {
    const mock = createQueueMock(["first queued prompt", "second queued prompt"])
    const view = await openQueue(page, mock, "queue")
    const draft = "my in-progress draft"

    await view.input.fill(draft)
    await view.rows.getByText("second queued prompt", { exact: true }).click()
    await expect(view.editInput).toHaveText("second queued prompt")
    await expect(view.editInput).toBeFocused()
    await view.editInput.press("End")
    await view.editInput.pressSequentially(", edited")

    const [delivered] = mock.rows.splice(1, 1)

    if (race === "delivery event") mock.emit("session.inbox.delivered", { sessionID, inboxID: delivered.id })
    else await view.editInput.press("Enter")

    await expect(page.getByText("This message has already been sent or removed from the queue")).toBeVisible()
    await expect(view.input).toHaveText(draft)
    await view.input.press("Enter")
    await expect.poll(() => mock.prompts.map(({ text }) => text)).toEqual([draft])
    await expect(view.input).toBeEmpty()
    await page.getByRole("button", { name: "Restore rejected prompt", exact: true }).click()
    await expect(view.input).toHaveText("second queued prompt, edited")
  })
}

const queueHoldPath = new RegExp(`/api/experimental/session/${sessionID}/inbox/hold([?]|$)`)

for (const outcome of [
  "still queued",
  "already delivered",
  "delivered by an event",
  "queued after the turn ends",
] as const) {
  test(`opening a queue editor waits for the server when the row is ${outcome}`, async ({ page }) => {
    const original = "check the result"
    const draft = "my in-progress draft"
    const mock = createQueueMock([original, "next queued prompt"])
    const view = await openQueue(page, mock)
    await page.route(queueHoldPath, async (route) => {
      const { active, inboxID } = route.request().postDataJSON()

      if (outcome === "already delivered" && active && inboxID && !mock.rows.some((row) => row.id === inboxID)) {
        const conflict = new MockInboxConflict({ resource: inboxID, message: "Inbox item is no longer pending" })

        return route.fulfill({
          status: 409,
          json: Schema.encodeSync(MockInboxConflict)(conflict),
        })
      }

      return route.fulfill({ status: 204 })
    })

    const hold = await holdRoute(page, queueHoldPath, { method: "POST" })

    await view.input.fill(draft)
    await view.rows.getByText(original, { exact: true }).click()
    const request = await hold.arrived

    await expect(view.editInput).toHaveCount(0)
    await expect(view.input).toHaveText(draft)
    expect(request.postDataJSON()).toMatchObject({ active: true, inboxID: "inb_seed_1" })

    // Let delivery win without notifying the browser, so only the server can reject this stale row.
    if (outcome === "already delivered") mock.rows.shift()

    // The browser may observe delivery before it receives an already accepted hold response.
    if (outcome === "delivered by an event") {
      const [delivered] = mock.rows.splice(0, 1)

      mock.emit("session.inbox.delivered", { sessionID, inboxID: delivered.id })
      await expect(view.rows.locator('[data-action="session-queue-edit"]')).toHaveText(["next queued prompt"])
    }

    if (outcome === "queued after the turn ends") {
      const firstAction = view.rows.first().locator('[data-action="session-queue-steer"]')

      await expect(firstAction).toHaveText("Steer")
      mock.emit("session.execution.succeeded", { sessionID })
      await expect(firstAction).toHaveText("Send")
    }

    await expect(view.editInput).toHaveCount(0)
    hold.release()

    if (outcome === "already delivered") {
      await expect(page.getByText("This message has already been sent or removed from the queue")).toBeVisible()
      await expect(view.rows.locator('[data-action="session-queue-edit"]')).toHaveText(["next queued prompt"])
      await expect(view.editInput).toHaveCount(0)
    } else if (outcome === "delivered by an event") {
      const { token } = request.postDataJSON()

      await expect.poll(() => hold.requests.map((entry) => entry.postDataJSON())).toEqual([
        { active: true, token, inboxID: "inb_seed_1" },
        { active: false, token },
      ])
      await expect(view.editInput).toHaveCount(0)
    } else {
      await expect(view.editInput).toBeFocused()
      await expect(view.editInput).toHaveText(original)
    }

    await expect(view.input).toHaveText(draft)
  })
}

for (const entry of ["shortcut", "row button"] as const) {
  test(`Escape cancels a queue editor opening from the ${entry} without stopping the turn`, async ({ page }) => {
    const original = "check the result"
    const draft = "my in-progress draft"
    const mock = createQueueMock([original, "next queued prompt"])
    const view = await openQueue(page, mock)
    const hold = await holdRoute(page, queueHoldPath, { method: "POST" })
    const row = view.rows.getByRole("button", { name: original, exact: true })
    const interrupts: string[] = []

    page.on("request", (request) => {
      if (new URL(request.url()).pathname.endsWith(`/${sessionID}/interrupt`)) interrupts.push(request.url())
    })

    await view.input.fill(draft)
    if (entry === "shortcut") await view.input.press("ControlOrMeta+ArrowUp")
    else await row.click()
    const request = await hold.arrived
    const token = request.postDataJSON().token

    await expect(view.editInput).toHaveCount(0)
    await (entry === "shortcut" ? view.input : row).press("Escape")
    const acknowledged = page.waitForResponse((response) => response.request() === request)

    hold.release()
    expect((await acknowledged).status()).toBe(204)

    expect(interrupts).toEqual([])
    await expect.poll(() => hold.requests.map((request) => request.postDataJSON())).toEqual([
      { active: true, token, inboxID: "inb_seed_1" },
      { active: false, token },
    ])
    await expect(view.editInput).toHaveCount(0)
    await expect(view.input).toHaveText(draft)
    await expect(view.rows.first().locator('[data-action="session-queue-steer"]')).toHaveText("Steer")
  })
}

test("Escape cancels opening the second queue editor and keeps the first edit", async ({ page }) => {
  const first = "first queued prompt"
  const second = "second queued prompt"
  const edited = "my unsaved edit of the first prompt"
  const draft = "my in-progress draft"
  const mock = createQueueMock([first, second])
  const view = await openQueue(page, mock)
  const firstEditor = view.rows.nth(0).getByRole("textbox")
  const secondButton = view.rows.getByRole("button", { name: second, exact: true })

  await view.input.fill(draft)
  await view.rows.getByRole("button", { name: first, exact: true }).click()
  await expect(firstEditor).toBeFocused()
  await firstEditor.fill(edited)

  const hold = await holdRoute(page, queueHoldPath, { method: "POST" })

  await secondButton.click()
  const request = await hold.arrived
  const { token } = request.postDataJSON()

  expect(request.postDataJSON()).toEqual({ active: true, token, inboxID: "inb_seed_2" })
  await secondButton.press("Escape")
  const acknowledged = page.waitForResponse((response) => response.request() === request)

  hold.release()
  expect((await acknowledged).status()).toBe(204)

  await expect(firstEditor).toHaveText(edited)
  await expect(secondButton).toBeVisible()
  await expect(view.input).toHaveText(draft)

  const save = await holdRoute(page, new RegExp(`/api/session/${sessionID}/inbox/inb_seed_1([?]|$)`), { method: "PUT" })

  await firstEditor.press("Enter")
  await save.arrived
  expect(hold.requests.map((request) => request.postDataJSON())).toEqual([
    { active: true, token, inboxID: "inb_seed_2" },
  ])
  save.release()

  await expect.poll(() => mock.edits.map(({ text }) => text)).toEqual([edited])
  await expect(view.rows.locator('[data-action="session-queue-edit"]')).toHaveText([edited, second])
  await expect.poll(() => hold.requests.map((request) => request.postDataJSON())).toEqual([
    { active: true, token, inboxID: "inb_seed_2" },
    { active: false, token },
  ])
})

test("Enter during a queue editor opening preserves the draft and waits for acknowledgement", async ({ page }) => {
  const original = "check the result"
  const draft = "my in-progress draft"
  const mock = createQueueMock([original, "next queued prompt"])
  const view = await openQueue(page, mock, "queue")
  const hold = await holdRoute(page, queueHoldPath, { method: "POST" })

  await view.input.fill(draft)
  await view.input.press("ControlOrMeta+ArrowUp")
  await hold.arrived
  await view.input.press("Enter")
  await view.input.press("ControlOrMeta+Enter")

  await expect(view.input).toHaveText(draft)
  await expect(view.editInput).toHaveCount(0)
  hold.release()

  await expect(view.editInput).toBeFocused()
  await expect(view.editInput).toHaveText(original)
  await expect(view.input).toHaveText(draft)
  expect(mock.prompts).toEqual([])
  expect(mock.edits).toEqual([])
})

for (const key of ["Enter", "Escape"] as const) {
  test(`a finished turn waits for ${key} in the queue editor`, async ({ page }) => {
    const original = "check the result"
    const mock = createQueueMock([original, "next queued prompt"])
    let active = true
    let held = false
    const delivered: string[] = []

    const finish = () => {
      if (active || held) return
      const row = mock.rows.shift()

      if (!row) return
      delivered.push(row.payload.text)
      mock.emit("session.inbox.delivered", { sessionID, inboxID: row.id })
    }

    const view = await openQueue(page, mock)

    await page.route(`**/api/experimental/session/${sessionID}/inbox/hold`, async (route) => {
      held = route.request().postDataJSON().active === true
      await route.fulfill({ status: 204 })

      if (!held) finish()
    })

    await view.rows.getByText(original, { exact: true }).click()
    await expect(view.editInput).toBeFocused()
    await view.editInput.press("End")
    await view.editInput.pressSequentially(" again")
    active = false
    finish()

    expect(delivered).toEqual([])

    const save = key === "Enter"
      ? await holdRoute(page, new RegExp(`/api/session/${sessionID}/inbox/inb_seed_1([?]|$)`), { method: "PUT" })
      : undefined

    await view.editInput.press(key)

    if (save) {
      await save.arrived
      expect(delivered).toEqual([])
      save.release()
    }

    await expect.poll(() => delivered).toEqual([key === "Enter" ? `${original} again` : original])
    await expect(view.rows.locator('[data-action="session-queue-edit"]')).toHaveText(["next queued prompt"])
  })
}

for (const change of ["reorder", "edit"] as const) {
  test(`a staged revert refuses a queue ${change}, whose admission would commit it`, async ({ page }) => {
    const order = ["first queued prompt", "second queued prompt"]

    const mock = createQueueMock(order, [
      { id: "msg_queue_delivered", type: "user", text: "First prompt", time: { created: 1 } },
    ])

    const view = await openQueue(page, mock, undefined, "msg_queue_delivered")
    await expect(view.rows).toHaveCount(2)

    if (change === "reorder") {
      await view.rows.filter({ hasText: order[0] }).getByRole("button", { name: "Reorder queued prompt" }).hover()
      await page.mouse.down()
      const target = await view.rows.filter({ hasText: order[1] }).boundingBox()

      if (!target) throw new Error("The target queue row is not visible")
      await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 10 })
      await page.mouse.up()
    }

    if (change === "edit") await view.rows.getByText(order[1], { exact: true }).click()

    await expect(page.getByText("Redo the revert before you reorder or edit queued prompts")).toBeVisible()
    await expect(view.rows.locator('[data-action="session-queue-edit"]')).toHaveText(order)
    await expect(view.input).toHaveText("")
    expect(mock.prompts).toEqual([])
    expect(mock.changes).toEqual([])
  })
}

for (const key of ["Enter", "ControlOrMeta+Enter"] as const) {
  test(`saving with ${key} keeps the edit queued and stays interactive while the server answers`, async ({ page }) => {
    const mock = createQueueMock(["first queued prompt", "second queued prompt"])
    mock.rows[1].payload.files = [
      {
        data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==",
        mime: "image/png",
        source: { type: "inline" },
        name: "shot.png",
      },
    ]
    const view = await openQueue(page, mock)

    const save = await holdRoute(page, new RegExp(`/api/session/${sessionID}/inbox/[^/?]+(\\?|$)`), {
      method: "PUT",
    })

    const texts = view.rows.locator('[data-action="session-queue-edit"]')

    await view.rows.getByText("second queued prompt", { exact: true }).click()
    await expect(view.editInput).toHaveText("second queued prompt")
    await expect(view.editForm.getByRole("img", { name: "shot.png" })).toBeVisible()
    await expect(view.editInput).toBeFocused()
    await expect(view.editForm.getByRole("button", { name: "Save", exact: true })).toBeVisible()
    await view.editInput.press("End")
    await view.editInput.pressSequentially(", edited")
    await view.editInput.press(key)
    await save.arrived

    // The composer is free at once and the strip shows the edit, pending, in the original's place.
    const edited = view.rows.filter({ hasText: "second queued prompt, edited" })
    await expect(view.input).toHaveText("")
    await expect(texts).toHaveText(["first queued prompt", "second queued prompt, edited"])
    await expect(edited).toHaveAttribute("aria-busy", "true")

    // Clicking the pending row is ignored; another row still opens, and its edit waits its turn.
    await edited.locator('[data-action="session-queue-edit"]').click({ force: true })
    await expect(view.input).toHaveText("")
    await view.rows.getByText("first queued prompt", { exact: true }).click()
    await expect(view.editInput).toHaveText("first queued prompt")
    await expect(view.editInput).toBeFocused()
    await view.editInput.press("End")
    await view.editInput.pressSequentially(", edited too")
    await view.editInput.press("Enter")
    await expect(view.input).toHaveText("")
    await expect(texts).toHaveText(["first queued prompt, edited too", "second queued prompt, edited"])

    const final = ["first queued prompt, edited too", "second queued prompt, edited"]

    save.release()

    await expect(texts).toHaveText(final)
    await expect(view.rows.and(page.locator('[aria-busy="true"]'))).toHaveCount(0)
    expect(mock.edits[0].text).toBe("second queued prompt, edited")
    expect(mock.edits[0].files?.map((file) => file.uri.startsWith("data:image/png;"))).toEqual([true])
    await expect
      .poll(() => mock.rows.filter((row) => row.delivery === "queue").map((row) => row.payload.text))
      .toEqual(final)
    expect(mock.changes).toEqual([])
    await expect(view.input).toHaveText("")
  })
}

test("editing drops a file whose mention was deleted and keeps unmentioned context", async ({ page }) => {
  const mock = createQueueMock(["inspect @main.ts here"])
  mock.rows[0].payload.files = [
    {
      data: "aGk=",
      mime: "text/plain",
      source: { type: "uri", uri: "file:///repo/main.ts" },
      name: "main.ts",
      mention: { start: 8, end: 16, text: "@main.ts" },
    },
    { data: "bm90ZXM=", mime: "text/plain", source: { type: "uri", uri: "file:///repo/notes.md" }, name: "notes.md" },
  ]
  const view = await openQueue(page, mock)
  await view.rows.getByText("inspect @main.ts here", { exact: true }).click()
  await expect(view.editInput).toHaveText("inspect @main.ts here")
  await expect(view.editInput).toBeFocused()
  await view.editInput.press("ControlOrMeta+a")
  await view.editInput.pressSequentially("inspect here")
  await view.editInput.press("Enter")

  await expect.poll(() => mock.edits.length).toBe(1)
  expect(mock.edits[0].files?.map((file) => file.uri)).toEqual(["file:///repo/notes.md"])
})

test("editing a comment-only prompt keeps its notes once", async ({ page }) => {
  const note = "The user made the following comment regarding line 2 of /repo/app.ts: check the guard"
  const mock = createQueueMock([note])
  mock.rows[0].payload.files = [
    {
      data: "aGk=",
      mime: "text/plain",
      source: { type: "uri", uri: "file:///repo/app.ts?start=2&end=2" },
      name: "app.ts",
    },
  ]
  mock.rows[0].payload.metadata = {
    displayText: "",
    comments: [
      {
        path: "/repo/app.ts",
        comment: "check the guard",
        selection: { startLine: 2, startChar: 0, endLine: 2, endChar: 0 },
        origin: "review",
      },
    ],
  }
  const view = await openQueue(page, mock)
  // The queue counts the context file; the existing editor still loads its model-visible note as text.
  await view.rows.getByRole("button", { name: "1 attachment", exact: true }).click()
  await expect(view.editInput).toHaveText(note)
  await view.editInput.press("End")
  await view.editInput.pressSequentially(", please")
  await expect(view.editInput).toHaveText(`${note}, please`)
  await view.editInput.press("Enter")

  await expect.poll(() => mock.edits.length).toBe(1)
  expect(mock.edits[0].text).toBe(`${note}, please`)
  expect(mock.edits[0].metadata).toMatchObject({ displayText: `${note}, please`, comments: [] })
})

test("Undo cancels only the selected queued prompt and focuses the restored input", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const text = "Review the detailed error report and check every step of the retry path ".repeat(4)
  const rest = ["first queued prompt", ...Array.from({ length: 5 }, (_, index) => `queued follow-up ${index + 1}`)]
  const mock = createQueueMock([...rest.slice(0, 1), text, ...rest.slice(1)])
  const view = await openQueue(page, mock)
  await expect(view.rows).toHaveCount(7)

  // A long prompt in a long queue on a narrow screen keeps its icon-only Undo usable.
  const undo = view.rows.filter({ hasText: text }).getByRole("button", { name: "Undo" })
  await expect(undo).toHaveText("")
  await undo.hover()
  await expect(page.getByRole("tooltip")).toHaveText("Undo")
  await undo.click()
  await expect(view.rows.locator('[data-action="session-queue-edit"]')).toHaveText(rest)
  await expect(view.input).toHaveText(text)
  await expect(view.input).toBeFocused()
  expect(mock.changes).toEqual([{ inboxID: "inb_seed_2", action: "cancel" }])
  expect(mock.prompts).toEqual([])
})

test("Undo appends to an existing draft and restores inline attachments", async ({ page }) => {
  const mock = createQueueMock(["queued with image"])
  mock.rows[0].payload.files = [
    {
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==",
      mime: "image/png",
      source: { type: "inline" },
      name: "shot.png",
    },
  ]
  const view = await openQueue(page, mock)
  await view.input.fill("my draft")
  await view.rows.getByRole("button", { name: "Undo" }).click()
  await expect(view.rows).toHaveCount(0)
  await expect(view.input).toHaveText("my draft\n\nqueued with image")
  await expect(view.input).toBeFocused()
  await expect(view.composer.getByRole("img", { name: "shot.png" })).toBeVisible()
  expect(mock.changes).toEqual([{ inboxID: "inb_seed_1", action: "cancel" }])
})

test("Undo of a comment-only prompt keeps the draft text and restores the comment once", async ({ page }) => {
  const comment = "check the guard"
  const mock = createQueueMock([`The user made the following comment regarding line 2 of /repo/app.ts: ${comment}`])
  mock.rows[0].payload.metadata = {
    displayText: "",
    comments: [
      {
        path: "/repo/app.ts",
        comment,
        selection: { startLine: 2, startChar: 0, endLine: 2, endChar: 0 },
        origin: "review",
      },
    ],
  }
  mock.rows[0].payload.files = [
    {
      data: "aGk=",
      mime: "text/plain",
      source: { type: "uri", uri: "file:///repo/app.ts?start=2&end=2" },
      name: "app.ts",
    },
  ]
  const view = await openQueue(page, mock)
  await view.input.fill("my draft")
  await view.rows.getByRole("button", { name: "Undo" }).click()

  await expect(view.rows).toHaveCount(0)
  await expect(view.input).toHaveText("my draft")
  const cards = view.composer.locator('[data-component="composer-attachments"] [data-component="attachment-card"]')
  await expect(cards).toHaveCount(1)
  await expect(cards).toContainText(comment)

  // The resubmission carries the draft text with no stray break and the comment's file exactly once.
  await view.input.press("Enter")
  await expect.poll(() => mock.prompts.length).toBe(1)
  expect(mock.prompts[0].text).toBe(
    `my draft\nThe user made the following comment regarding line 2 of /repo/app.ts: ${comment}`,
  )
  expect(mock.prompts[0].files?.map((file) => file.uri)).toEqual(["file:///repo/app.ts?start=2&end=2"])
})

test("Undo preserves mentioned file and agent references on resubmission", async ({ page }) => {
  const mock = createQueueMock(["inspect @main.ts with @build"])
  mock.rows[0].payload.files = [
    {
      data: "aGk=",
      mime: "text/plain",
      source: { type: "uri", uri: "file:///repo/main.ts" },
      name: "main.ts",
      mention: { start: 8, end: 16, text: "@main.ts" },
    },
  ]
  mock.rows[0].payload.agents = [{ name: "build", mention: { start: 22, end: 28, text: "@build" } }]
  const view = await openQueue(page, mock)
  await view.rows.getByRole("button", { name: "Undo" }).click()
  await expect(view.input).toHaveText("inspect @main.ts with @build")
  await view.input.press("Enter")
  await expect.poll(() => mock.prompts.length).toBe(1)
  // Like the TUI, a restored mention points at the file it named rather than a snapshot of it.
  expect(mock.prompts[0].files).toMatchObject([
    { uri: "file:///repo/main.ts", mention: { text: "@main.ts", start: 8, end: 16 } },
  ])
  expect(mock.prompts[0].agents).toMatchObject([{ name: "build", mention: { text: "@build" } }])
})

for (const delivery of ["queue", "steer"] as const) {
  test(`${delivery === "queue" ? "Undo" : "/undo of a pending steer"} keeps unmentioned file context`, async ({
    page,
  }) => {
    // Another client (for example ACP) can attach a file without mentioning it.
    const mock = createQueueMock(["inspect this file"])
    const inboxID = mock.rows[0].id
    mock.rows[0].delivery = delivery
    mock.rows[0].payload.files = [
      {
        data: "aGk=",
        mime: "text/plain",
        source: { type: "uri", uri: "file:///repo/main.ts" },
        name: "main.ts",
        description: "the failing version",
      },
    ]
    const view = await openQueue(page, mock)

    if (delivery === "queue") await view.rows.getByRole("button", { name: "Undo" }).click()

    if (delivery === "steer") {
      await expect(userRow(page, inboxID)).toContainText("inspect this file")
      await runSlash(page, view.input, "undo")
    }

    // Like the TUI, the file returns attached without a mention, as a chip rather than prompt text.
    const chip = view.composer.locator('[data-slot="composer-context-file"]')

    await expect(view.input).toHaveText("inspect this file")
    await expect(chip).toHaveCount(1)
    await expect(chip).toContainText("main.ts")
    expect(mock.changes).toEqual([{ inboxID, action: "cancel" }])

    // Like the TUI's blank Enter, a chip alone sends nothing: without text the draft reads as blank.
    await expect(view.input).toBeFocused()
    await view.input.press("ControlOrMeta+a")
    await view.input.press("Backspace")
    await expect(view.input).toHaveText("")
    await expect(view.composer.locator('[data-action="composer-submit"]')).toHaveAttribute("aria-label", "Stop")
    await expect(chip).toHaveCount(1)

    await view.input.pressSequentially("inspect this file")
    await view.input.press("Enter")
    await expect.poll(() => mock.prompts.length).toBe(1)
    expect(mock.prompts[0].files).toMatchObject([
      { uri: "file:///repo/main.ts", name: "main.ts", description: "the failing version" },
    ])
    expect(mock.prompts[0].files?.[0]?.mention).toBeUndefined()
    await expect(chip).toHaveCount(0)
  })
}

test("reverting to another prompt replaces the file chips of an earlier restore", async ({ page }) => {
  const mock = createQueueMock(
    [],
    [
      { id: "msg_queue_first", type: "user", text: "First prompt", time: { created: 1 } },
      {
        id: "msg_queue_second",
        type: "user",
        text: "Second prompt",
        files: [
          { data: "aGk=", mime: "text/plain", source: { type: "uri", uri: "file:///repo/main.ts" }, name: "main.ts" },
        ],
        time: { created: 2 },
      },
    ],
  )

  const view = await openQueue(page, mock)
  const chip = view.composer.locator('[data-slot="composer-context-file"]')

  // The newest prompt's revert is Undo. The mock never hides the reverted prompt, so the first stays an earlier one.
  for (const [id, text, chips, action] of [
    ["msg_queue_second", "Second prompt", 1, "Edit question"],
    ["msg_queue_first", "First prompt", 0, "Revert to here"],
  ] as const) {
    await chooseUserMessageAction(page, userRow(page, id), action)
    await expect(view.input).toHaveText(text)
    await expect(chip).toHaveCount(chips)

    if (action === "Edit question") {
      const toast = page.locator("[data-sonner-toast]").filter({ has: page.getByText("You can edit your question", { exact: true }) })
      await toast.getByRole("button", { name: "Dismiss", exact: true }).click()
      await expect(toast).toBeHidden()
    }
  }
})

test("/undo withdraws a pending steer without interrupting the running session", async ({ page }) => {
  const mock = createQueueMock([])
  const view = await openQueue(page, mock, "steer")
  const stops: string[] = []
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname

    if (path.endsWith("/interrupt") || path.endsWith("/wait") || path.endsWith("/revert/stage")) stops.push(path)
  })
  const text = "U2: Also check the retry path."
  await view.input.fill(text)
  await view.input.press("Enter")
  await expect.poll(() => mock.rows.map((row) => row.delivery)).toEqual(["steer"])
  await expect(view.input).toHaveText("")

  const inboxID = mock.rows[0].id
  const pending = userRow(page, inboxID)

  await expect(pending).toContainText(text)
  await runSlash(page, view.input, "undo")

  await expect(pending).toHaveCount(0)
  await expect(view.input).toHaveText(text)
  expect(mock.changes).toEqual([{ inboxID, action: "cancel" }])
  expect(stops).toEqual([])
})

test("reverting a delivered prompt leaves queued prompts alone, as in the TUI", async ({ page }) => {
  const mock = createQueueMock(
    ["U2: queued follow-up"],
    [{ id: "msg_queue_delivered", type: "user", text: "First prompt", time: { created: 1 } }],
  )

  const view = await openQueue(page, mock)
  const delivered = userRow(page, "msg_queue_delivered")

  const staged = page.waitForResponse(
    (response) => new URL(response.url()).pathname === `/api/session/${sessionID}/revert/stage`,
  )

  await chooseUserMessageAction(page, delivered, "Edit question")
  expect((await staged).ok()).toBe(true)

  await expect(view.input).toHaveText("First prompt")
  expect(mock.changes).toEqual([])
  await expect(view.rows).toHaveCount(1)
})

test("a shell command cannot wait in the queue, as in the TUI", async ({ page }) => {
  const mock = createQueueMock([])
  const view = await openQueue(page, mock, "queue")
  const shells: string[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith(`/${sessionID}/shell`)) shells.push(request.url())
  })

  await view.input.pressSequentially("!")
  await view.input.pressSequentially("git status")
  await view.input.press("Enter")

  await expect(page.getByText("This prompt cannot be queued")).toBeVisible()
  await expect(view.input).toHaveText("git status")
  expect(shells).toEqual([])
  expect(mock.prompts).toEqual([])
})

test("/compact runs with the composer model and shows a queued compaction, as in the TUI", async ({ page }) => {
  const mock = createQueueMock(
    [],
    [{ id: "msg_queue_delivered", type: "user", text: "First prompt", time: { created: 1 } }],
  )

  const view = await openQueue(page, mock)
  const models: unknown[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).pathname !== `/api/session/${sessionID}/model`) return
    mock.log.push("model")
    models.push(request.postDataJSON())
  })

  await expect(userRow(page, "msg_queue_delivered")).toContainText("First prompt")
  await runSlash(page, view.input, "compact")

  await expect(page.locator('[data-timeline-row="CompactionQueued"]')).toHaveText("Session compaction queued")
  // The row is optimistic; the model switch still precedes the admission.
  await expect.poll(() => mock.log).toEqual(["model", "compact"])
  expect(models).toMatchObject([{ model: { id: "queue-model", providerID: "opencode" } }])
})

for (const [action, status] of [
  ["Move to queue", "steering"],
  ["Delete", "steering"],
  ["Move to queue", "starting"],
  ["Delete", "starting"],
] as const) {
  test(`${action} on a ${status} pending steer replaces Revert, as in the TUI`, async ({ page }) => {
    // A steer waits behind work only once the running execution delivered input; before that it is starting.
    const delivered: SessionMessageInfo[] =
      status === "steering"
        ? [{ id: "msg_queue_delivered", type: "user", text: "First prompt", time: { created: 1 } }]
        : []

    const mock = createQueueMock(["U2: Also check the retry path."], delivered)
    const inboxID = mock.rows[0].id
    mock.rows[0].delivery = "steer"
    const view = await openQueue(page, mock)
    const pending = userRow(page, inboxID)

    await expect(pending).toContainText("U2: Also check the retry path.")
    const message = pending.locator('[data-component="user-message"]')

    if (status === "steering") await expect(message).toHaveAttribute("data-pending", "true")
    else await expect(message).not.toHaveAttribute("data-pending")
    const menu = await openUserMessageMenu(page, pending)
    await expect(menu.getByRole("menuitem", { name: /^(Revert to here|Edit question)$/ })).toHaveCount(0)
    await menu.getByRole("menuitem", { name: action, exact: true }).click()

    await expect(pending).toHaveCount(0)
    expect(mock.changes).toEqual([{ inboxID, action: action === "Delete" ? "cancel" : "queue" }])
    // Neither action returns the prompt to the composer; a moved steer waits in the queue.
    await expect(view.input).toHaveText("")
    await expect(view.rows).toHaveCount(action === "Delete" ? 0 : 1)

    if (action === "Move to queue") await expect(view.rows).toContainText("U2: Also check the retry path.")
  })
}

test("waiting steers group under one Pending line, each keeping its own actions in its chevron menu", async ({
  page,
}) => {
  const mock = createQueueMock(
    ["U2: Also check the retry path.", "U3: And rebase on beta first."],
    [{ id: "msg_queue_delivered", type: "user", text: "First prompt", time: { created: 1 } }],
  )

  mock.rows.forEach((row) => (row.delivery = "steer"))
  await openQueue(page, mock)
  const first = userRow(page, mock.rows[0].id)
  const last = userRow(page, mock.rows[1].id)
  await expect(last).toContainText("U3: And rebase on beta first.")
  await expect(first.locator('[data-component="user-message"]')).toHaveAttribute("data-pending", "true")

  // The run's last steer carries the one Pending line; the first folds its line away.
  await expect(last.locator('[data-slot="user-message-meta"]')).toContainText("Pending", { useInnerText: true })
  await expect(first.locator('[data-slot="user-message-meta"]')).toBeHidden()

  await first.locator('[data-slot="user-message-text"]').hover()
  await expect(first.locator('[data-slot="user-message-menu"]')).toHaveCSS("opacity", "1")
  await chooseUserMessageAction(page, first, "Move to queue")
  await expect.poll(() => mock.changes).toEqual([{ inboxID: mock.rows[0].id, action: "queue" }])
})

test("/undo returns a pending steer's review comment to the composer", async ({ page }) => {
  const display = "tighten this"
  const comment = "check the guard"

  const mock = createQueueMock([
    `${display}\nThe user made the following comment regarding line 2 of /repo/app.ts: ${comment}`,
  ])

  const row = mock.rows[0]
  row.delivery = "steer"
  row.payload.metadata = {
    displayText: display,
    comments: [
      {
        path: "/repo/app.ts",
        comment,
        selection: { startLine: 2, startChar: 0, endLine: 2, endChar: 0 },
        origin: "review",
      },
    ],
  }
  // The comment's context file, which a resubmission regenerates from the restored comment.
  row.payload.files = [
    {
      data: "aGk=",
      mime: "text/plain",
      source: { type: "uri", uri: "file:///repo/app.ts?start=2&end=2" },
      name: "app.ts",
    },
  ]
  const view = await openQueue(page, mock)

  const pending = userRow(page, row.id)

  await expect(pending).toContainText(display)
  await runSlash(page, view.input, "undo")

  await expect(pending).toHaveCount(0)
  await expect(view.input).toHaveText(display)
  // The comment card is the only card: its context file is regenerated from it, not restored twice.
  const cards = view.composer.locator('[data-component="composer-attachments"] [data-component="attachment-card"]')
  await expect(cards).toHaveCount(1)
  await expect(cards).toContainText(comment)
  expect(mock.changes).toEqual([{ inboxID: row.id, action: "cancel" }])
})

for (const delivery of ["steer", "queue"] as const) {
  test(`keeps finished tools above a pending ${delivery === "queue" ? "queue-to-steer" : "steer"} follow-up`, async ({
    page,
  }, testInfo) => {
    const model = { id: "queue-model", providerID: "opencode" }
    const userID = "msg_queue_initial_user"
    const assistantID = "msg_queue_continued_assistant"
    const followUp = "U2: Also check the retry path."

    const mock = createQueueMock(
      [],
      [
        { id: userID, type: "user", text: "U1: Inspect the queue ordering.", time: { created: 1700000000000 } },
        {
          id: "msg_queue_initial_assistant",
          type: "assistant",
          agent: "build",
          model,
          content: [{ type: "text", text: "A1: I will inspect the current implementation." }],
          finish: "tool-calls",
          time: { created: 1700000000001, completed: 1700000000002 },
        },
      ],
    )

    const view = await openQueue(page, mock, delivery)
    const transcript = page.locator("[data-timeline-virtual-content]")
    const thinking = transcript.locator('[data-timeline-row="Thinking"]')
    await expect(transcript.getByText("A1: I will inspect the current implementation.", { exact: true })).toBeVisible()
    await expect(thinking).toHaveCount(0)
    await expect(view.input).toBeEditable()
    await view.input.fill(followUp)
    await view.input.press("Enter")
    await expect.poll(() => mock.rows.map((row) => row.delivery)).toEqual([delivery])
    await expect(view.input).toHaveText("")

    const inboxID = mock.rows[0].id
    const pending = transcript.locator(`[data-timeline-row="UserMessage"][data-message-id="${inboxID}"]`)

    if (delivery === "queue") {
      const queued = view.rows.filter({ hasText: followUp })
      await expect(queued).toBeVisible()
      await expect(pending).toHaveCount(0)
      await expect(thinking).toHaveCount(0)
      await queued.hover()
      await queued.getByRole("button", { name: "Steer", exact: true }).click()
      await expect.poll(() => mock.changes).toEqual([{ inboxID, action: "steer" }])
    }

    await expect(view.rows).toHaveCount(0)
    await expect(pending).toContainText(followUp)
    await expect(thinking).toHaveCount(0)

    const bubble = pending.locator('[data-slot="user-message-text"]')

    const colors =
      delivery === "steer"
        ? {
            delivered: await userRow(page, userID)
              .locator('[data-slot="user-message-text"]')
              .evaluate((element) => ({
                background: getComputedStyle(element).backgroundColor,
                text: getComputedStyle(element).color,
              })),
            pending: await bubble.evaluate((element) => {
              const probe = document.createElement("span")
              probe.style.backgroundColor = "var(--v2-background-bg-layer-01)"
              probe.style.color = "var(--v2-text-text-muted)"
              element.appendChild(probe)

              const colors = {
                background: getComputedStyle(probe).backgroundColor,
                text: getComputedStyle(probe).color,
              }

              probe.remove()

              return colors
            }),
          }
        : undefined

    const meta = pending.locator('[data-slot="user-message-meta"]')
    const narrow = isNarrow(page)

    if (colors) {
      // A pending steer is grey, switches to it without a transition, and keeps its Pending row in view without hover.
      await expect(bubble).toHaveCSS("background-color", colors.pending.background)
      await expect(bubble).toHaveCSS("color", colors.pending.text)
      await expect(bubble).toHaveCSS("transition-duration", "0s")
      await expect(pending.locator('[data-slot="user-message-copy-wrapper"]')).toHaveCSS("opacity", "1")
      await expect(meta.getByText("Pending", { exact: true })).toBeVisible()
      await expect(meta).toHaveText(narrow ? "Pending" : /^Build\s*·\s*Queue Model\s*·\s*Pending$/, {
        useInnerText: true,
      })
      await bubble.evaluate((element) => (element.dataset.deliveryMarker = "pending"))
    }

    // The next assistant step still belongs to U1: U2 has been admitted, not delivered.
    mock.emit("session.step.started", {
      sessionID,
      assistantMessageID: assistantID,
      agent: "build",
      model,
      started: Date.now(),
    })

    for (const tool of [
      { id: "tool_queue_read", name: "read", input: { path: "src/queue.ts" } },
      { id: "tool_queue_grep", name: "grep", input: { pattern: "retry", path: "src" } },
    ]) {
      const ref = { sessionID, assistantMessageID: assistantID, id: tool.id }
      mock.emit("session.tool.input.started", { ...ref, name: tool.name })
      mock.emit("session.tool.input.ended", { ...ref, text: JSON.stringify(tool.input) })
      mock.emit("session.tool.called", { ...ref, input: tool.input, executed: true })
      mock.emit("session.tool.success", {
        ...ref,
        content: [{ type: "text", text: "Inspection complete." }],
        executed: true,
      })
    }

    mock.emit("session.step.ended", {
      sessionID,
      assistantMessageID: assistantID,
      finish: "tool-calls",
      cost: 0,
      tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
    })
    const tools = page.locator('[data-timeline-part-ids="tool_queue_read,tool_queue_grep"]')
    await expect(tools).toBeVisible()
    await expect(tools).toHaveText(/^Used\s*2\s*Read, Grep$/)
    await expect(tools.locator('[data-component="context-tool-group-trigger"]')).toHaveAttribute(
      "aria-label",
      "Used 2 Read, Grep",
    )
    await expect(thinking).toHaveCount(0)
    await expect(pending).toBeVisible()
    expect(mock.rows.map((row) => ({ id: row.id, delivery: row.delivery }))).toEqual([
      { id: inboxID, delivery: "steer" },
    ])
    await transcript.screenshot({ path: testInfo.outputPath("pending-steer.png") })

    await expect(tools.or(pending)).toHaveText([/^Used\s*2\s*Read, Grep$/, /U2: Also check the retry path\./])
    await expect(transcript.locator('[data-timeline-row="AssistantPart"]').filter({ has: tools })).toHaveAttribute(
      "data-message-id",
      userID,
    )
    await expect
      .poll(async () => {
        const boxes = await Promise.all([tools.boundingBox(), pending.boundingBox()])

        return boxes.every((box) => box !== null) && boxes[0]!.y + boxes[0]!.height <= boxes[1]!.y
      })
      .toBe(true)

    // Working ends the work the model has seen, so the steer it has not seen yet waits below it.
    const working = transcript.locator('[data-component="session-working"]')
    await expect(tools.or(working).or(pending)).toHaveText([
      /^Used\s*2\s*Read, Grep$/,
      /Working/,
      /U2: Also check the retry path\./,
    ])

    mock.rows.splice(0, 1)
    mock.emit("session.inbox.delivered", { sessionID, inboxID })
    await expect(thinking).toHaveCount(0)
    await expect(pending).toHaveCount(1)
    await expect(tools.or(pending).or(working)).toHaveText([
      /^Used\s*2\s*Read, Grep$/,
      /U2: Also check the retry path\./,
      /Working/,
    ])

    if (colors) {
      await expect(bubble).toHaveAttribute("data-delivery-marker", "pending")
      await expect(meta).toHaveText(narrow ? "" : /^Build\s*·\s*Queue Model$/, {
        useInnerText: true,
      })
      await expect(bubble).toHaveCSS("background-color", colors.delivered.background)
      await expect(bubble).toHaveCSS("color", colors.delivered.text)
      // Only delivery animates the colour; reduced motion switches instantly.
      await expect(bubble).toHaveCSS("transition-property", "background-color, color")
      await transcript.screenshot({ path: testInfo.outputPath("delivered-steer.png") })
      await page.emulateMedia({ reducedMotion: "reduce" })
      await expect(bubble).toHaveCSS("transition-duration", "0s")
    }

    await expect(transcript.locator('[data-timeline-row="UserMessage"]')).toHaveCount(2)
    await expect(transcript.locator('[data-timeline-row="AssistantPart"]').filter({ has: tools })).toHaveAttribute(
      "data-message-id",
      userID,
    )

    const later = { sessionID, assistantMessageID: "msg_queue_follow_up_assistant" }
    mock.emit("session.step.started", { ...later, agent: "build", model, started: Date.now() })
    mock.emit("session.text.started", { ...later, ordinal: 0 })
    mock.emit("session.text.ended", { ...later, ordinal: 0, text: "A3: Now checking the retry path for U2." })

    const response = transcript
      .locator('[data-timeline-row="AssistantPart"]')
      .filter({ hasText: "A3: Now checking the retry path for U2." })

    await expect(response).toHaveAttribute("data-message-id", inboxID)
    await expect(thinking).toHaveCount(0)
    await expect(tools.or(pending).or(response)).toHaveText([
      /^Used\s*2\s*Read, Grep$/,
      /U2: Also check the retry path\./,
      /A3: Now checking the retry path for U2\./,
    ])
  })
}

test("a steer moves a blocking shell to the background after its admission, so the next step reads it", async ({
  page,
}, testInfo) => {
  const model = { id: "alpha", providerID: "opencode" }
  const assistantID = "msg_steer_background_assistant"
  const shell = { sessionID, assistantMessageID: assistantID, id: "prt_steer_background_shell" }
  const steer = "Skip the slow suites and run only the queue tests."

  const mock = createQueueMock(
    [],
    [
      {
        id: "msg_steer_background_user",
        type: "user",
        text: "Run the full test suite.",
        time: { created: 1700000000000 },
      },
      {
        id: assistantID,
        type: "assistant",
        agent: "build",
        model,
        content: [
          {
            type: "tool",
            id: shell.id,
            name: "shell",
            state: {
              status: "running",
              input: { command: "bun test --timeout 600000", description: "Run the full test suite" },
              metadata: { shellID: "sh_steer_background" },
            },
            time: { created: 1700000000002 },
          },
        ],
        time: { created: 1700000000001 },
      },
    ],
  )

  // The command is live from its start; its blocking call keeps it out of the background until the move.
  mock.shells.push({
    id: "sh_steer_background",
    status: "running",
    command: "bun test --timeout 600000",
    cwd: "C:/OpenCode/SessionQueueRegression",
    shell: "bash",
    file: "/tmp/steer-background.out",
    metadata: { sessionID },
    time: { started: 1700000000002 },
  })
  const view = await openQueue(page, mock, "steer", undefined, "running", { id: "alpha", name: "Alpha" })
  const transcript = page.locator("[data-timeline-virtual-content]")
  const hint = page.getByRole("button", { name: /move running work to the background/i })
  await expect(hint).toBeVisible()
  await transcript.screenshot({ path: testInfo.outputPath("before-steer.png") })

  await view.input.fill(steer)
  await view.input.press("Enter")
  // Admission comes first: the steer already waits in the inbox when the moved shell ends the step.
  await expect.poll(() => mock.log).toEqual(["prompt:steer", "background"])

  const inboxID = mock.rows[0].id
  const pending = transcript.locator(`[data-timeline-row="UserMessage"][data-message-id="${inboxID}"]`)
  await expect(pending.locator('[data-component="user-message"]')).toHaveAttribute("data-pending", "true")

  // As the server does, the moved shell's call completes while the command keeps running.
  mock.emit("session.tool.success", {
    ...shell,
    content: [{ type: "text", text: "Command moved to the background (shell ID: sh_steer_background)." }],
    metadata: { status: "running", shellID: "sh_steer_background" },
    executed: true,
  })
  await expect(hint).toHaveCount(0)
  await expect(page.getByRole("button", { name: "1 shell", exact: true })).toBeVisible()
  await transcript.screenshot({ path: testInfo.outputPath("moved-to-background.png") })

  mock.emit("session.step.ended", {
    sessionID,
    assistantMessageID: assistantID,
    finish: "tool-calls",
    cost: 0,
    tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
  })
  mock.rows.splice(0, 1)
  mock.emit("session.inbox.delivered", { sessionID, inboxID })

  const next = { sessionID, assistantMessageID: "msg_steer_background_next" }
  mock.emit("session.step.started", { ...next, agent: "build", model, started: Date.now() })
  mock.emit("session.text.started", { ...next, ordinal: 0 })
  mock.emit("session.text.ended", { ...next, ordinal: 0, text: "Running only the queue tests now." })

  const response = transcript
    .locator('[data-timeline-row="AssistantPart"]')
    .filter({ hasText: "Running only the queue tests now." })

  await expect(response).toHaveAttribute("data-message-id", inboxID)
  await expect(pending.locator('[data-component="user-message"]')).not.toHaveAttribute("data-pending", "true")
  expect(mock.log).toEqual(["prompt:steer", "background"])
  await transcript.screenshot({ path: testInfo.outputPath("steer-delivered.png") })
})
