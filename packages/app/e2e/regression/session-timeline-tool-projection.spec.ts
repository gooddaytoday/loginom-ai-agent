import { decodeLoginomMetadata } from "@loginom-ai-agent/loginom-agent/loginom-metadata"
import { expect, test } from "@playwright/test"
import type { JsonValue, OpenCodeEvent, SessionMessageInfo } from "@opencode/client/promise"
import { timelinePresets } from "@opencode/session-ui/timeline/detail"
import { Schema } from "effect"
import stepReceipts from "../fixtures/loginom-feed-receipts.json" with { type: "json" }
import nodeOutput from "../fixtures/loginom-node-output.json" with { type: "json" }
// Captured from the projection functions in #1471 (c67339391b) and #1504 (e887158b27).
import loginomReceipts from "../utils/loginom-feed-receipts.json" with { type: "json" }
import { sessionHref } from "../utils/app"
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
import { mockWorkspace } from "../utils/workspace"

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

  test(`Loginom folds every ordinary step in a long completed turn at ${width}px`, async ({ page }, testInfo) => {
    const labels = ["Альфа", "Бета", "Гамма", "Дельта", "Омега", "Альфа"]

    await setupTimeline(page, {
      locale: "ru",
      viewport: { width, height: 850 },
      settings: { newTimeline, timelineDetail: timelinePresets[2].value },
      messages: [
        userMessage(),
        assistantMessage(
          labels.map((label, index) =>
            toolPart(`prt_loginom_long_read_${index}`, "loginom_dock_node_read", "completed", {}, {
              metadata: {
                loginom: {
                  ...loginomReceipts.regions,
                  operationId: `read-${index}`,
                  node: { ...loginomReceipts.regions.node, guid: `node-${label}`, label },
                },
              },
            }),
          ),
          { created: 1700000036000 },
        ),
      ],
    })

    const summary = page.getByRole("button", { name: /^Работал 37 с · / })
    const steps = page.getByText(/^Прочитал результат узла «/)

    await expect(summary).toHaveText(
      "Работал 37 с · прочитал результат узла «Альфа», прочитал результат узла «Бета», прочитал результат узла «Гамма», прочитал результат узла «Дельта», …",
    )
    await expect(summary).toHaveAttribute("aria-expanded", "false")
    await expect(steps).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath(`loginom-long-summary-${width}.png`), animations: "disabled" })

    await summary.click()
    await expect(summary).toHaveAttribute("aria-expanded", "true")
    await expect(steps).toHaveText(labels.map((label) => `Прочитал результат узла «${label}»`))
    await page.screenshot({ path: testInfo.outputPath(`loginom-long-expanded-${width}.png`), animations: "disabled" })

    await summary.click()
    await expect(steps).toHaveCount(0)
  })

  test(`Loginom completed turn at ${width}px`, async ({ page }, testInfo) => {
    const viewport = { width, height: 850 }

    const response = assistantMessage(
      [
        reasoningPart("prt_loginom_thought", "Проверю входные поля и пороги."),
        toolPart(
          "prt_loginom_output",
          "loginom_dock_node_wait",
          "completed",
          {},
          { metadata: { loginom: nodeOutput.sales } },
        ),
        toolPart("prt_loginom_export", "loginom_dock_node_apply", "completed", {}, {
          metadata: {
            loginom: {
              ...loginomReceipts.export,
              manualEdits: {
                edits: [{ kind: "node_renamed", guid: "sales", from: "Sales", to: "Продажи" }],
                omitted: 0,
              },
            },
          },
        }),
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
    )

    response.metadata = { ...response.metadata, instructionSources: ["api/loginom-profile"] }

    await setupTimeline(page, {
      locale: "ru",
      viewport,
      settings: { newTimeline, timelineDetail: timelinePresets[2].value },
      sessionMessages: [
        userMessage([userText("Построй сценарий ABC-анализа по продажам.")]),
        response,
        {
          id: "msg_loginom_permission_denied",
          type: "system",
          text: "Вы отклонили доступ к пакету.",
          metadata: { notice: "permission-replied" },
          time: { created: 1700000036500 },
        },
      ],
    })

    const summary = page.getByRole("button", { name: /^Работал 37 с · / })
    const answer = page.getByText("Готово. Сценарий проверен.")
    const result = page.getByRole("link", { name: "ABC-анализ.csv" })
    const manualEdit = page.getByText("Учёл ваши правки в Loginom", { exact: true })
    const permission = page.getByText("Вы отклонили доступ к пакету.", { exact: true })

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
    await expect(page.getByText("Учёл ваши инструкции", { exact: true })).toBeVisible()
    await expect(page.getByText("Работал 37 с", { exact: true })).toHaveCount(0)
    await expect(manualEdit).toBeVisible()
    await expect(permission).toBeVisible()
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

const readTool = "loginom_dock_node_read"

const writeTool = "loginom_dock_node_apply"

const decodeRetry = Schema.decodeUnknownSync(
  Schema.Struct({
    id: Schema.String,
    text: Schema.String,
    metadata: Schema.Struct({
      displayText: Schema.String,
      loginomRetry: Schema.String,
      loginomRetryMessage: Schema.optional(Schema.String),
      comments: Schema.mutable(Schema.Array(Schema.String)),
      attachments: Schema.mutable(Schema.Array(Schema.String)),
    }),
  }),
)

const readyConnection = {
  ok: true,
  value: {
    revision: 1,
    generation: 2,
    state: "ready",
    failed: false,
    url: "https://loginom.test/",
    username: "operator",
    folder: "/user",
    hasPassword: true,
  },
}

test("Loginom: a retry with a new operation ID needs a matching terminal receipt", async ({ page, context }) => {
  const secret = "Bearer must-not-copy /private/example.lgp password=do-not-copy"
  const input = { source_operation_id: "configure-orders", execution: "existing", read: { ports: [0] } }
  const node = { guid: "orders", label: "Orders", type: "imports.text" }

  const failedRead = (attempt: number) =>
    toolPart(
      attempt === 1 ? "prt_loginom_read_first" : "prt_loginom_read_second",
      readTool,
      "error",
      { ...input, read: attempt === 1 ? undefined : input.read, operation_id: `read-${attempt}` },
      {
        error: secret,
        metadata: {
          loginom: {
            v: 1,
            operationId: `read-${attempt}`,
            kind: "read",
            state: "settled",
            status: "FAILED",
            phase: "read",
            node,
            readSelection: { ports: [0], variablePorts: [] },
          },
        },
      },
    )

  const history: SessionMessageInfo[] = [
    userMessage(),
    assistantMessage([failedRead(1)]),
    assistantMessage(
      [failedRead(2), toolPart("prt_inventory_read", readTool, "completed", { source_operation_id: "inventory" })],
      { id: "msg_loginom_parallel_step" },
    ),
  ]

  let retries = 0
  let retryID: string | undefined
  await context.grantPermissions(["clipboard-read", "clipboard-write"])

  const timeline = await setupTimeline(page, {
    locale: "ru",
    viewport: { width: 1280, height: 860 },
    tabs: [sessionID],
    pageMessages: () => ({ items: history }),
    onRpc: ({ rpcID, method }) =>
      rpcID === "loginom.connection" && method === "probe" ? { output: { reachable: true } } : undefined,
    onPrompt({ body }) {
      retries++
      const prompt = decodeRetry(body)
      retryID = prompt.id
      expect(prompt.text).toContain(readTool)
      expect(prompt.metadata.displayText).toBe("Запрос на повтор отправлен")
      expect(prompt.metadata.loginomRetry).toBe("prt_loginom_read_second")
      expect(prompt.metadata.loginomRetryMessage).toBe("msg_loginom_parallel_step")
      const retryMessage = userMessage([], { id: prompt.id, created: 1700000004000 })
      retryMessage.text = prompt.text
      retryMessage.metadata = prompt.metadata
      history.push(retryMessage)
    },
  })

  const block = page.locator("section").filter({ has: page.getByRole("heading", { name: "Шаг не выполнен" }) })
  const retry = block.getByRole("button", { name: "Повторить шаг" })
  await expect(retry).toBeEnabled()
  await expect(retry).toBeInViewport()

  const attention = page
    .locator("[data-titlebar-tab]:visible")
    .getByRole("img", { name: "Шаг Loginom требует внимания" })

  await expect(attention).toBeVisible()
  await block.getByRole("button", { name: "Скопировать текст ошибки" }).click()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("LOGINOM_READ_FAILED: Loginom не завершил чтение после двух попыток.")
  await page.screenshot({ path: test.info().outputPath("step-failed-1280.png"), animations: "disabled" })

  const response = page.waitForResponse(
    (candidate) => new URL(candidate.url()).pathname === `/api/session/${sessionID}/prompt`,
  )

  await retry.click()
  expect((await response).ok()).toBe(true)
  expect(retries).toBe(1)
  const pending = page.getByText("Ждём результат повтора…", { exact: true })
  const succeeded = page.getByText("Вы повторили шаг", { exact: true })
  await expect(pending).toBeVisible()
  await expect(succeeded).toHaveCount(0)
  await expect(attention).toBeVisible()
  await page.reload()
  await expect(page.getByText("Запрос на повтор отправлен", { exact: true })).toBeVisible()
  await expect(pending).toBeVisible()
  await expect(attention).toBeVisible()

  const result = (metadata: Record<string, JsonValue>, execution = input.execution, poll?: Record<string, JsonValue>) =>
    assistantMessage(
      [
        toolPart(
          "prt_loginom_read_retry",
          readTool,
          "completed",
          { ...input, execution, operation_id: "new-read", budget_ms: 10_000 },
          { metadata },
        ),
        ...(poll
          ? [
              toolPart(
                "prt_loginom_read_poll",
                "loginom_dock_node_wait",
                "completed",
                { operation_id: "new-read" },
                { metadata: poll },
              ),
            ]
          : []),
      ],
      { id: "msg_loginom_retried", parentID: retryID, created: 1700000005000 },
    )

  const receipt = { v: 1, operationId: "new-read", kind: "read", phase: "read", node }
  const running = { loginomPending: true, loginom: { ...receipt, state: "running" } }
  const completed = { loginom: { ...receipt, state: "settled", status: "SUCCEEDED" } }
  history.push(result(running))
  await page.reload()
  await expect(pending).toBeVisible()
  await expect(succeeded).toHaveCount(0)
  await expect(attention).toBeVisible()

  const unconfirmed = page.getByText("После повтора выполнение шага не подтверждено.")

  for (const unrelated of [
    result({}),
    result({ loginom: { ...completed.loginom, node: { ...node, guid: "another-node" } } }),
    result({ loginom: { ...completed.loginom, kind: "execute" } }),
    result(completed, "execute"),
  ]) {
    history[history.length - 1] = unrelated
    await page.reload()
    await expect(unconfirmed).toBeVisible()
    await expect(succeeded).toHaveCount(0)
    await expect(attention).toBeVisible()
  }

  history[history.length - 1] = result(running, "existing", completed)
  await page.reload()
  await expect(succeeded).toBeVisible()
  const receiptRow = page.locator('[data-timeline-part-id="prt_loginom_read_poll"]')
  await expect(receiptRow.getByText("Вы повторили шаг", { exact: true })).toBeVisible()
  await expect(block).toHaveCount(0)
  await expect(attention).toHaveCount(0)

  const followUp = "Следующее сообщение после повтора"
  const followUpID = "msg_loginom_follow_up"
  history.push(userMessage([userText(followUp)], { id: followUpID, created: 1700000007000 }))
  await timeline.send([
    inboxEnqueued({
      sessionID,
      inboxID: followUpID,
      item: { type: "user", delivery: "queue", payload: { text: followUp } },
    }),
    inboxDelivered({ sessionID, inboxID: followUpID }),
  ])
  await expect(page.getByText(followUp, { exact: true })).toBeVisible()
  await expect(receiptRow.getByText("Вы повторили шаг", { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByText(followUp, { exact: true })).toBeVisible()
  await expect(receiptRow.getByText("Вы повторили шаг", { exact: true })).toBeVisible()
  await expect(succeeded).toHaveCount(1)
})

test("Loginom: retry waits for a live connection even when Host status is ready", async ({ page }, testInfo) => {
  let reachable = false
  let probes = 0
  const prompts: string[] = []

  await setupTimeline(page, {
    locale: "ru",
    viewport: { width: 390, height: 844 },
    messages: [
      userMessage(),
      assistantMessage([
        toolPart("prt_connection_read_first", readTool, "error", {}),
        toolPart("prt_connection_read_second", readTool, "error", {}),
      ]),
    ],
    onRpc({ rpcID, method }) {
      if (rpcID !== "loginom.connection") return

      if (method === "status") return { output: readyConnection }

      if (method !== "probe") return

      probes++

      return { output: { reachable } }
    },
    onPrompt: ({ body }) => void prompts.push(decodeRetry(body).metadata.loginomRetry),
  })

  const retry = page.getByRole("button", { name: "Повторить шаг", exact: true })
  const check = page.getByRole("button", { name: "Проверить подключение", exact: true })

  await expect(page.getByText("Loginom пока не готов.", { exact: true })).toBeVisible()
  await expect(retry).toBeDisabled()
  await page.screenshot({ path: testInfo.outputPath("loginom-disconnected-390.png") })

  const checkedBefore = probes
  await check.click()
  await expect.poll(() => probes).toBeGreaterThan(checkedBefore)
  await expect(page.getByText("Loginom пока не готов.", { exact: true })).toBeVisible()
  await expect(retry).toBeDisabled()
  expect(prompts).toEqual([])

  reachable = true
  await check.click()
  await expect(page.getByText("Loginom отвечает.", { exact: true })).toBeVisible()
  await expect(retry).toBeEnabled()
  reachable = false
  await retry.click()
  await expect(page.getByText("Loginom пока не готов.", { exact: true })).toBeVisible()
  await expect(retry).toBeDisabled()
  expect(prompts).toEqual([])

  reachable = true
  await check.click()
  await expect(retry).toBeEnabled()
  const beforeRetry = probes
  await retry.click()
  await expect.poll(() => prompts).toEqual(["prt_connection_read_second"])
  expect(probes).toBeGreaterThan(beforeRetry)
})

for (const count of [1, 2]) {
  test(`Loginom: unknown Execute needs a check after ${count} failure(s)`, async ({ page }) => {
    const operationId = "execute-unknown"

    const loginom = Schema.decodeUnknownSync(Schema.MutableJson)(
      decodeLoginomMetadata(undefined, undefined, {
        operationId,
        state: "settled",
        step: {
          outcome: "check_required",
          reason: "unknown_write",
          retryAvailable: false,
          persistence: "unknown",
          save: null,
        },
      }),
    )

    let checks = 0
    await setupTimeline(page, {
      locale: "ru",
      messages: [
        userMessage(),
        assistantMessage(
          Array.from({ length: count }, (_, attempt) =>
            toolPart(
              `prt_exec_${attempt}`,
              readTool,
              "error",
              { execution: "execute", source_operation_id: "configured-node", operation_id: operationId },
              { metadata: { loginom } },
            ),
          ),
        ),
      ],
      onRpc({ rpcID, method, body }) {
        if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

        if (rpcID !== "loginom.write-outcome" || method !== "check") return

        expect(body).toMatchObject({ input: { sessionID, operationId } })
        checks++

        return { output: { status: "unknown", operationId } }
      },
    })

    await expect(page.getByText("Loginom отвечает.")).toBeVisible()
    const check = page.getByRole("button", { name: "Проверить состояние", exact: true })
    const retry = page.getByRole("button", { name: "Повторить шаг", exact: true })
    await expect(check).toBeEnabled()
    await expect(retry).toBeDisabled()
    await check.click()
    await expect(page.getByText("Проверка не подтвердила исход. Пока не повторяйте шаг.")).toBeVisible()
    await expect(retry).toBeDisabled()
    expect(checks).toBe(1)
  })
}

test("Loginom: counts distinct terminal failures of the same asynchronous read", async ({ page }, testInfo) => {
  const args = { source_operation_id: "configured-node" }
  const node = { guid: "source-guid", label: "Импорт", type: "imports.text" }

  const projected = (operationId: string, state: "running" | "settled") =>
    Schema.decodeUnknownSync(Schema.MutableJson)({
      v: 1,
      operationId,
      state,
      kind: "read",
      phase: "read",
      node,
      readSelection: { ports: [0], variablePorts: [] },
      ...(state === "settled" && { status: "FAILED" }),
    })

  const start = (operationId: string) =>
    toolPart(
      `prt_start_${operationId}`,
      readTool,
      "completed",
      {
        ...args,
        execution: operationId === "read-1" ? undefined : "existing",
        read: operationId === "read-1" ? undefined : { ports: [0] },
        operation_id: operationId,
      },
      {
        metadata: { loginom: projected(operationId, "running"), loginomPending: true },
      },
    )

  const poll = (partID: string, operationId: string) =>
    toolPart(
      partID,
      "loginom_dock_node_wait",
      "error",
      { operation_id: operationId },
      {
        metadata: { loginom: projected(operationId, "settled") },
      },
    )

  const history: SessionMessageInfo[] = [
    userMessage(),
    assistantMessage([
      start("read-1"),
      poll("prt_poll_first", "read-1"),
      start("read-2"),
      poll("prt_late_first", "read-1"),
    ]),
  ]

  await setupTimeline(page, {
    locale: "ru",
    viewport: { width: 1280, height: 860 },
    tabs: [sessionID],
    pageMessages: () => ({ items: history }),
    onRpc: ({ rpcID, method }) =>
      rpcID === "loginom.connection" && method === "probe" ? { output: { reachable: true } } : undefined,
  })

  const retry = page.getByRole("button", { name: "Повторить шаг", exact: true })

  const attention = page
    .locator("[data-titlebar-tab]:visible")
    .getByRole("img", { name: "Шаг Loginom требует внимания" })

  await expect(page.locator('[data-timeline-part-id="prt_late_first"]')).toBeVisible()
  await expect(retry).toHaveCount(0)
  await expect(attention).toHaveCount(0)

  history[1] = assistantMessage([
    start("read-1"),
    poll("prt_poll_first", "read-1"),
    toolPart("prt_interleaved_read", readTool, "completed", { source_operation_id: "inventory" }),
    start("read-2"),
    poll("prt_poll_second", "read-2"),
    poll("prt_late_first", "read-1"),
    toolPart("prt_unrelated_read", readTool, "completed", { source_operation_id: "customers" }),
  ])
  await page.reload()
  await expect(page.getByRole("heading", { name: "Шаг не выполнен", exact: true })).toBeVisible()
  await expect(retry).toBeEnabled()
  await expect(attention).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath("step-failed-1280.png"), animations: "disabled" })

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(retry).toBeInViewport()
  await page.screenshot({ path: testInfo.outputPath("step-failed-390.png"), animations: "disabled" })
})

for (const scenario of ["competing rejection", "receiptless timeout", "repeated receiptless timeout"]) {
  test(`Loginom: offers the original read after a ${scenario}`, async ({ page }, testInfo) => {
    const outputs = { ports: [0], variablePorts: [] }
    const readSelection = { ...outputs, defaults: outputs }
    const read = { source_operation_id: "orders" }

    const receipt = (operationId: string, state: "running" | "settled") => ({
      v: 1,
      operationId,
      state,
      kind: "read",
      attempt: 1,
      readSelection,
      ...(state === "settled" && { status: "FAILED" }),
    })

    const timedOut = scenario !== "competing rejection"
    const bothTimedOut = scenario === "repeated receiptless timeout"

    const first = toolPart(
      "prt_source_first",
      readTool,
      "error",
      { ...read, operation_id: "first" },
      timedOut ? { error: "LOGINOM_RUNTIME_TIMEOUT" } : { metadata: { loginom: receipt("first", "settled") } },
    )

    const retryInput = { ...read, operation_id: "second", read: { ports: [0] } }

    const second = bothTimedOut
      ? toolPart("prt_source_second", readTool, "error", retryInput, { error: "LOGINOM_RUNTIME_TIMEOUT" })
      : toolPart("prt_source_second", readTool, "completed", retryInput, {
          metadata: { loginom: receipt("second", "running"), loginomPending: true },
        })

    const competing = toolPart(
      "prt_source_competing",
      readTool,
      "completed",
      { source_operation_id: "inventory", operation_id: "competing" },
      { metadata: { loginom: { ...receipt("second", "running"), phase: "request_rejected" }, loginomPending: true } },
    )

    const settled = toolPart(
      "prt_source_settled",
      "loginom_dock_node_wait",
      "error",
      { operation_id: "second" },
      { metadata: { loginom: receipt("second", "settled") } },
    )

    const requested = Promise.withResolvers<string>()
    const parts = [first, second]

    if (!timedOut) parts.push(competing)

    if (!bothTimedOut) parts.push(settled)

    await setupTimeline(page, {
      locale: "ru",
      viewport: { width: 1280, height: 860 },
      tabs: [sessionID],
      messages: [userMessage(), assistantMessage(parts)],
      onRpc: ({ rpcID, method }) =>
        rpcID === "loginom.connection" && method === "probe" ? { output: { reachable: true } } : undefined,
      onPrompt: ({ body }) => requested.resolve(decodeRetry(body).metadata.loginomRetry),
    })

    await expect(page.getByRole("heading", { name: "Шаг не выполнен", exact: true })).toBeVisible()
    const retry = page.getByRole("button", { name: "Повторить шаг", exact: true })
    await expect(retry).toBeEnabled()
    await page.screenshot({ path: testInfo.outputPath("step-failed-1280.png"), animations: "disabled" })
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(retry).toBeInViewport()
    await page.screenshot({ path: testInfo.outputPath("step-failed-390.png"), animations: "disabled" })
    await retry.click()
    expect(await requested.promise).toBe("prt_source_second")
  })
}

test("Loginom: parallel read confirmation keeps timeouts of distinct reads separate", async ({ page }, testInfo) => {
  const source = { source_operation_id: "orders" }

  const confirmed = toolPart(
    "prt_read_confirmed",
    readTool,
    "completed",
    { ...source, operation_id: "confirmed", read: { ports: [1] } },
    {
      metadata: {
        loginom: {
          v: 1,
          operationId: "confirmed",
          state: "settled",
          status: "SUCCEEDED",
          kind: "read",
          readSelection: { ports: [1], variablePorts: [], defaults: { ports: [0, 1], variablePorts: [] } },
        },
      },
    },
  )

  const error = { error: "LOGINOM_RUNTIME_TIMEOUT" }
  const all = toolPart("prt_read_all", readTool, "error", { ...source, operation_id: "all" }, error)

  const subset = toolPart(
    "prt_read_subset",
    readTool,
    "error",
    { ...source, operation_id: "subset", read: { ports: [0] } },
    error,
  )

  await setupTimeline(page, {
    messages: [
      userMessage(),
      assistantMessage([all]),
      assistantMessage([subset, confirmed], { id: "msg_parallel_reads", created: 1700000003000 }),
      assistantMessage([textPart("prt_parallel_reads_answer", "Чтение завершилось, ход продолжился.")], {
        id: "msg_parallel_reads_answer",
        created: 1700000005000,
      }),
    ],
    locale: "ru",
    viewport: { width: 1280, height: 860 },
    tabs: [sessionID],
    onRpc: ({ rpcID, method }) =>
      rpcID === "loginom.connection" && method === "probe" ? { output: { reachable: true } } : undefined,
  })

  await expect(page.getByText("Чтение завершилось, ход продолжился.", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Использовано 2 loginom_dock_node_read", exact: true }).click()
  await expect(page.locator('[data-timeline-part-id="prt_read_all"]')).toBeVisible()
  await expect(page.locator('[data-timeline-part-id="prt_read_subset"]')).toBeVisible()
  await expect(page.getByRole("heading", { name: "Шаг не выполнен", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Повторить шаг", exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("distinct-reads-1280.png"), animations: "disabled" })

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('[data-timeline-part-id="prt_read_subset"]')).toBeVisible()
  await expect(page.getByRole("heading", { name: "Шаг не выполнен", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Повторить шаг", exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("distinct-reads-390.png"), animations: "disabled" })
})

test("Loginom: a late Execute receipt keeps distinct reads separate", async ({ page }, testInfo) => {
  const source = { source_operation_id: "orders" }
  const error = { error: "LOGINOM_RUNTIME_TIMEOUT" }
  const running = { v: 1, operationId: "execute", state: "running", kind: "read" }

  const settled = {
    ...running,
    state: "settled",
    status: "SUCCEEDED",
    readSelection: { ports: [1], variablePorts: [], defaults: { ports: [0, 1], variablePorts: [] } },
  }

  const answer = "Ход продолжился после квитанции Execute."

  await setupTimeline(page, {
    messages: [
      userMessage(),
      assistantMessage([toolPart("prt_execute_all", readTool, "error", { ...source, operation_id: "all" }, error)]),
      assistantMessage(
        [
          toolPart(
            "prt_execute_start",
            readTool,
            "completed",
            { ...source, execution: "execute", operation_id: "execute", read: { ports: [1] } },
            { metadata: { loginom: running, loginomPending: true } },
          ),
        ],
        { id: "msg_execute_start", created: 1700000003000 },
      ),
      assistantMessage(
        [
          toolPart("prt_execute_subset", readTool, "error", { ...source, read: { ports: [0] } }, error),
          toolPart(
            "prt_execute_wait",
            "loginom_dock_node_wait",
            "completed",
            { operation_id: "execute" },
            { metadata: { loginom: settled } },
          ),
        ],
        { id: "msg_execute_wait", created: 1700000005000 },
      ),
      assistantMessage([textPart("prt_execute_answer", answer)], {
        id: "msg_execute_answer",
        created: 1700000007000,
      }),
    ],
    locale: "ru",
    viewport: { width: 1280, height: 860 },
    tabs: [sessionID],
    onRpc: ({ rpcID, method }) =>
      rpcID === "loginom.connection" && method === "probe" ? { output: { reachable: true } } : undefined,
  })

  const result = page.getByText(answer, { exact: true })
  const attention = page.getByRole("img", { name: "Шаг Loginom требует внимания", exact: true })
  const failure = page.getByRole("heading", { name: "Шаг не выполнен", exact: true })
  await expect(result).toBeVisible()
  await expect(attention).toHaveCount(0)
  await expect(failure).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("execute-receipt-1280.png"), animations: "disabled" })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(result).toBeVisible()
  await expect(failure).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("execute-receipt-390.png"), animations: "disabled" })
})

test("Loginom: marks a failed conversation in the Desktop project sidebar", async ({ page }, testInfo) => {
  const title = "Чтение с ошибкой"
  const otherTitle = "Другой разговор"
  const error = { error: "LOGINOM_RUNTIME_TIMEOUT" }
  const input = { source_operation_id: "orders" }

  const messages = [
    userMessage(),
    assistantMessage([toolPart("prt_sidebar_first_read", readTool, "error", input, error)]),
    assistantMessage([toolPart("prt_sidebar_second_read", readTool, "error", input, error)], {
      id: "msg_sidebar_second_read",
      created: 1700000003000,
    }),
  ]

  const workspace = await mockWorkspace(page, {
    name: "Отчёты",
    project: { id: "proj_recovery" },
    sessions: [
      { id: sessionID, title },
      { id: "ses_other_recovery", title: otherTitle },
    ],
    pageMessages: (id) => ({ items: id === sessionID ? messages : [] }),
    seed: { locale: "ru", storage: { "opencode.e2e.loginom-navigation": "1" } },
    onRpc: ({ rpcID, method }) =>
      rpcID === "loginom.connection" && method === "probe" ? { output: { reachable: true } } : undefined,
  })

  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto(
    `/e2e/utils/settings-wsl.html?${new URLSearchParams({
      server: workspace.server,
      mode: "stopped",
      path: sessionHref(sessionID, "sidecar"),
    })}`,
  )

  const projects = page.getByRole("navigation", { name: "Навигация по разговорам", exact: true })
  const row = projects.getByRole("button", { name: /^Чтение с ошибкой/ })
  const other = projects.getByRole("button", { name: otherTitle, exact: true })
  await expect(page.getByRole("heading", { name: "Шаг не выполнен", exact: true })).toBeVisible()
  await expect(row).toBeVisible()
  await expect(other).toBeVisible()
  await expect(row.getByRole("img", { name: "Шаг Loginom требует внимания", exact: true })).toBeVisible()
  await expect(other.getByRole("img", { name: "Шаг Loginom требует внимания", exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("desktop-recovery-sidebar.png"), animations: "disabled" })
})

test("Loginom: an unknown write survives unrelated success and the next user message", async ({ page }) => {
  const operationId = "execute-unknown"

  const receipt = Schema.decodeUnknownSync(Schema.MutableJson)(
    decodeLoginomMetadata(undefined, undefined, {
      operationId,
      state: "settled",
      step: {
        outcome: "check_required",
        reason: "unknown_write",
        retryAvailable: false,
        persistence: "unknown",
        save: null,
      },
    }),
  )

  const history: SessionMessageInfo[] = [
    userMessage(),
    assistantMessage([
      toolPart(
        "prt_retained_execute",
        readTool,
        "error",
        { execution: "execute", operation_id: operationId },
        {
          metadata: { loginom: receipt },
        },
      ),
      toolPart(
        "prt_observe_after_execute",
        "loginom_dock_workspace_observe",
        "completed",
        {},
        {
          metadata: {
            loginom: { v: 1, operationId: "observe-1", kind: "read", state: "settled", status: "SUCCEEDED" },
          },
        },
      ),
    ]),
  ]

  let checks = 0
  await setupTimeline(page, {
    locale: "ru",
    tabs: [sessionID],
    pageMessages: () => ({ items: history }),
    onRpc({ rpcID, method, body }) {
      if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

      if (rpcID !== "loginom.write-outcome" || method !== "check") return

      expect(body).toMatchObject({ input: { sessionID, operationId } })
      checks++

      return { output: { status: "unknown", operationId } }
    },
  })

  const check = page.getByRole("button", { name: "Проверить состояние", exact: true })

  const attention = page
    .locator("[data-titlebar-tab]:visible")
    .getByRole("img", { name: "Шаг Loginom требует внимания" })

  await expect(check).toBeEnabled()
  await expect(attention).toBeVisible()

  const followUp = "Обычное сообщение после проверки"
  const followUpID = "msg_follow_up_unknown"
  history.push(userMessage([userText(followUp)], { id: followUpID, created: 1700000007000 }))
  await page.reload()
  await expect(page.getByText(followUp, { exact: true })).toBeVisible()
  await expect(check).toBeEnabled()
  await expect(attention).toBeVisible()
  await check.click()
  await expect(page.getByText("Проверка не подтвердила исход. Пока не повторяйте шаг.")).toBeVisible()
  await expect(attention).toBeVisible()
  expect(checks).toBe(1)

  history.push(
    assistantMessage(
      [
        toolPart(
          "prt_original_resolved",
          "loginom_dock_operation_inspect",
          "completed",
          { operation_id: operationId },
          {
            metadata: { loginom: { v: 1, operationId, state: "settled", status: "SUCCEEDED" } },
          },
        ),
      ],
      { id: "msg_resolved_unknown", parentID: followUpID, created: 1700000008000 },
    ),
  )
  await page.reload()
  await expect(page.locator('[data-timeline-part-id="prt_original_resolved"]')).toBeVisible()
  await expect(check).toHaveCount(0)
  await expect(attention).toHaveCount(0)
})

const recoveryNode = { guid: "recovery-node", label: "Калькулятор", type: "transform.calculator" }

const unknownWrite = {
  outcome: "check_required",
  reason: "unknown_write",
  retryAvailable: false,
  persistence: "unknown",
  save: null,
} as const

const unappliedWrite = {
  outcome: "not_applied",
  retryAvailable: true,
  persistence: "step_unsaved",
  save: null,
} as const

test("Loginom: finds an unresolved write before loading its timeline page", async ({ page }) => {
  const operationId = "hidden-execute"

  const old = assistantMessage([
    toolPart(
      "prt_hidden_execute",
      readTool,
      "error",
      { execution: "execute", operation_id: operationId },
      {
        metadata: { loginom: { v: 1, operationId, state: "settled", step: unknownWrite } },
      },
    ),
  ])

  const recent = Array.from({ length: 24 }, (_, i) =>
    userMessage([userText(`Обычное сообщение ${i + 1}`)], { id: `msg_cold_${i}`, created: 1700000002000 + i }),
  )

  const inspection = (partId: string, id: string) =>
    toolPart(
      partId,
      "loginom_dock_operation_inspect",
      "completed",
      { operation_id: id },
      {
        metadata: { loginom: { v: 1, operationId: id, state: "settled", status: "SUCCEEDED" } },
      },
    )

  const latest = assistantMessage([inspection("prt_cold_other", "different-operation")], {
    id: "msg_cold_inspect",
    created: 1700000003000,
  })

  let loadedOlderPage = 0
  let checks = 0
  let olderRequests = 0

  const recentForRecovery = Array.from({ length: 75 }, (_, i) =>
    userMessage([], { id: `msg_cold_filler_${i}`, created: 1700000001200 + i }),
  )

  const timeline = await setupTimeline(page, {
    locale: "ru",
    tabs: [sessionID],
    pageMessages: (_, limit, before, type) => {
      if (!before) {
        const items = limit === 100 ? [...recentForRecovery, ...recent, latest] : [...recent, latest]

        return { items: type === "assistant" ? [latest] : items, cursor: "older" }
      }

      if (limit === 100) olderRequests++
      else if (type !== "assistant") loadedOlderPage++

      return before === "older" ? { items: [old], cursor: "tail" } : { items: [] }
    },
    onRpc({ rpcID, method, body }) {
      if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

      if (rpcID !== "loginom.write-outcome" || method !== "check") return
      expect(body).toMatchObject({ input: { sessionID, operationId } })
      checks++

      return { output: { status: "unknown", operationId } }
    },
  })

  const button = page.getByRole("button", { name: "Проверить состояние", exact: true })

  const attention = page
    .locator("[data-titlebar-tab]:visible")
    .getByRole("img", { name: "Шаг Loginom требует внимания" })

  await expect(button).toBeEnabled()
  let rejected = 0
  const requestedCursors: string[] = []

  await page.route(`**/api/session/${sessionID}/message?**`, async (route) => {
    const query = new URL(route.request().url()).searchParams
    const cursor = query.get("cursor")

    if (query.get("limit") !== "100" || !cursor) return route.fallback()

    requestedCursors.push(cursor)

    if (rejected === 3) return route.fallback()

    rejected++
    await route.fulfill({ status: 503, json: { message: "Temporary history refusal" } })
  })

  const priorRequests = olderRequests
  await page.reload()
  await expect(button).toBeEnabled()
  expect(rejected).toBe(3)
  expect(requestedCursors).toHaveLength(4)
  expect(new Set(requestedCursors).size).toBe(1)
  expect(olderRequests - priorRequests).toBe(1)
  await expect(attention).toBeVisible()
  await button.click()
  await expect(page.getByText("Проверка не подтвердила исход. Пока не повторяйте шаг.")).toBeVisible()
  expect(checks).toBe(1)
  await expect(page.locator('[data-timeline-part-id="prt_hidden_execute"]')).toHaveCount(0)
  expect(loadedOlderPage).toBe(0)

  await timeline.send(partUpdated({ ...inspection("prt_cold_resolved", operationId), messageID: latest.id }))
  await expect(page.locator('[data-timeline-part-id="prt_cold_resolved"]')).toBeVisible()
  await expect(button).toHaveCount(0)
  await expect(attention).toHaveCount(0)

  const olderPage = (url: URL) =>
    url.pathname === `/api/session/${sessionID}/message` &&
    url.searchParams.get("limit") === "100" &&
    url.searchParams.has("cursor")

  const requested = Promise.withResolvers<void>()
  const respond = Promise.withResolvers<void>()

  await page.route(
    olderPage,
    async (route) => {
      requested.resolve()
      await respond.promise
      await route.fulfill({ status: 503, json: { message: "Temporary history refusal" } }).catch(() => undefined)
    },
    { times: 1 },
  )

  try {
    await page.reload()
    await requested.promise

    const tab = page.locator("[data-titlebar-tab]:visible").filter({ hasText: "Timeline visual stability" })

    await tab.getByRole("button", { name: "Закрыть вкладку" }).click()
    await expect(tab).toHaveCount(0)

    const noRetry = expect(
      page.waitForRequest((request) => olderPage(new URL(request.url())), { timeout: 1_250 }),
    ).rejects.toThrow("Timeout")

    respond.resolve()
    await noRetry
  } finally {
    respond.resolve()
  }
})

test("Loginom: never offers a successful historical write retry again", async ({ page }) => {
  const source = assistantMessage([
    toolPart(
      "prt_old_not_applied",
      readTool,
      "error",
      { execution: "execute" },
      {
        metadata: {
          loginom: {
            v: 1,
            operationId: "old-not-applied",
            state: "settled",
            status: "NOT_APPLIED",
            step: unappliedWrite,
          },
        },
      },
    ),
  ])

  const retry = userMessage([], { id: "msg_old_retry", created: 1700000002000 })
  retry.metadata = { loginomRetry: "prt_old_not_applied", loginomRetryMessage: source.id }

  const repeated = assistantMessage(
    [
      toolPart(
        "prt_old_success",
        readTool,
        "completed",
        { execution: "execute" },
        {
          metadata: { loginom: { v: 1, operationId: "old-retry-succeeded", state: "settled", status: "SUCCEEDED" } },
        },
      ),
    ],
    { id: "msg_old_success", parentID: retry.id, created: 1700000003000 },
  )

  const recent = Array.from({ length: 24 }, (_, i) =>
    userMessage([userText(`Следующее сообщение ${i + 1}`)], { id: `msg_after_retry_${i}`, created: 1700000004000 + i }),
  )

  const other = assistantMessage(
    [
      toolPart(
        "prt_other_unknown",
        readTool,
        "error",
        { execution: "execute" },
        {
          metadata: { loginom: { v: 1, operationId: "other-unresolved", state: "settled", step: unknownWrite } },
        },
      ),
    ],
    { id: "msg_other_unknown", created: 1700000003500 },
  )

  const latest = assistantMessage([textPart("prt_after_old_retry", "Ответ на последнее сообщение")], {
    id: "msg_after_old_retry",
    created: 1700000005000,
  })

  let prompts = 0

  const timeline = await setupTimeline(page, {
    locale: "ru",
    tabs: [sessionID],
    pageMessages: (_, limit, before, type) => {
      if (limit === 100) return { items: [source, retry, repeated, other, ...recent, latest] }

      if (type === "assistant") return { items: [source, repeated, other, latest] }

      return before ? { items: [source, retry, repeated, other] } : { items: [...recent, latest], cursor: "older" }
    },
    onRpc: ({ rpcID, method }) =>
      rpcID === "loginom.connection" && method === "probe" ? { output: { reachable: true } } : undefined,
    onPrompt: () => void prompts++,
  })

  await page.reload()
  await expect(page.getByRole("button", { name: "Проверить состояние", exact: true })).toBeEnabled()
  await expect(page.locator('[data-timeline-part-id="prt_old_not_applied"]')).toHaveCount(0)
  await timeline.send(
    partUpdated({
      ...toolPart(
        "prt_new_resolution",
        "loginom_dock_operation_inspect",
        "completed",
        { operation_id: "other-unresolved" },
        {
          metadata: { loginom: { v: 1, operationId: "other-unresolved", state: "settled", status: "SUCCEEDED" } },
        },
      ),
      messageID: latest.id,
    }),
  )

  await expect(page.locator('[data-timeline-part-id="prt_new_resolution"]')).toBeVisible()
  await expect(page.getByRole("button", { name: "Повторить шаг", exact: true })).toHaveCount(0)
  await expect(
    page.locator("[data-titlebar-tab]:visible").getByRole("img", { name: "Шаг Loginom требует внимания" }),
  ).toHaveCount(0)
  expect(prompts).toBe(0)
})

for (const argument of ["formula", "position"] as const) {
  test(`Loginom: a different Calculator ${argument} cannot confirm a retry`, async ({ page }) => {
    const changed = (alternate: boolean, operationId: string, failed = false) => {
      const formula = argument === "formula" && alternate ? "Price * 3" : "Price * 2"
      const expression = failed ? { name: "Total", formula } : { formula, name: "Total" }

      const target = { kind: "new", type: recoveryNode.type, position: { x: alternate ? 420 : 120, y: 180 } }

      const parameters: JsonValue = argument === "position" ? {} : { expressions: [expression] }

      const base = {
        operation_id: operationId,
        mode: argument === "position" ? "add_only" : "expression",
        finish: "done",
        parameters,
      }

      const input = argument === "position" ? { ...base, target } : base

      const options = {
        metadata: {
          loginom: {
            v: 1,
            operationId,
            node: recoveryNode,
            kind: "configure",
            state: "settled",
            ...(failed ? { status: "NOT_APPLIED", step: unappliedWrite } : { status: "SUCCEEDED" }),
          },
        },
      }

      return failed
        ? toolPart("prt_formula_origin", writeTool, "error", input, options)
        : toolPart("prt_formula_retry", writeTool, "completed", input, options)
    }

    const retry = userMessage([userText("Запрос на повтор отправлен")], {
      id: "msg_formula_retry",
      created: 1700000003000,
    })

    retry.metadata = { loginomRetry: "prt_formula_origin" }
    const source = assistantMessage([changed(false, "calculator-first", true)])

    const result = (alternate: boolean) =>
      assistantMessage([changed(alternate, "calculator-new")], {
        id: "msg_formula_result",
        parentID: retry.id,
        created: 1700000004000,
      })

    let latest = result(true)

    await setupTimeline(page, {
      locale: "ru",
      pageMessages: () => ({ items: [userMessage(), source, retry, latest] }),
    })
    const label = page.getByText("Вы повторили шаг", { exact: true })
    const summary = page.getByRole("button", { name: /^Работал / })
    await expect(page.getByText("После повтора выполнение шага не подтверждено.")).toBeVisible()
    await summary.click()
    await expect(label).toHaveCount(0)
    await summary.click()

    latest = result(false)
    await page.reload()
    await expect(summary).toHaveAttribute("aria-expanded", "false")
    await expect(label).toBeVisible()
  })
}

test("Loginom: a late wait authorizes retry of the original Execute", async ({ page }) => {
  const operationId = "op_late_execute"
  const input = { execution: "execute", source_operation_id: "old-calculator" }

  const launch = assistantMessage([
    toolPart(
      "prt_late_execute",
      readTool,
      "error",
      { ...input, operation_id: operationId },
      {
        metadata: { loginom: { v: 1, operationId, node: recoveryNode, state: "settled", step: unknownWrite } },
      },
    ),
  ])

  const followup = userMessage([userText("Проверь исход")], { id: "msg_late_check", created: 1700000003000 })

  const history: SessionMessageInfo[] = [
    userMessage(),
    launch,
    followup,
    assistantMessage(
      [
        toolPart(
          "prt_late_wait",
          "loginom_dock_node_wait",
          "completed",
          { operation_id: operationId },
          {
            metadata: {
              loginom: {
                v: 1,
                operationId,
                node: recoveryNode,
                state: "settled",
                status: "NOT_APPLIED",
                step: unappliedWrite,
              },
            },
          },
        ),
      ],
      { id: "msg_late_wait", parentID: followup.id, created: 1700000004000 },
    ),
  ]

  let sent: ReturnType<typeof decodeRetry> | undefined
  await setupTimeline(page, {
    locale: "ru",
    pageMessages: () => ({ items: history }),
    onRpc: ({ rpcID, method }) =>
      rpcID === "loginom.connection" && method === "probe" ? { output: { reachable: true } } : undefined,
    onPrompt: ({ body }) => {
      sent = decodeRetry(body)
    },
  })
  const retryButton = page.getByRole("button", { name: "Повторить шаг", exact: true })
  await expect(retryButton).toBeEnabled()
  await retryButton.click()
  await expect.poll(() => sent?.metadata.loginomRetry).toBe("prt_late_execute")
  expect(sent?.text).toContain(readTool)
  expect(sent?.metadata.loginomRetryMessage).toBe(launch.id)

  if (!sent) throw new Error("Retry was not sent")

  const retry = userMessage([], { id: sent.id, created: 1700000006000 })
  retry.metadata = sent.metadata
  history.push(
    retry,
    assistantMessage(
      [
        toolPart(
          "prt_late_confirmed",
          readTool,
          "completed",
          { ...input, operation_id: "op_retry_execute" },
          {
            metadata: {
              loginom: {
                v: 1,
                operationId: "op_retry_execute",
                node: recoveryNode,
                state: "settled",
                status: "SUCCEEDED",
              },
            },
          },
        ),
      ],
      { id: "msg_late_success", parentID: retry.id, created: 1700000007000 },
    ),
  )
  await page.reload()
  await expect(page.locator('[data-timeline-part-id="prt_late_confirmed"]').getByText("Вы повторили шаг")).toBeVisible()
})

for (const reference of ["message ID", "legacy cursor"] as const) {
  test(`Loginom: confirms a retry with its origin on an older page (${reference})`, async ({ page }) => {
    const node = { guid: "paged-node", label: "Импорт", type: "imports.text" }
    const input = { source_operation_id: "configured-node", execution: "existing" }
    const operationId = "old-read"

    const source = assistantMessage(
      [
        toolPart("prt_old_read", readTool, "error", input, {
          metadata: { loginom: { v: 1, operationId, node, state: "settled", status: "FAILED", kind: "read" } },
        }),
      ],
      { id: "msg_original_page", created: 1700000001000 },
    )

    const retry = userMessage([userText("Запрос на повтор отправлен")], {
      id: "msg_retry_page",
      created: 1700000005000,
    })

    retry.metadata = { loginomRetry: "prt_old_read" }

    if (reference === "message ID") retry.metadata.loginomRetryMessage = source.id

    const recent = Array.from({ length: 24 }, (_, index) =>
      userMessage([userText(`Загруженное сообщение ${index + 1}`)], {
        id: `msg_recent_${String(index).padStart(2, "0")}`,
        created: 1700000002000 + index,
      }),
    )

    const terminal = (guid: string, failed = false) => {
      const options = {
        metadata: {
          loginom: {
            v: 1,
            operationId: "new-read",
            node: { ...node, guid },
            state: "settled",
            status: failed ? "FAILED" : "SUCCEEDED",
            kind: "read",
          },
        },
      }

      const part = failed
        ? toolPart("prt_paged_retry", readTool, "error", input, options)
        : toolPart("prt_paged_retry", readTool, "completed", input, options)

      return assistantMessage([part], { id: "msg_retry_receipt", parentID: retry.id, created: 1700000006000 })
    }

    let result = terminal("unrelated-node")
    let lookups = 0
    let prepends = 0
    let invalidCursorRequests = 0

    const assistantPage = Array.from({ length: 49 }, (_, i) =>
      assistantMessage([], { id: `msg_paged_assistant_${i}`, created: 1700000003000 + i }),
    )

    page.on("request", (request) => {
      const url = new URL(request.url())

      if (
        url.pathname.endsWith(`/session/${sessionID}/message`) &&
        url.searchParams.has("cursor") &&
        url.searchParams.has("order")
      )
        invalidCursorRequests++
    })

    await setupTimeline(page, {
      locale: "ru",
      pageMessages: (_, limit, before, type) => {
        if (limit === 100) return { items: [source, ...recent, retry, result] }

        if (!before)
          return {
            items: type === "assistant" ? [...assistantPage, result] : [...recent, retry, result],
            cursor: "older",
          }

        if (type !== "assistant") prepends++
        else if (reference === "legacy cursor") lookups++

        return { items: [source] }
      },
      message: (_, id) => (id === source.id ? source : undefined),
      onMessage: ({ messageID }) => {
        if (reference === "message ID" && messageID === source.id) lookups++
      },
      onRpc: ({ rpcID, method }) =>
        rpcID === "loginom.connection" && method === "probe" ? { output: { reachable: true } } : undefined,
    })

    const row = page.locator('[data-timeline-part-id="prt_paged_retry"]')
    const confirmed = row.getByText("Вы повторили шаг", { exact: true })
    const summary = page.getByRole("button", { name: /^Работал / })
    await summary.click()
    await expect(row).toBeVisible()
    await expect.poll(() => lookups).toBeGreaterThan(0)
    await expect(confirmed).toHaveCount(0)
    await summary.click()

    result = terminal(node.guid)

    const previousLookups = lookups
    await page.reload()
    await expect(summary).toHaveAttribute("aria-expanded", "false")
    await expect(confirmed).toBeVisible()
    await expect(page.locator('[data-timeline-part-id="prt_old_read"]')).toHaveCount(0)
    expect(lookups).toBeGreaterThan(previousLookups)
    expect(prepends).toBe(0)
    expect(invalidCursorRequests).toBe(0)

    result = terminal(node.guid, true)
    await page.reload()
    await expect(page.getByText("После повтора выполнение шага не подтверждено.")).toBeVisible()
    await expect(page.getByRole("button", { name: "Повторить шаг", exact: true })).toBeEnabled()
    await expect(confirmed).toHaveCount(0)
    await expect(page.locator('[data-timeline-part-id="prt_old_read"]')).toHaveCount(0)
  })
}

test("Loginom: error text without a valid operation does not offer write recovery", async ({ page }) => {
  await setupTimeline(page, {
    locale: "ru",
    tabs: [sessionID],
    messages: [
      userMessage(),
      assistantMessage([toolPart("prt_uncertain_text", writeTool, "error", {}, { error: "LOGINOM_CALL_UNCERTAIN" })]),
    ],
  })

  await expect(page.getByRole("heading", { name: "Нужно проверить состояние", exact: true })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Повторить шаг", exact: true })).toHaveCount(0)
  await expect(page.getByRole("img", { name: "Шаг Loginom требует внимания" })).toHaveCount(0)
})

for (const request of ["check", "retry"] as const) {
  test(`Loginom: reopening the tab unlocks an interrupted ${request}`, async ({ page }) => {
    const tool = request === "check" ? writeTool : readTool

    const failed = (id: string) =>
      toolPart(
        id,
        tool,
        "error",
        {},
        {
          metadata: {
            loginom: {
              v: 1,
              operationId: id === "prt_first" ? "first-attempt" : "interrupted-step",
              state: "settled",
              ...(request === "check" ? { status: "AMBIGUOUS" } : { kind: "read", status: "FAILED" }),
            },
          },
        },
      )

    const sent: string[] = []
    await setupTimeline(page, {
      locale: "ru",
      tabs: [sessionID],
      messages: [
        userMessage(),
        assistantMessage(
          request === "check" ? [failed("prt_interrupted")] : [failed("prt_first"), failed("prt_interrupted")],
        ),
      ],
      onRpc({ rpcID, method }) {
        if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

        if (rpcID === "loginom.write-outcome" && method === "check")
          return { output: { operationId: "interrupted-step", status: "applied" } }
      },
      onPrompt: ({ body }) => void sent.push(decodeRetry(body).id),
    })

    const blocked = Promise.withResolvers<void>()
    const received = Promise.withResolvers<void>()
    let admissionID: string | undefined

    const route =
      request === "check" ? "**/api/rpc/loginom.write-outcome/check*" : `**/api/session/${sessionID}/prompt*`

    await page.route(
      route,
      async (route) => {
        if (request === "retry") admissionID = decodeRetry(route.request().postDataJSON()).id
        received.resolve()
        await blocked.promise
        await route.abort().catch(() => undefined)
      },
      { times: 1 },
    )

    const button = page.getByRole("button", {
      name: request === "check" ? "Проверить состояние" : "Повторить шаг",
      exact: true,
    })

    const tab = page.locator("[data-titlebar-tab]:visible").filter({ hasText: "Timeline visual stability" })

    try {
      await expect(button).toBeEnabled()
      await button.click()
      await received.promise
      await expect(
        request === "check" ? page.getByRole("button", { name: "Проверяем состояние пакета…" }) : button,
      ).toBeDisabled()
      await tab.getByRole("button", { name: "Закрыть вкладку" }).click()
      await expect(button).toHaveCount(0)
      await page.locator('[data-component="home-session-row"]').filter({ hasText: "Timeline visual stability" }).click()
      await expect(button).toBeEnabled()
      await button.click()

      if (request === "check") await expect(page.getByRole("heading", { name: "Шаг применён" })).toBeVisible()
      else await expect.poll(() => sent).toEqual([admissionID])
    } finally {
      blocked.resolve()
    }
  })
}

test("Loginom: a checked write still waits for the operation's retry permission", async ({ page }) => {
  await setupTimeline(page, {
    locale: "ru",
    messages: [
      userMessage(),
      assistantMessage([
        toolPart(
          "prt_loginom_operation",
          writeTool,
          "error",
          {},
          {
            metadata: {
              loginom: {
                v: 1,
                operationId: "operation-1",
                state: "settled",
                step: {
                  outcome: "check_required",
                  retryAvailable: false,
                  persistence: "unknown",
                  save: null,
                },
              },
            },
          },
        ),
      ]),
    ],
    onRpc({ rpcID, method, body }) {
      if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

      if (rpcID !== "loginom.write-outcome" || method !== "check") return
      expect(body).toMatchObject({ input: { sessionID, operationId: "operation-1" } })

      return {
        output: {
          status: "not_applied",
          operationId: "operation-1",
          step: { outcome: "not_applied", retryAvailable: false, persistence: "step_unsaved", save: null },
        },
      }
    },
  })
  await page.getByRole("button", { name: "Проверить состояние", exact: true }).click()
  await expect(page.getByText("Изменения шага не сохранены.")).toBeVisible()
  await expect(page.getByRole("button", { name: "Повторить шаг" })).toBeDisabled()
})

for (const outcome of ["applied", "not_applied", "unknown", "different-operation"] as const) {
  test(`Loginom: reconnect does not clear an uncertain write (${outcome})`, async ({ page }) => {
    let ready = false
    let checks = 0
    let prompts = 0
    await setupTimeline(page, {
      locale: "ru",
      viewport: { width: 390, height: 844 },
      messages: [
        userMessage(),
        assistantMessage([
          toolPart(
            "prt_loginom_uncertain",
            writeTool,
            "error",
            {},
            {
              error: "LOGINOM_CALL_UNCERTAIN",
              metadata: {
                loginom: {
                  v: 1,
                  operationId: "write-2",
                  state: "settled",
                  status: "AMBIGUOUS",
                },
              },
            },
          ),
        ]),
      ],
      onRpc({ rpcID, method, body }) {
        if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: ready } }

        if (rpcID !== "loginom.write-outcome" || method !== "check") return
        checks++
        expect(body).toMatchObject({ input: { sessionID, operationId: "write-2" } })

        const negative = outcome === "not_applied" || outcome === "different-operation"

        return {
          output: {
            status: negative ? "not_applied" : outcome,
            operationId: outcome === "different-operation" ? "another-operation" : "write-2",
            readback: outcome === "unknown" ? "changed" : "observed",
            step: negative
              ? { outcome: "not_applied", retryAvailable: true, persistence: "step_unsaved", save: null }
              : undefined,
          },
        }
      },
      onPrompt: () => void prompts++,
    })

    const heading = page.getByRole("heading", { name: "Нужно проверить состояние" })
    const check = page.getByRole("button", { name: "Проверить состояние", exact: true })
    const retry = page.getByRole("button", { name: "Повторить шаг", exact: true })
    await expect(heading).toBeVisible()
    await expect(page.getByText("Loginom пока не готов.")).toBeVisible()
    await expect(check).toBeDisabled()
    await expect(retry).toBeDisabled()
    await expect(page.getByText("Сохранение этого шага не подтверждено.")).toBeVisible()
    expect(checks).toBe(0)

    if (outcome === "unknown") {
      await expect(check).toBeInViewport()
      await page.screenshot({ path: test.info().outputPath("step-check-required-390.png"), animations: "disabled" })
    }

    ready = true
    await expect(check).toBeEnabled()
    await expect(retry).toBeDisabled()
    expect(checks).toBe(0)
    await check.click()

    if (outcome === "applied") {
      await expect(page.getByRole("heading", { name: "Шаг применён" })).toBeVisible()
      await expect(retry).toHaveCount(0)
    } else if (outcome === "not_applied") {
      await expect(page.getByText("Проверка показала: шаг не применён.")).toBeVisible()
      await expect(retry).toBeEnabled()
    } else {
      await expect(page.getByText("Проверка не подтвердила исход. Пока не повторяйте шаг.")).toBeVisible()
      await expect(retry).toBeDisabled()
    }

    expect(checks).toBe(1)
    expect(prompts).toBe(0)
  })
}

test("Loginom: checks an uncertain Save by its operation ID", async ({ page }) => {
  const operationId = "save-checkpoint-1"

  const loginom = Schema.decodeUnknownSync(Schema.MutableJson)(
    decodeLoginomMetadata(undefined, {
      toolCallId: operationId,
      host: {
        kind: "save",
        step: {
          outcome: "check_required",
          reason: "unknown_write",
          retryAvailable: false,
          persistence: "unknown",
          save: null,
        },
      },
    }),
  )

  let checks = 0
  await setupTimeline(page, {
    locale: "ru",
    messages: [
      userMessage(),
      assistantMessage([
        toolPart(
          "prt_uncertain_save",
          "loginom_dock_action_run",
          "error",
          { action_key: "package.save_checkpoint", operation_id: operationId },
          { metadata: { loginom } },
        ),
      ]),
    ],
    onRpc({ rpcID, method, body }) {
      if (rpcID === "loginom.connection" && method === "probe") return { output: { reachable: true } }

      if (rpcID !== "loginom.write-outcome" || method !== "check") return

      expect(body).toMatchObject({ input: { sessionID, operationId } })
      checks++

      return {
        output: {
          status: "applied",
          operationId,
          step: {
            outcome: "completed",
            retryAvailable: false,
            persistence: "saved_through",
            save: { operationId, path: "/user/copy.lgp", throughStep: { operationId: "import-1", label: "Импорт" } },
          },
        },
      }
    },
  })

  const check = page.getByRole("button", { name: "Проверить состояние", exact: true })
  const retry = page.getByRole("button", { name: "Повторить шаг", exact: true })
  await expect(check).toBeEnabled()
  await expect(retry).toBeDisabled()
  await check.click()
  await expect(page.getByRole("heading", { name: "Шаг применён" })).toBeVisible()
  await expect(page.getByText("Сохранено до шага «Импорт».")).toBeVisible()
  await expect(retry).toHaveCount(0)
  expect(checks).toBe(1)
})

test("Loginom: refreshed history updates the save on the mounted failure", async ({ page }) => {
  const toolID = "prt_loginom_save_refresh"

  const failed = (saved: boolean) =>
    toolPart(
      toolID,
      writeTool,
      "error",
      {},
      {
        metadata: {
          loginom: {
            v: 1,
            operationId: "write-3",
            state: "settled",
            status: "AMBIGUOUS",
            step: {
              outcome: "check_required",
              retryAvailable: false,
              persistence: saved ? "saved_through" : "unknown",
              save: saved
                ? {
                    operationId: "save-1",
                    path: "/user/copy.lgp",
                    throughStep: { operationId: "read-1", label: "Импорт данных" },
                  }
                : null,
            },
          },
        },
      },
    )

  const history: SessionMessageInfo[] = [
    userMessage(),
    assistantMessage([failed(false), toolPart("prt_follow_up", "shell", "running", { command: "pwd" })]),
  ]

  const timeline = await setupTimeline(page, { locale: "ru", pageMessages: () => ({ items: history }) })
  const unconfirmed = page.getByText("Сохранение этого шага не подтверждено.")
  await expect(unconfirmed).toBeVisible()
  const heading = page.getByRole("heading", { name: "Нужно проверить состояние" })
  const original = await heading.elementHandle()

  history[1] = assistantMessage([failed(true)])
  await timeline.send(status("idle"))

  await expect(page.getByText("Сохранено до шага «Импорт данных».")).toBeVisible()
  await expect(unconfirmed).toHaveCount(0)
  expect(await original?.evaluate((element) => element.isConnected)).toBe(true)
})
