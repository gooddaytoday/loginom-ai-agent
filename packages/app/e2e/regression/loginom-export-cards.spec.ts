import { expect, test, type Page } from "@playwright/test"
import { Schema } from "effect"
import {
  assistantMessage,
  inboxDelivered,
  inboxEnqueued,
  messageUpdated,
  partUpdated,
  reasoningPart,
  session,
  sessionID,
  setupTimeline,
  status,
  stepStarted,
  textPart,
  toolPart,
  userID,
  userMessage,
  userText,
} from "../utils/timeline"
// Captured from the #1510 operation runner, feed metadata, dock tool result, and turn store.
import receipts from "./fixtures/loginom-export-receipts.json" with { type: "json" }

const exportRequest = { operation_id: "sales", finish: "execute", target: { kind: "existing", type: "exports.text" } }

const report = receipts.first.loginom.export

const detailReport = receipts.second.loginom.export

const [localFile] = receipts.first.outputFiles

const repeatID = "msg_2000_timeline_user"

const turnEndpoint = `/api/experimental/rpc/session/${sessionID}/loginom.exports/turn`

const turnPath = `**${turnEndpoint}`

const downloaded = `/data/downloads/${report.name}`

const RpcError = Schema.TaggedStruct("RpcError", { type: Schema.String, message: Schema.String })

async function setupExportTimeline(
  page: Page,
  input: NonNullable<Parameters<typeof setupTimeline>[1]> & {
    localExports?: readonly (typeof localFile)[]
    turnExports?: ReadonlyMap<string, typeof receipts.single>
    download?: (name: string) => Promise<string>
    /** The web service: its page saves the file, there is no Desktop. */
    sent?: boolean
  },
  first = receipts.single,
  beforeReply?: (turn: string) => Promise<typeof RpcError.Type | void>,
) {
  const {
    localExports = [localFile],
    turnExports,
    download = async (name: string) => `/data/downloads/${name}`,
    sent,
    ...timeline
  } = input
  return setupTimeline(page, {
    ...timeline,
    async beforeNavigate() {
      if (timeline.desktopReveal || sent !== undefined) {
        await page.route(turnPath.replace(/turn$/, "localFile"), async (route) => {
          if (route.request().method() !== "POST") return route.fallback()
          const { input } = route.request().postDataJSON()
          const file = localExports.find((file) => file.artifact_id === input.artifactId && file.name === input.name)
          await route.fulfill({
            headers: { "access-control-allow-origin": "*" },
            json: {
              output: input.sessionID === sessionID && file ? { path: file.path, ...(sent && { sent }) } : null,
            },
          })
        })
        await page.route(turnPath.replace(/turn$/, "download"), async (route) => {
          if (route.request().method() !== "POST") return route.fallback()
          const { input } = route.request().postDataJSON()
          await route.fulfill({
            headers: { "access-control-allow-origin": "*" },
            json: { output: { path: await download(input.name) } },
          })
        })
      }

      await page.route(turnPath, async (route) => {
        if (route.request().method() !== "POST") return route.fallback()

        const body = route.request().postDataJSON()
        const headers = { "access-control-allow-origin": "*" }
        const error = await beforeReply?.(body.input.messageID)

        if (error) return route.fulfill({ status: 400, headers, json: error })

        const output = body.input.sessionID === sessionID
          ? (turnExports?.get(body.input.messageID) ?? (body.input.messageID === userID ? first : receipts.empty))
          : receipts.empty

        return route.fulfill({ headers, json: { output } })
      })
    },
  })
}

function confirmed(
  id: string,
  metadata: Omit<typeof receipts.resumed, "loginom"> & { loginom: { operationId: string } } = receipts.first,
  tool = "loginom_dock_node_apply",
) {
  const input = tool === "loginom_dock_node_apply" ? exportRequest : { operation_id: metadata.loginom.operationId }

  return toolPart(id, tool, "completed", input, { metadata })
}

function answer() {
  return textPart("prt_answer", "Готово. Отчёт по продажам в папке «Продажи».")
}

function timeline(page: Page) {
  return page.locator(".scroll-view__viewport", { has: page.locator("[data-timeline-row]") })
}

test("shows one quiet export card and downloads the file after the answer", async ({ page }, testInfo) => {
  const revealed: string[] = []
  const downloads: string[] = []
  const saving = Promise.withResolvers<void>()
  const opening = Promise.withResolvers<void>()
  await page.route("**/e2e/reveal-path", async (route) => {
    const request = route.request().postDataJSON()

    if (!request.checkOnly) {
      revealed.push(request.path)
      await opening.promise
    }

    await route.fulfill({ status: [localFile.path, downloaded].includes(request.path) ? 204 : 404 })
  })
  await setupExportTimeline(page, {
    desktopReveal: true,
    async download(name) {
      downloads.push(name)
      await saving.promise

      return downloaded
    },
    locale: "ru",
    viewport: { width: 1280, height: 850 },
    settings: { newTimeline: true },
    messages: [
      userMessage([userText("Выгрузи CSV с продажами за период.")]),
      assistantMessage([
        reasoningPart("prt_export_reason", "Сначала проверю исходную таблицу."),
        confirmed("prt_export"),
        answer(),
      ]),
    ],
  })

  await expect(page.getByText("Готово. Отчёт по продажам в папке «Продажи».", { exact: true })).toBeVisible()
  // The card names the file, so no line under the answer repeats it.
  await expect(page.getByText(/Файлы этого хода/)).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Готово за / })).toHaveAttribute("aria-expanded", "false")
  await expect(page.getByText("Сначала проверю исходную таблицу.")).toHaveCount(0)

  const card = page.getByRole("group", { name: report.name })
  await expect(card.getByText(/Узел/)).toHaveCount(0)
  await expect(card.getByText(report.node.nodeId, { exact: false })).toHaveCount(0)
  await expect(card.getByText(report.destination, { exact: false })).toHaveCount(0)
  await expect(card.getByText(report.name, { exact: true })).toHaveAttribute(
    "title",
    `Путь в Loginom: ${report.destination}`,
  )
  await expect(card.getByText(/512\s*Б/)).toBeVisible()
  const save = card.getByRole("button", { name: "Скачать", exact: true })
  const show = card.getByRole("button", { name: "Показать в папке", exact: true })
  await expect(save).toBeEnabled()

  try {
    await save.dblclick()
    await expect(card.getByRole("button", { name: "Скачиваю…", exact: true })).toBeDisabled()
    await expect.poll(() => downloads).toEqual([report.name])
    saving.resolve()
    await expect(card.getByRole("status")).toHaveText(`Скачано в «Загрузки»: ${report.name}`)
    expect(downloads).toEqual([report.name])
    await show.dblclick()
    await expect(show).toBeDisabled()
    await expect.poll(() => revealed).toEqual([downloaded])
  } finally {
    saving.resolve()
    opening.resolve()
  }

  await expect(show).toBeEnabled()
  expect(revealed).toEqual([downloaded])
  await page.screenshot({ path: testInfo.outputPath("loginom-exports-1280.png"), animations: "disabled" })
})

for (const sent of [true, false])
  test(`in a browser the export card ${sent ? "downloads the file in the web service" : "offers no download from another computer"}`, async ({
    page,
  }) => {
    const downloads: string[] = []
    await setupExportTimeline(page, {
      sent,
      async download(name) {
        downloads.push(name)
        return name
      },
      locale: "ru",
      settings: { newTimeline: true },
      messages: [userMessage([userText("Выгрузи CSV.")]), assistantMessage([confirmed("prt_export"), answer()])],
    })

    const card = page.getByRole("group", { name: report.name })
    await expect(card.getByText(/512\s*Б/)).toBeVisible()

    if (!sent) return expect(card.getByRole("button")).toHaveCount(0)

    await card.getByRole("button", { name: "Скачать", exact: true }).click()
    await expect(card.getByRole("status")).toHaveText(`Скачано в «Загрузки»: ${report.name}`)
    await expect(card.getByRole("button")).toHaveCount(0)
    expect(downloads).toEqual([report.name])
  })

test("keeps the export card visible under a collapsed profile-instructions summary", async ({ page }) => {
  const reply = assistantMessage([confirmed("prt_instructed_export"), answer()])
  reply.metadata = { ...reply.metadata, instructionSources: ["api/loginom-profile"] }

  await setupExportTimeline(page, {
    locale: "ru",
    messages: [userMessage([userText("Выгрузи CSV.")]), reply],
  })

  const summary = page.getByRole("button", { name: /^Готово за / })
  const card = page.getByRole("group", { name: report.name })
  await expect(summary).toHaveCount(1)
  await expect(summary).toHaveAttribute("aria-expanded", "false")
  await expect(page.getByText("Учёл ваши инструкции", { exact: true })).toBeVisible()
  await expect(card).toBeVisible()
  await expect(page.getByText(/Файлы этого хода/)).toHaveCount(0)

  await summary.click()
  await expect(summary).toHaveAttribute("aria-expanded", "true")
  await expect(card).toBeVisible()
})

for (const width of [1440, 390]) {
  test(`focus after actions: keeps a focus target while downloading and opening the export at ${width}px`, async ({
    page,
  }, info) => {
    const saving = Promise.withResolvers<void>()
    const opening = Promise.withResolvers<void>()
    await page.route("**/e2e/reveal-path", async (route) => {
      if (!route.request().postDataJSON().checkOnly) await opening.promise
      await route.fulfill({ status: 204 })
    })
    await setupExportTimeline(page, {
      desktopReveal: true,
      async download() {
        await saving.promise

        return downloaded
      },
      locale: "ru",
      viewport: { width, height: 900 },
      messages: [userMessage(), assistantMessage([confirmed("prt_export"), answer()])],
    })
    const card = page.getByRole("group", { name: report.name, exact: true })
    const save = card.getByRole("button", { name: "Скачать", exact: true })
    const show = card.getByRole("button", { name: "Показать в папке", exact: true })
    await expect(save).toBeEnabled()
    try {
      await save.press("Enter")
      await expect(card.getByRole("button", { name: "Скачиваю…", exact: true })).toBeDisabled()
      await expect(card).toBeFocused()
      await expect(card).toHaveCSS("outline-style", "solid")
      await page.screenshot({ path: info.outputPath(`export-pending-${width}.png`), animations: "disabled" })
      saving.resolve()
      await expect(show).toBeFocused()
      await show.press("Enter")
      await expect(show).toBeDisabled()
      await expect(card).toBeFocused()
    } finally {
      saving.resolve()
      opening.resolve()
    }
    await expect(show).toBeEnabled()
    await expect(show).toBeFocused()
  })
}

test("allows another folder opening after the Desktop timeout", async ({ page }) => {
  const first = Promise.withResolvers<void>()
  let openings = 0

  await page.route("**/e2e/reveal-path", async (route) => {
    if (!route.request().postDataJSON().checkOnly) {
      openings += 1

      if (openings === 1) await first.promise
    }

    return route.fulfill({ status: 204 })
  })

  await setupExportTimeline(page, {
    desktopReveal: true,
    locale: "ru",
    messages: [userMessage(), assistantMessage([confirmed("prt_export"), answer()])],
  })

  await page.getByRole("button", { name: "Скачать", exact: true }).click()
  const open = page.getByRole("button", { name: "Показать в папке", exact: true })
  await expect(open).toBeEnabled()
  await page.clock.install()

  try {
    await open.click()
    await expect.poll(() => openings).toBe(1)
    await expect(open).toBeDisabled()

    await page.clock.fastForward(8001)
    await expect(page.getByText("Файл в «Загрузках» не найден", { exact: true })).toBeVisible()
    await expect(open).toHaveCount(0)

    await page.getByRole("button", { name: "Скачать", exact: true }).click()
    await open.click()
    await expect.poll(() => openings).toBe(2)
    await expect(open).toBeEnabled()
  } finally {
    first.resolve()
  }
})

test("shows two confirmed export cards at 390 px", async ({ page }, testInfo) => {
  await setupExportTimeline(
    page,
    {
      locale: "ru",
      viewport: { width: 390, height: 850 },
      settings: { newTimeline: false },
      messages: [
        userMessage([userText("Выгрузи продажи и отчёт по регионам.")]),
        assistantMessage([
          confirmed("prt_export"),
          confirmed("prt_export_wait", receipts.second, "loginom_dock_node_wait"),
          answer(),
        ]),
      ],
    },
    receipts.double,
  )

  await expect(page.getByText("Готово. Отчёт по продажам в папке «Продажи».", { exact: true })).toBeVisible({
    timeout: 30_000,
  })
  await expect(page.getByText(/Файлы этого хода/)).toHaveCount(0)
  await expect(page.getByRole("group", { name: report.name })).toBeInViewport()
  const card = page.getByRole("group", { name: detailReport.name })
  await expect(card).toBeInViewport()
  await expect(card.getByText(detailReport.destination, { exact: false })).toHaveCount(0)
  await expect(card.getByText(detailReport.name, { exact: true })).toHaveAttribute(
    "title",
    `Путь в Loginom: ${detailReport.destination}`,
  )
  await expect(card.getByRole("button")).toHaveCount(0)
  expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath("loginom-exports-390.png"), animations: "disabled" })
})

test("reads files for the owning turn even when only a later status call is loaded", async ({ page }) => {
  const repeated = page.waitForResponse(
    (response) =>
      response.url().endsWith(turnEndpoint) && response.request().postDataJSON().input.messageID === repeatID,
  )

  await setupExportTimeline(page, {
    locale: "ru",
    messages: [
      userMessage(),
      assistantMessage([answer()]),
      userMessage([userText("Проверь состояние выгрузки.")], { id: repeatID, created: 1700000003000 }),
      assistantMessage(
        [
          toolPart(
            "prt_export_status",
            "loginom_dock_node_status",
            "completed",
            { operation_id: "sales" },
            {
              metadata: receipts.repeated,
            },
          ),
          textPart("prt_status_answer", "Выгрузка завершилась."),
        ],
        { id: "msg_2001_timeline_assistant", parentID: repeatID, created: 1700000004000 },
      ),
    ],
  })
  expect((await repeated).ok()).toBe(true)
  await expect(page.getByText("Выгрузка завершилась.", { exact: true })).toBeVisible()
  const first = page.locator(`[data-message-id="${userID}"][data-timeline-row="TurnPresentation"]`)
  const second = page.locator(`[data-message-id="${repeatID}"][data-timeline-row="TurnPresentation"]`)
  await expect(first.getByText(`Файлы этого хода: ${report.name}`, { exact: true })).toBeVisible()
  await expect(second.getByText(/Файлы этого хода|Файлы не создавались/)).toHaveCount(0)
})

test("shows a verified resume card and opens its UNC download", async ({ page }) => {
  const local = { ...localFile, path: `\\\\storage\\profiles\\${report.name}` }
  const saved = `\\\\storage\\downloads\\${report.name}`
  const revealed: string[] = []
  await page.route("**/e2e/reveal-path", async (route) => {
    const input = route.request().postDataJSON()

    if (!input.checkOnly) revealed.push(input.path)
    await route.fulfill({ status: [local.path, saved].includes(input.path) ? 204 : 404 })
  })
  await setupExportTimeline(page, {
    desktopReveal: true,
    download: async () => saved,
    localExports: [local],
    locale: "ru",
    messages: [
      userMessage(),
      assistantMessage([
        confirmed("prt_export_resume", { ...receipts.resumed, outputFiles: [local] }, "loginom_dock_node_resume"),
        answer(),
      ]),
    ],
  })

  const card = page.getByRole("group", { name: report.name })
  await expect(card.getByText(/Узел/)).toHaveCount(0)
  await card.getByRole("button", { name: "Скачать", exact: true }).click()
  await card.getByRole("button", { name: "Показать в папке", exact: true }).click()
  await expect.poll(() => revealed).toEqual([saved])
})

test("an export transcript without a local receipt never probes a Desktop path", async ({ page }) => {
  const reveals: string[] = []
  await page.route("**/e2e/reveal-path", async (route) => {
    reveals.push(route.request().postDataJSON().path)
    await route.fulfill({ status: 204 })
  })
  const checked = page.waitForResponse((response) =>
    new URL(response.url()).pathname === turnEndpoint.replace(/turn$/, "localFile") &&
    response.request().method() === "POST",
  )
  await setupExportTimeline(page, {
    desktopReveal: true,
    localExports: [],
    locale: "ru",
    messages: [userMessage(), assistantMessage([confirmed("prt_imported_export"), answer()])],
  })

  expect((await checked).ok()).toBe(true)
  const card = page.getByRole("group", { name: report.name })
  await expect(card).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")))
  await expect(card.getByRole("button")).toHaveCount(0)
  expect(reveals).toEqual([])
})

for (const newTimeline of [false, true]) {
  const mode = newTimeline ? "new timeline" : "default timeline"

  test(`one final export summary follows a delivered correction in the ${mode}`, async ({ page }) => {
    const correctionID = "msg_export_correction"
    const correction = "Уточнение к выгрузке"
    const step = assistantMessage([], { id: "msg_corrected", parentID: correctionID })
    const journalReads: string[] = []
    const timeline = await setupExportTimeline(page, {
      locale: "ru",
      settings: { newTimeline },
      sessionStatus: { [sessionID]: { type: "busy" } },
      sessions: [session({ time: { ...session().time, busy: 1700000000000 } })],
      messages: [userMessage(), assistantMessage([confirmed("prt_export_before_correction"), answer()])],
      turnExports: new Map([[correctionID, {
        files: receipts.double.files.filter((file) => file.artifact_id === detailReport.artifactId),
      }]]),
    }, receipts.single, async (id) => void journalReads.push(id))
    const summary = page.getByRole("button", { name: /^Готово за / })
    const files = page.getByText(/^Файлы этого хода:/)

    await timeline.send([
      inboxEnqueued({
        sessionID,
        inboxID: correctionID,
        item: { type: "user", delivery: "steer", payload: { text: correction } },
      }),
      inboxDelivered({ sessionID, inboxID: correctionID }),
      stepStarted(step),
      ...partUpdated({ ...confirmed("prt_export_live_correction", receipts.second, "loginom_dock_node_wait"), messageID: step.id }),
      ...partUpdated(textPart("prt_corrected_answer", "Готово с учётом поправки.", step.id)),
      messageUpdated(step),
    ])
    await expect(page.getByText(correction, { exact: false })).toBeVisible()
    await expect(page.getByText("Готово с учётом поправки.", { exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Остановить", exact: true })).toBeVisible()
    await expect(summary).toHaveCount(0)
    await expect(files).toHaveCount(0)
    await expect(page.getByRole("group", { name: report.name })).toBeVisible()
    expect(journalReads).toEqual([])

    await timeline.send(status("idle"))
    await expect(summary).toHaveCount(1)
    await expect.poll(() => journalReads).toContain(userID)
    await expect.poll(() => journalReads).toContain(correctionID)
    await expect(page.getByRole("group", { name: detailReport.name })).toBeVisible()
    await expect(files).toHaveCount(0)
  })

  test(`keeps the confirmed files after a model failure in the ${mode}`, async ({ page }) => {
    const error = "Модель завершилась с ошибкой"
    await setupExportTimeline(page, {
      locale: "ru",
      settings: { newTimeline },
      messages: [
        userMessage(),
        assistantMessage([confirmed("prt_export_before_error"), answer()]),
        assistantMessage([], { id: "msg_failed_model", error: { type: "provider.error", message: error } }),
      ],
    })

    await expect(page.getByText(error, { exact: false })).toBeVisible()
    await expect(page.getByRole("group", { name: report.name })).toBeVisible()
    await expect(page.getByText(/Файлы этого хода/)).toHaveCount(0)
  })
}

test("shows both export cards when stop and cancel return completed work", async ({ page }) => {
  await setupExportTimeline(
    page,
    {
      locale: "ru",
      settings: { newTimeline: true },
      messages: [
        userMessage(),
        assistantMessage([
          reasoningPart("prt_stop_cancel_reason", "Проверяю состояние выгрузок."),
          confirmed("prt_export_stop", receipts.stopped, "loginom_dock_node_stop"),
          confirmed("prt_export_cancel", receipts.cancelledAfterCompletion, "loginom_dock_node_cancel"),
          answer(),
        ]),
      ],
    },
    receipts.double,
  )

  await expect(page.getByRole("button", { name: /^Готово за / })).toHaveAttribute("aria-expanded", "false")
  await expect(page.getByRole("group", { name: report.name })).toBeVisible()
  await expect(page.getByRole("group", { name: detailReport.name })).toBeVisible()
  await expect(page.getByText(/Файлы этого хода/)).toHaveCount(0)
})

test("reports a failed resume of a known export using only its operation ID", async ({ page }) => {
  await setupExportTimeline(
    page,
    {
      locale: "ru",
      messages: [
        userMessage(),
        assistantMessage([
          toolPart("prt_export_initial", "loginom_dock_node_apply", "error", exportRequest),
          textPart("prt_continue", "Экспорт нужно возобновить."),
        ]),
        userMessage([userText("Продолжи выгрузку.")], { id: repeatID, created: 1700000003000 }),
        assistantMessage(
          [
            toolPart("prt_export_resume_failed", "loginom_dock_node_resume", "error", { operation_id: "sales" }),
            textPart("prt_resume_failed", "Возобновить экспорт не удалось."),
          ],
          { id: "msg_2001_timeline_assistant", parentID: repeatID, created: 1700000004000 },
        ),
      ],
    },
    receipts.empty,
  )

  const resumed = page.locator(`[data-message-id="${repeatID}"][data-timeline-row="TurnPresentation"]`)
  await expect(resumed.getByText("Файлы не создавались", { exact: true })).toBeVisible()
})

test("a later apply does not identify an earlier failed resume as an export", async ({ page }) => {
  const priorID = "msg_0500_timeline_user"

  const priorRead = page.waitForResponse(
    (response) =>
      response.url().endsWith(turnEndpoint) && response.request().postDataJSON().input.messageID === priorID,
  )

  await setupExportTimeline(page, {
    locale: "ru",
    messages: [
      userMessage([userText("Возобнови операцию.")], { id: priorID, created: 1699999998000 }),
      assistantMessage(
        [
          toolPart("prt_unknown_resume", "loginom_dock_node_resume", "error", { operation_id: "sales" }),
          textPart("prt_unknown_answer", "Операция не найдена."),
        ],
        { id: "msg_0501_timeline_assistant", parentID: priorID, created: 1699999999000 },
      ),
      userMessage(),
      assistantMessage([confirmed("prt_later_export"), answer()]),
    ],
  }, receipts.double)

  expect((await priorRead).ok()).toBe(true)
  await expect(page.getByText(`Файлы этого хода: ${detailReport.name}`, { exact: true })).toBeVisible()
  const prior = page.locator(`[data-message-id="${priorID}"][data-timeline-row="TurnPresentation"]`)
  await expect(prior.getByText("Файлы не создавались", { exact: true })).toHaveCount(0)
})

test("retries a timed-out export read while the footer stays mounted", async ({ page }) => {
  const release = Promise.withResolvers<void>()
  let reads = 0

  const aborted = page.waitForEvent("requestfailed", {
    predicate: (request) => request.url().endsWith(turnEndpoint) && request.postDataJSON().input.messageID === userID,
  })

  try {
    await setupExportTimeline(
      page,
      {
        locale: "ru",
        messages: [userMessage(), assistantMessage([confirmed("prt_export"), answer()])],
      },
      receipts.double,
      async () => {
        reads += 1

        if (reads === 1) await release.promise
      },
    )

    await aborted
    await expect(page.getByText(`Файлы этого хода: ${detailReport.name}`, { exact: true })).toBeVisible()
    expect(reads).toBe(2)
  } finally {
    release.resolve()
  }
})

test("shows the export summary when the cold location registers its RPC", async ({ page }) => {
  let attempts = 0

  await setupExportTimeline(
    page,
    {
      locale: "ru",
      messages: [userMessage(), assistantMessage([confirmed("prt_export"), answer()])],
    },
    receipts.double,
    async (turn) => {
      if (turn !== userID) return

      attempts += 1

      if (attempts <= 3)
        return RpcError.make({ type: "rpc.unavailable", message: "RPC is unavailable: loginom.exports" })
    },
  )

  await expect(page.getByText(`Файлы этого хода: ${detailReport.name}`, { exact: true })).toBeVisible({ timeout: 10_000 })
  expect(attempts).toBe(4)
})

test("two stalled ordinary turns do not delay a confirmed export", async ({ page }) => {
  const oldest = "msg_0400_timeline_user"
  const next = "msg_0500_timeline_user"
  const release = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  let backgroundReads = 0
  let expired = false

  const deadline = page
    .waitForEvent("requestfailed", {
      predicate: (request) => request.url().endsWith(turnEndpoint) && request.postDataJSON().input.messageID === oldest,
    })
    .then(() => {
      expired = true
    })

  try {
    await setupExportTimeline(
      page,
      {
        locale: "ru",
        messages: [
          userMessage([userText("Обычный вопрос.")], { id: oldest, created: 1699999996000 }),
          assistantMessage([textPart("prt_old_answer", "Обычный ответ.")], {
            id: "msg_0401_timeline_assistant",
            parentID: oldest,
            created: 1699999997000,
          }),
          userMessage([userText("Ещё один вопрос.")], { id: next, created: 1699999998000 }),
          assistantMessage([textPart("prt_next_answer", "Ещё один ответ.")], {
            id: "msg_0501_timeline_assistant",
            parentID: next,
            created: 1699999999000,
          }),
          userMessage(),
          assistantMessage([confirmed("prt_export"), answer()]),
        ],
      },
      receipts.double,
      async (turn) => {
        if (turn === userID) {
          await started.promise
          expect(expired).toBe(false)
          expect(backgroundReads).toBe(1)

          return
        }

        backgroundReads += 1
        started.resolve()
        await release.promise
      },
    )

    await expect(page.getByText(`Файлы этого хода: ${detailReport.name}`, { exact: true })).toBeVisible()
    await deadline
    await expect(page.getByText("Файлы не создавались", { exact: true })).toHaveCount(0)
  } finally {
    release.resolve()
  }
})

test("prints the empty file summary when the export failed", async ({ page }) => {
  await setupExportTimeline(
    page,
    {
      locale: "ru",
      messages: [
        userMessage([userText("Выгрузи отчёт.")]),
        assistantMessage([
          toolPart("prt_failed_export", "loginom_dock_node_apply", "error", exportRequest),
          textPart("prt_no_files", "Экспорт завершился ошибкой."),
        ]),
      ],
    },
    receipts.empty,
  )
  await expect(page.getByText("Экспорт завершился ошибкой.", { exact: true })).toBeVisible()
  await expect(page.getByText("Файлы не создавались", { exact: true })).toBeVisible()
  await expect(page.getByRole("group", { name: report.name })).toHaveCount(0)
})

for (const { output, label, scenario } of [
  {
    output: receipts.emptyIncomplete,
    label: "Список файлов этого хода неполный",
    scenario: "without recorded files",
  },
  {
    output: receipts.singleIncomplete,
    label: "Список файлов этого хода неполный",
    scenario: "with a recorded file",
  },
]) {
  test(`marks an incomplete export journal ${scenario}`, async ({ page }) => {
    await setupExportTimeline(
      page,
      {
        locale: "ru",
        messages: [userMessage(), assistantMessage([confirmed("prt_export"), answer()])],
      },
      output,
    )

    await expect(page.getByText(label, { exact: true })).toBeVisible({ timeout: 5000 })
    await expect(page.getByText("Файлы не создавались", { exact: true })).toHaveCount(0)
    await expect(page.getByRole("group", { name: report.name })).toBeVisible()
  })
}

test("omits the file summary and card for a table sample", async ({ page }) => {
  await setupExportTimeline(
    page,
    {
      locale: "ru",
      messages: [
        userMessage([userText("Прочитай образец.")]),
        assistantMessage([
          toolPart(
            "prt_sample",
            "loginom_dock_node_read",
            "completed",
            {},
            {
              metadata: { outputFiles: [localFile] },
            },
          ),
          toolPart("prt_other_resume", "loginom_dock_node_resume", "error", { operation_id: "unrelated" }),
          textPart("prt_sample_answer", "Прочитал образец."),
        ]),
      ],
    },
    receipts.emptyIncomplete,
  )
  await expect(page.getByText("Прочитал образец.", { exact: true })).toBeVisible()
  await expect(page.getByText(/Файлы этого хода|Файлы не создавались|Список файлов этого хода неполный/)).toHaveCount(0)
  await expect(page.getByRole("group", { name: report.name })).toHaveCount(0)
})

test("focus rechecks a local file without detaching the timeline or resetting scroll", async ({ page }) => {
  let checks = 0
  const pending = Promise.withResolvers<void>()
  await page.route("**/e2e/reveal-path", async (route) => {
    checks += 1

    if (checks === 1) return route.fulfill({ status: 204 })
    await pending.promise
    await route.fulfill({ status: 404 })
  })
  await setupExportTimeline(page, {
    desktopReveal: true,
    locale: "ru",
    seedHistory: true,
    reducedMotion: true,
    viewport: { width: 1280, height: 720 },
    messages: [userMessage(), assistantMessage([confirmed("prt_export"), answer()])],
  })
  const card = page.getByRole("group", { name: report.name })
  const button = card.getByRole("button", { name: "Скачать", exact: true })
  await expect(button).toBeEnabled()
  const scroller = timeline(page)
  await scroller.hover()
  const beforeScroll = await scroller.evaluate((element) => element.scrollTop)
  await page.mouse.wheel(0, -150)
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeLessThan(beforeScroll)

  const position = await scroller.evaluate((element) => {
    element.dataset.detached = "false"
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.removedNodes) if (node.contains(element)) element.dataset.detached = "true"
    }).observe(document.body, { childList: true, subtree: true })

    return element.scrollTop
  })

  expect(position).toBeGreaterThan(0)

  try {
    await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")))
    await expect.poll(() => checks).toBe(2)
    await expect(button).toBeEnabled()
    expect(await scroller.evaluate((element) => element.scrollTop)).toBe(position)
  } finally {
    pending.resolve()
  }

  await expect(button).toBeDisabled()
  await expect(card.getByText(report.name, { exact: true })).toBeVisible()
  await expect(card).toHaveCount(1)
  await expect(scroller).toHaveAttribute("data-detached", "false")
  expect(await scroller.evaluate((element) => element.scrollTop)).toBe(position)
})
