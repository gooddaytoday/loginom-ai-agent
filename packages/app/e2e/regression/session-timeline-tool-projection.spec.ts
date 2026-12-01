import { expect, test } from "@playwright/test"
import type { OpenCodeEvent, SessionMessageInfo } from "@opencode/client/promise"
import { timelinePresets } from "@opencode/session-ui/timeline/detail"
import { Schema } from "effect"
import stepReceipts from "../fixtures/loginom-feed-receipts.json" with { type: "json" }
import nodeOutput from "../fixtures/loginom-node-output.json" with { type: "json" }
// Captured from the projection functions in #1471 (c67339391b) and #1504 (e887158b27).
import loginomReceipts from "../utils/loginom-feed-receipts.json" with { type: "json" }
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
  userMessage,
  userText,
} from "../utils/timeline"

test("keeps shell and question failures in their Used group", async ({ page }) => {
  const shellID = "prt_transition_error_shell"
  const questionID = "prt_transition_error_question"

  const timeline = await setupTimeline(page, {
    settings: { timelineDetail: timelinePresets[2].value },
    messages: [
      userMessage(),
      assistantMessage(
        [
          toolPart(shellID, "shell", "streaming", { command: "exit 1" }),
          toolPart(questionID, "question", "streaming", questionInput()),
        ],
        { completed: false },
      ),
    ],
  })

  const group = page.locator('[data-component="collapsed-tool-group"]')
  const used = group.locator(':scope > [data-component="collapsible"] > [data-slot="collapsible-trigger"]')
  await used.click()
  await expect(page.locator(`[data-timeline-part-id="${questionID}"]`)).toHaveCount(0)
  await timeline.send(partUpdated(toolPart(shellID, "shell", "running", { command: "exit 1" })))
  await expect(page.locator(`[data-timeline-part-id="${shellID}"]`)).toContainText("exit 1")
  await timeline.send(partUpdated(toolPart(questionID, "question", "running", questionInput())))
  await expect(page.locator(`[data-timeline-part-id="${questionID}"]`)).toHaveCount(0)
  await timeline.send(
    partUpdated(
      toolPart(
        shellID,
        "shell",
        "completed",
        { command: "exit 1" },
        { output: "Command exited 1", metadata: { exit: 1 } },
      ),
    ),
  )
  await timeline.send(
    partUpdated(
      toolPart(questionID, "question", "error", questionInput(), { error: "The user dismissed this question" }),
    ),
  )

  await expect(group).toHaveAttribute("data-timeline-part-ids", `${shellID},${questionID}`)
  await expect(used).toHaveAttribute("aria-expanded", "true")
  const shell = group.locator(`[data-timeline-part-id="${shellID}"]`)
  await expect(shell.locator('[data-slot="collapsible-trigger"]')).toHaveAttribute("aria-expanded", "false")
  await shell.locator('[data-slot="collapsible-trigger"]').click()
  await expect(shell).toContainText("Command exited 1")
  const question = group.locator(`[data-timeline-part-id="${questionID}"]`)
  await expect(question).toContainText(/dismissed/i)
})

test("keeps rendering when a plugin tool reports progress metadata that is not an object", async ({ page }) => {
  const toolID = "prt_plugin_progress"
  const input = { prompt: "a cat" }

  const timeline = await setupTimeline(page, {
    messages: [
      userMessage(),
      assistantMessage([toolPart(toolID, "plugin_imagegen", "running", input)], { completed: false }),
    ],
  })

  await page
    .locator(
      '[data-component="collapsed-tool-group"] > [data-component="collapsible"] > [data-slot="collapsible-trigger"]',
    )
    .click()
  await timeline.waitForPart(toolID)

  const progress = partUpdated(
    toolPart(toolID, "plugin_imagegen", "running", input, { metadata: { status: "x" } }),
  ).find((event) => event.type === "session.tool.progress")!

  // Plugin tools are untyped at runtime, and the server forwards progress metadata as sent, so the
  // frame is written raw to skip the harness's event validation.
  await timeline.transport.writeRaw(
    `data: ${JSON.stringify({ ...progress, data: { ...progress.data, metadata: "polling" } })}\n\n`,
  )
  await timeline.send(partUpdated(textPart("prt_plugin_progress_text", "Still polling the image task.")))

  await expect(page.getByText("Still polling the image task.")).toBeVisible()
  await expect(page.locator(`[data-timeline-part-id="${toolID}"]`)).toBeVisible()
  await expect(page.getByRole("heading", { name: "Something went wrong" })).toHaveCount(0)
})

function questionInput() {
  return { questions: [{ header: "Stability", question: "Keep it stable?", options: [] }] }
}

function at<Event extends OpenCodeEvent>(event: Event, created: number) {
  return { ...event, created }
}

const loginomPlan = [
  { content: "Прочитать таблицу", status: "completed" },
  { content: "Собрать сценарий", status: "in_progress" },
  { content: "Сохранить пакет", status: "pending" },
  { content: "Открыть результат", status: "pending" },
]

function loginomRead() {
  return toolPart(
    "prt_loginom_read",
    "loginom_dock_node_read",
    "completed",
    {},
    {
      metadata: { loginom: loginomReceipts.read },
    },
  )
}

function loginomSave() {
  return toolPart(
    "prt_loginom_save",
    "loginom_dock_action_run",
    "completed",
    {},
    {
      metadata: { loginom: Schema.decodeUnknownSync(Schema.MutableJson)(stepReceipts.save) },
    },
  )
}

function loginomExport() {
  return toolPart(
    "prt_loginom_export",
    "loginom_dock_node_apply",
    "completed",
    {},
    {
      metadata: { loginom: loginomReceipts.export },
    },
  )
}

for (const [width, newTimeline] of [
  [1280, false],
  [390, true],
] as const) {
  test(`Loginom live plan at ${width}px`, async ({ page }, testInfo) => {
    const timeline = await setupTimeline(page, {
      locale: "ru",
      viewport: { width, height: 850 },
      settings: { newTimeline, timelineDetail: timelinePresets[2].value },
      messages: [
        userMessage([userText("Построй сценарий ABC-анализа по продажам.")]),
        assistantMessage([toolPart("prt_loginom_todo", "todowrite", "completed", { todos: loginomPlan })], {
          completed: false,
        }),
      ],
    })

    const plan = page.getByRole("list", { name: "План", exact: true })
    await expect(plan.getByRole("listitem")).toHaveText([
      /✓.*Прочитать таблицу/,
      /●.*Собрать сценарий/,
      /○.*Сохранить пакет/,
    ])
    await expect(plan.getByText("Собрать сценарий")).toHaveAttribute("aria-current", "step")
    const step = "prt_loginom_read"
    await timeline.send(partUpdated(toolPart(step, "loginom_dock_node_read", "running", {})))
    await expect(page.locator(`[data-timeline-part-ids="${step}"], [data-timeline-part-id="${step}"]`)).toHaveCount(1)
    await expect(plan.getByText("Собрать сценарий")).toHaveAttribute("aria-current", "step")
    await expect(page.getByRole("button", { name: /^Работал / })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath(`loginom-plan-${width}.png`), animations: "disabled" })
  })

  test(`Loginom waits for execution to finish after a delivered correction at ${width}px`, async ({
    page,
  }, testInfo) => {
    const correctionID = "msg_loginom_correction"
    const correction = "Используй регион вместо категории."
    const initialTask = "Собрать сценарий по категориям"
    const nextTask = "Пересобрать сценарий по регионам"

    const previousIdle = {
      id: "msg_loginom_previous_idle",
      type: "idle",
      outcome: "succeeded",
      time: { created: 1699999999000 },
    } as const

    const timeline = await setupTimeline(page, {
      locale: "ru",
      viewport: { width, height: 850 },
      reducedMotion: true,
      settings: { newTimeline, timelineDetail: timelinePresets[2].value },
      sessionStatus: { [sessionID]: { type: "busy" } },
      sessions: [session({ time: { ...session().time, busy: 1700000000000 } })],
      sessionMessages: [
        ...(newTimeline ? [previousIdle] : []),
        userMessage([userText("Построй сценарий ABC-анализа по продажам.")]),
        assistantMessage(
          [
            toolPart("prt_loginom_initial_plan", "todowrite", "completed", {
              todos: [{ content: initialTask, status: "in_progress" }],
            }),
            loginomRead(),
            loginomExport(),
          ],
          { created: 1700000012000 },
        ),
      ],
    })

    const summary = page.getByRole("button", { name: /^Работал / })
    const read = page.locator('[data-timeline-part-id="prt_loginom_read"]')
    const plan = page.getByRole("list", { name: "План", exact: true })
    const correctionMessage = page.getByText(correction, { exact: true })

    await expect(plan.getByText(initialTask)).toHaveAttribute("aria-current", "step")
    await expect(read).toBeVisible()
    await expect(summary).toHaveCount(0)

    await timeline.send(
      inboxEnqueued({
        sessionID,
        inboxID: correctionID,
        item: { type: "user", payload: { text: correction }, delivery: "steer" },
      }),
    )
    await expect(correctionMessage).toBeVisible()
    await expect(summary).toHaveCount(0)

    const next = assistantMessage([], {
      id: "msg_loginom_corrected_step",
      parentID: correctionID,
      created: 1700000034000,
    })

    await timeline.send([
      at(inboxDelivered({ sessionID, inboxID: correctionID }), 1700000020000),
      stepStarted(next),
      ...partUpdated({ ...loginomSave(), messageID: next.id }),
      at(messageUpdated(next), 1700000036000),
    ])
    await expect(page.getByText("Сохранил «ABC-анализ.lgp» в /user", { exact: true })).toBeVisible()
    await expect(plan.getByText(initialTask)).toHaveAttribute("aria-current", "step")
    await page.screenshot({ path: testInfo.outputPath(`loginom-steer-plan-${width}.png`), animations: "disabled" })

    const updated = assistantMessage([], { id: "msg_loginom_updated_plan", parentID: correctionID, created: 1700000036000 })

    await timeline.send([
      stepStarted(updated),
      ...partUpdated({
        ...toolPart("prt_loginom_corrected_plan", "todowrite", "completed", {
          todos: [{ content: nextTask, status: "in_progress" }],
        }),
        messageID: updated.id,
      }),
      at(messageUpdated(updated), 1700000037000),
    ])

    await expect(plan.getByText(nextTask)).toHaveAttribute("aria-current", "step")
    await expect(correctionMessage).toBeInViewport()
    await expect(summary).toHaveCount(0)
    await expect(read).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`loginom-steer-working-${width}.png`), animations: "disabled" })

    await timeline.send(at(status("idle"), 1700000037000))

    const exported = page.locator('[data-timeline-part-id="prt_loginom_export"]')
    const save = page.locator('[data-timeline-part-id="prt_loginom_save"]')

    await expect(summary).toHaveText([
      "Работал 37 с · прочитал результат узла «Продажи», выгрузил «ABC-анализ.csv», сохранил «ABC-анализ.lgp» в /user",
    ])
    await expect(summary).toHaveAttribute("aria-expanded", "false")
    await expect(plan).toHaveCount(0)
    await expect(read.getByText("0 строк", { exact: true })).toBeVisible()
    await expect(exported).toHaveCount(0)
    await expect(save).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath(`loginom-steer-completed-${width}.png`), animations: "disabled" })

    await summary.click()
    await expect(exported).toBeVisible()
    await expect(save).toBeVisible()
    await summary.click()
    await expect(read.getByText("0 строк", { exact: true })).toBeVisible()
    await expect(exported).toHaveCount(0)
    await expect(save).toHaveCount(0)
  })

  for (const outcome of ["succeeded", "failed"] as const) {
    test(`Loginom restores older history using a matching busy time after ${outcome} at ${width}px`, async ({
      page,
    }, testInfo) => {
      const timelineStart = 1700000000000
      const executionStart = timelineStart + 120000
      const terminalTime = executionStart + 37000

      await setupTimeline(page, {
        locale: "ru",
        viewport: { width, height: 850 },
        reducedMotion: true,
        settings: { newTimeline, timelineDetail: timelinePresets[2].value },
        sessions: [session({ time: { ...session().time, busy: executionStart } })],
        sessionMessages: [
          userMessage([userText("Прочитай результат предыдущего сценария.")]),
          assistantMessage([loginomRead()], { created: timelineStart + 12000 }),
          userMessage([userText("Сохрани пакет.")], { id: "msg_loginom_old_save", created: executionStart }),
          assistantMessage([loginomSave()], { id: "msg_loginom_old_save_step", created: terminalTime - 1000 }),
          {
            id: "msg_loginom_old_idle",
            type: "idle",
            outcome,
            error: outcome === "failed" ? { type: "provider.error", message: "Failed to settle old turn" } : undefined,
            time: { created: terminalTime },
          },
        ],
      })

      const labels = ["Работал 13 с · прочитал результат узла «Продажи»"]

      if (outcome === "succeeded") labels.push("Работал 37 с · сохранил «ABC-анализ.lgp» в /user")

      await expect(page.getByRole("button", { name: /^Работал / })).toHaveText(labels)
      await page.screenshot({
        path: testInfo.outputPath(`loginom-old-marker-${outcome}-${width}.png`),
        animations: "disabled",
      })
    })

    for (const hasStart of [false, true]) {
      test(`Loginom reopens an old corrected ${outcome} execution with start=${hasStart} at ${width}px`, async ({
        page,
      }, testInfo) => {
        const startedAt = 1700000000000
        const laterStart = startedAt + 60000
        const reply = "Пакет сохранён с поправкой."
        const error = "Не удалось завершить ход после поправки."

        await setupTimeline(page, {
          locale: "ru",
          viewport: { width, height: 850 },
          reducedMotion: true,
          settings: { newTimeline, timelineDetail: timelinePresets[2].value },
          sessions: [session({ time: { ...session().time, busy: laterStart } })],
          sessionMessages: [
            userMessage([userText("Прочитай результат узла.")], { created: startedAt }),
            assistantMessage([loginomRead()], { created: startedAt + 12000 }),
            userMessage([userText("Поправка. Сохрани пакет.")], {
              id: "msg_loginom_old_steer",
              created: startedAt + 20000,
            }),
            assistantMessage(
              outcome === "succeeded" ? [loginomSave(), textPart("prt_loginom_old_reply", reply)] : [loginomSave()],
              { id: "msg_loginom_old_corrected_step", created: startedAt + 36000 },
            ),
            {
              id: "msg_loginom_old_corrected_idle",
              type: "idle",
              outcome,
              metadata: hasStart ? { executionStartedAt: startedAt } : undefined,
              error: outcome === "failed" ? { type: "provider.error", message: error } : undefined,
              time: { created: startedAt + 37000 },
            },
            userMessage([userText("Выгрузи результат.")], { id: "msg_loginom_later_export", created: laterStart }),
            assistantMessage([loginomExport()], { id: "msg_loginom_later_step", created: laterStart + 8000 }),
            {
              id: "msg_loginom_later_idle",
              type: "idle",
              outcome: "succeeded",
              metadata: { executionStartedAt: laterStart },
              time: { created: laterStart + 9000 },
            },
          ],
        })

        const summaries = page.getByRole("button", { name: /^Работал / })
        const labels = ["Работал 9 с · выгрузил «ABC-анализ.csv»"]
        const read = page.locator('[data-timeline-part-id="prt_loginom_read"]')
        const save = page.locator('[data-timeline-part-id="prt_loginom_save"]')

        if (hasStart && outcome === "succeeded")
          labels.unshift("Работал 37 с · прочитал результат узла «Продажи», сохранил «ABC-анализ.lgp» в /user")

        await expect(summaries).toHaveText(labels)
        await expect(page.getByText(outcome === "failed" ? error : reply, { exact: true })).toBeVisible()

        if (hasStart && outcome === "succeeded") await summaries.first().click()

        await expect(read).toBeVisible()
        await expect(save).toBeVisible()
        await page.screenshot({
          path: testInfo.outputPath(`loginom-reopened-${outcome}-${hasStart}-${width}.png`),
          animations: "disabled",
        })
      })
    }

    test(`Loginom preserves markerless history after the first ${outcome} execution at ${width}px`, async ({
      page,
    }, testInfo) => {
      const started = 1700000120000
      const legacyLabel = "Работал 13 с · прочитал результат узла «Продажи»"
      const newLabel = "Работал 37 с · сохранил «ABC-анализ.lgp» в /user"

      const next = assistantMessage([], { id: "msg_loginom_first_execution_step", created: started + 36000 })

      const history: SessionMessageInfo[] = [
        userMessage([userText("Прочитай результат предыдущего сценария.")]),
        assistantMessage([loginomRead()], { created: 1700000012000 }),
      ]

      const storedSession = session({ time: { ...session().time, busy: started } })

      const timeline = await setupTimeline(page, {
        locale: "ru",
        viewport: { width, height: 850 },
        reducedMotion: true,
        settings: { newTimeline, timelineDetail: timelinePresets[2].value },
        sessions: [storedSession],
        sessionMessages: history,
      })

      const summaries = page.getByRole("button", { name: /^Работал / })

      await expect(summaries).toHaveText([legacyLabel])

      const prompt = { sessionID, inboxID: "msg_loginom_first_execution" }

      await timeline.send([
        at(status("busy"), started),
        inboxEnqueued({ ...prompt, item: { type: "user", payload: { text: "Сохрани пакет." }, delivery: "steer" } }),
        at(inboxDelivered(prompt), started),
        stepStarted(next),
        ...partUpdated({ ...loginomSave(), messageID: next.id }),
        at(messageUpdated(next), started + 37000),
      ])
      await expect(page.getByText("Сохрани пакет.", { exact: true })).toBeVisible()
      await expect(summaries).toHaveText([legacyLabel])

      const succeeded = status("idle")

      if (succeeded.type !== "session.execution.succeeded") throw new Error("Expected a successful execution event")

      const terminal = { ...succeeded, created: started + 37000, metadata: { executionStartedAt: started } }

      await timeline.send(
        outcome === "succeeded"
          ? terminal
          : {
              ...terminal,
              type: "session.execution.failed",
              data: { sessionID, error: { type: "provider.error", message: "Test execution failure" } },
            },
      )

      if (outcome === "failed") await expect(page.getByText("Test execution failure", { exact: true })).toBeVisible()

      const labels = outcome === "succeeded" ? [legacyLabel, newLabel] : [legacyLabel]
      await expect(summaries).toHaveText(labels)
      await page.screenshot({
        path: testInfo.outputPath(`loginom-mixed-${outcome}-${width}.png`),
        animations: "disabled",
      })

      storedSession.time.busy = started + 60000

      history.push(
        userMessage([userText("Сохрани пакет.")], { id: prompt.inboxID, created: started }),
        assistantMessage([loginomSave()], { id: next.id, created: next.time.created }),
        {
          id: "msg_loginom_first_execution_idle",
          type: "idle",
          outcome,
          metadata: terminal.metadata,
          time: { created: terminal.created },
        },
      )
      await page.reload()
      await expect(summaries).toHaveText(labels)
    })
  }

  test(`Loginom completed turn at ${width}px`, async ({ page }, testInfo) => {
    const viewport = { width, height: 850 }
    await setupTimeline(page, {
      locale: "ru",
      viewport,
      settings: { newTimeline, timelineDetail: timelinePresets[2].value },
      messages: [
        userMessage([userText("Построй сценарий ABC-анализа по продажам.")]),
        assistantMessage(
          [
            reasoningPart("prt_loginom_thought", "Проверю входные поля и пороги."),
            toolPart(
              "prt_loginom_output",
              "loginom_dock_node_wait",
              "completed",
              {},
              { metadata: { loginom: nodeOutput.sales } },
            ),
            loginomExport(),
            loginomSave(),
            toolPart("prt_loginom_running", "loginom_dock_node_wait", "completed", {}, {
              metadata: { loginom: loginomReceipts.running },
            }),
            toolPart("prt_loginom_pending", "loginom_dock_node_status", "completed", {}, {
              metadata: { loginom: loginomReceipts.regions, loginomPending: true },
            }),
            toolPart("prt_loginom_help", "loginom_dock_action_describe", "completed", {}, {
              output: "Описание действия",
            }),
            textPart(
              "prt_loginom_answer",
              "Готово. Сценарий проверен.\n\n[ABC-анализ.csv](https://example.test/ABC.csv)",
            ),
          ],
          { created: 1700000036000 },
        ),
      ],
    })

    const summary = page.getByRole("button", { name: /^Работал 37 с · / })
    const answer = page.getByText("Готово. Сценарий проверен.")
    const result = page.getByRole("link", { name: "ABC-анализ.csv" })

    const output = page.locator('[data-timeline-part-id="prt_loginom_output"]')
    const step = page.locator('[data-timeline-part-id="prt_loginom_save"]')
    const count = output.getByText("132 строки", { exact: true })

    const running = page.locator('[data-timeline-part-id="prt_loginom_running"]')
    const pending = page.locator('[data-timeline-part-id="prt_loginom_pending"]')
    const help = page.locator('[data-timeline-part-ids="prt_loginom_help"]')
    const helpToggle = help.getByRole("button", { name: /^Использовано/ })

    await expect(summary).toHaveText(
      "Работал 37 с · выполнил узел «Продажи», выгрузил «ABC-анализ.csv», сохранил «ABC-анализ.lgp» в /user",
    )
    await expect(summary).toHaveAttribute("aria-expanded", "false")
    await expect(count).toBeVisible()
    await expect(step).toHaveCount(0)
    await expect(running).toBeVisible()
    await expect(pending).toBeVisible()
    await expect(helpToggle).toBeEnabled()
    await helpToggle.click()
    await expect(help.locator('[data-timeline-part-id="prt_loginom_help"]')).toBeVisible()
    await expect(summary).toHaveAttribute("aria-expanded", "false")
    await expect(count).toBeVisible()
    await expect(step).toHaveCount(0)
    await helpToggle.click()
    await expect(helpToggle).toHaveAttribute("aria-expanded", "false")
    await expect(answer).toBeVisible()
    await expect(result).toBeVisible()
    await expect(page.getByRole("list", { name: "План", exact: true })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath(`loginom-summary-${width}.png`), animations: "disabled" })

    const detail = page.getByRole("group", { name: "Подробность ленты" })
    const detailed = detail.getByRole("button", { name: "Подробно", exact: true })
    const brief = detail.getByRole("button", { name: "Кратко", exact: true })

    await expect(brief).toHaveAttribute("aria-pressed", "true")
    await detailed.click()
    await expect(detailed).toHaveAttribute("aria-pressed", "true")
    await expect(summary).toHaveAttribute("aria-expanded", "true")
    await expect(step).toContainText("Сохранил «ABC-анализ.lgp» в /user")
    await expect(result).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`loginom-detailed-${width}.png`), animations: "disabled" })

    await brief.click()
    await expect(brief).toHaveAttribute("aria-pressed", "true")
    await page.reload()
    await expect(summary).toHaveAttribute("aria-expanded", "false")
    await expect(count).toBeVisible()
    await expect(step).toHaveCount(0)
    await summary.focus()
    await summary.press("Enter")
    await expect(summary).toHaveAttribute("aria-expanded", "true")
    await expect(step).toBeVisible()
    await expect(answer).toBeVisible()
    await expect(result).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`loginom-expanded-${width}.png`), animations: "disabled" })

    await page.reload()
    await expect(summary).toHaveAttribute("aria-expanded", "true")
    await summary.click()
    await expect(summary).toHaveAttribute("aria-expanded", "false")
    await expect(count).toBeVisible()
    await expect(step).toHaveCount(0)
    await expect(running).toBeVisible()
    await expect(pending).toBeVisible()
    await expect(helpToggle).toBeVisible()
    await expect(answer).toBeVisible()
    await expect(result).toBeVisible()
  })
}

test("a shell notice locates its call without expanding the Loginom summary", async ({ page }) => {
  await setupTimeline(page, {
    sessionMessages: [
      userMessage(),
      assistantMessage([
        loginomRead(),
        toolPart(
          "prt_loginom_shell",
          "shell",
          "completed",
          { command: "bun serve.ts" },
          {
            output: "listening",
            metadata: { shellID: "shell_loginom", status: "running" },
          },
        ),
      ]),
      {
        id: "msg_1002_shell_finished",
        type: "synthetic",
        text: '<shell id="shell_loginom" state="completed" command="bun serve.ts">\nlistening\n</shell>',
        description: "bun serve.ts",
        metadata: { source: "shell", shellID: "shell_loginom", state: "completed" },
        time: { created: 1700000003000 },
      },
    ],
  })

  const summary = page.getByRole("button", { name: /^Worked / })
  const notice = page.getByRole("button", { name: /^Shell finished/ })
  const call = page.locator('[data-timeline-part-id="prt_loginom_shell"]')

  await expect(summary).toHaveAttribute("aria-expanded", "false")
  await expect(call).toHaveCount(0)
  await notice.click()
  await expect(call).toBeInViewport()
  await expect(summary).toHaveAttribute("aria-expanded", "false")
})

test("a Loginom help call without a receipt does not create a turn summary", async ({ page }) => {
  await setupTimeline(page, {
    settings: { timelineDetail: timelinePresets[2].value },
    messages: [
      userMessage([userText("Describe the available action.")]),
      assistantMessage([
        toolPart("prt_loginom_help_only", "loginom_dock_action_describe", "completed", {}, {
          output: "Action documentation",
        }),
        textPart("prt_loginom_help_reply", "Here is the action description."),
      ]),
    ],
  })

  const activity = page.locator('[data-timeline-part-ids="prt_loginom_help_only"]')
  await expect(activity).toBeVisible()
  await expect(page.getByText("Here is the action description.")).toBeVisible()
  await expect(page.getByRole("button", { name: /^Worked / })).toHaveCount(0)
})

test("an OpenCode turn keeps its native tools and reply", async ({ page }) => {
  await setupTimeline(page, {
    messages: [
      userMessage([userText("Read the notes.")]),
      assistantMessage([
        toolPart("prt_native_read", "read", "completed", { path: "notes.md" }),
        textPart("prt_native_reply", "The notes are ready."),
      ]),
    ],
  })

  const tools = page.locator('[data-timeline-part-ids="prt_native_read"]')
  await expect(tools.getByRole("button")).toHaveAccessibleName(/read/i)
  await expect(page.getByText("The notes are ready.")).toBeVisible()
  await expect(page.getByRole("button", { name: /^Worked / })).toHaveCount(0)
})
