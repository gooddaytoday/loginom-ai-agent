import { expect, test } from "@playwright/test"
import { timelinePresets } from "@opencode/session-ui/timeline/detail"
import { Schema } from "effect"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { decodeLoginomMetadata, type LoginomMetadata } from "../../../loginom-agent/src/loginom-metadata"
import { graphSteps } from "../../../loginom-host/src/manual-edits"
import { windowPackageSchema } from "../../../loginom-host/src/package-schema"
import receipts from "../fixtures/loginom-feed-receipts.json" with { type: "json" }
import {
  assistantMessage,
  messageUpdated,
  partUpdated,
  renderedPartID,
  sessionID,
  setupTimeline,
  status,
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

const wireJson = Schema.decodeUnknownSync(Schema.MutableJson)

function editReceipt(
  manualEdits: NonNullable<LoginomMetadata["manualEdits"]>,
  state: LoginomMetadata["state"],
  toolCallId = "edit-step",
) {
  return wireJson(
    decodeLoginomMetadata(undefined, {
      toolCallId,
      host: { manualEdits, verificationStale: true },
      operation: { operationId: toolCallId, state },
    }),
  )
}

for (const mode of ["detailed", "compact"] as const) {
  test(`shows manual Loginom edits in the ${mode} timeline`, async ({ page }, testInfo) => {
    const position = { x: 10, y: 20 }
    const added = { guid: "{98C84FBE-AD51-491A-BC90-A8BBC87067F8}", label: "Фильтр", type: "filter", position }
    const removed = { guid: "42f9a4f6-06ee-4327-8fd5-710bc67fb68b", label: "Сортировка", type: "sort", position }
    const imported = { guid: "4f0e864b-4b38-481f-8cb1-6cdfd0f146f6", label: "Импорт", type: "import", position }

    const before = {
      document: "sales-package",
      workflow: "sales",
      nodes: [imported, removed],
      links: [{ source: imported.guid, output: "data-out", target: removed.guid, input: "data-in" }],
    }

    const after = {
      ...before,
      nodes: [{ ...imported, label: "Продажи", position: { x: 40, y: 60 } }, added],
      links: [],
    }

    const step = graphSteps()
    step("chat", "previous-turn", 1).settle(null, before)
    const manualEdits = step("chat", "current-turn", 1).edits(after)

    if (!manualEdits) throw Error("The manual edits producer returned no report")

    const running = editReceipt(manualEdits, "running")
    const settled = editReceipt(manualEdits, "settled")

    const editID = "prt_graph_manual_edits"
    const emptyID = "prt_graph_no_edits"
    const saveID = "prt_graph_save"
    const tool = "loginom_dock_action_execute"
    const save = { action_key: "package.save_checkpoint" }

    let filterLabel = "Фильтр в окне"

    const snapshot = () => windowPackageSchema({
      ...after,
      name: "Продажи.lgp",
      navigation_path: [],
      nodes: after.nodes.map((node) => ({
        ...node,
        label: node.guid === added.guid ? filterLabel : node.label,
        ports: [],
      })),
    })

    let submitted = 0
    let schemaReads = 0
    let schemaAvailable = false

    const historyRequested = Promise.withResolvers<void>()
    const releaseHistory = Promise.withResolvers<void>()

    const opening = setupTimeline(page, {
      onRpc({ rpcID, method, body }) {
        if (rpcID !== "loginom.package" || method !== "schema") return

        expect(body).toEqual({ input: { sessionID } })
        schemaReads += 1

        return { output: { snapshot: schemaAvailable ? snapshot() : null } }
      },
      beforeMessagesResponse: async () => {
        if (mode === "compact") {
          historyRequested.resolve()
          await releaseHistory.promise
        }
      },
      locale: "ru",
      onPrompt: () => {
        submitted += 1
      },
      viewport: { width: mode === "detailed" ? 1280 : 390, height: 900 },
      settings: {
        timelineDetail: mode === "detailed" ? timelinePresets[1].value : timelinePresets[2].value,
        newTimeline: mode === "detailed",
      },
      messages: [
        userMessage([userText("Запусти схему с моими правками и сохрани пакет.")]),
        assistantMessage(
          [
            toolPart(
              editID,
              tool,
              "running",
              { action_key: "workflow.run" },
              {
                metadata: { loginomStep: receipts.waiting },
              },
            ),
          ],
          { completed: false },
        ),
      ],
    })

    const edits = page.locator(`[data-timeline-part-id="${renderedPartID(editID)}"]`)
    const saved = page.locator(`[data-timeline-part-id="${renderedPartID(saveID)}"]`)
    const empty = page.locator(`[data-timeline-part-id="${renderedPartID(emptyID)}"]`)

    if (mode === "compact") {
      try {
        await Promise.race([historyRequested.promise, opening.then(() => historyRequested.promise)])
        await expect(edits).toHaveCount(0)
      } finally {
        releaseHistory.resolve()
      }
    }

    const timeline = await opening
    await timeline.waitForPart(editID)

    const notice = page.getByText(/^Учёл ваши правки/)
    await expect(notice).toHaveCount(0)
    await timeline.send(partUpdated(toolPart(editID, tool, "running", {}, { metadata: { loginom: running } })))
    await expect(notice).toBeVisible()
    await expect(edits).toContainText(/^Учёл ваши правки[\s\S]*Работаю в Loginom/)
    await timeline.send(
      partUpdated(
        toolPart(
          editID,
          tool,
          "running",
          {},
          {
            metadata: { loginom: running, loginomStep: receipts.configuring },
          },
        ),
      ),
    )
    await expect(edits).toContainText(/^Учёл ваши правки[\s\S]*Собираю сценарий в Loginom/)
    await page.screenshot({
      path: testInfo.outputPath(`manual-edits-running-${page.viewportSize()?.width}.png`),
      animations: "disabled",
    })
    await timeline.send(
      partUpdated(
        toolPart(
          editID,
          tool,
          "completed",
          { action_key: "workflow.run" },
          {
            metadata: { loginom: settled },
          },
        ),
      ),
    )
    await timeline.send(
      partUpdated(
        toolPart(saveID, "loginom_dock_action_run", "completed", save, {
          metadata: { loginom: receipts.saveGraph },
        }),
      ),
    )
    await timeline.send(partUpdated(toolPart(emptyID, tool, "completed", {}, { metadata: { loginom: receipts.node } })))
    await timeline.send(
      partUpdated(textPart("prt_graph_follow_up", "Пакет сохранён. В сохранённой схеме узел называется «Левое».")),
    )

    await timeline.send([messageUpdated(assistantMessage([])), status("idle")])

    await expect(notice).toHaveCount(1)
    await expect(edits).toContainText(/^Учёл ваши правки[\s\S]*Выполнил шаг в Loginom/)
    await expect(saved).toContainText(/^В сохранённом пакете имя узла изменилось[\s\S]*Сохранил/)

    if (mode === "detailed") {
      await expect(edits.getByRole("listitem")).toHaveCount(5)

      for (const [subject, detail] of [
        ["Фильтр", "Узел добавлен"],
        ["Сортировка", "Узел удалён"],
        ["Продажи", "Было «Импорт»"],
        ["Продажи", "Переместили из (10, 20) в (40, 60)"],
        ["Импорт → Сортировка", "Удалили связь · выход data-out → вход data-in"],
      ]) {
        await expect(edits.getByRole("listitem").filter({ hasText: detail })).toContainText(subject)
      }

      await expect.poll(() => schemaReads).toBeGreaterThan(0)
      await expect(edits.getByRole("button", { name: "Фильтр", exact: true })).toHaveCount(0)
    } else {
      await expect(notice).toHaveText(
        "Учёл ваши правки: переименовали «Импорт» в «Продажи», переместили «Продажи», добавили «Фильтр» и ещё 2 правки.",
      )
      await expect(edits.getByRole("listitem")).toHaveCount(0)
    }

    await expect(
      saved.getByText("В сохранённом пакете имя узла изменилось с «Слияние» на «Левое»", { exact: true }),
    ).toBeVisible()
    await expect(empty).toBeVisible()
    await expect(empty.getByText(/^Учёл ваши правки/)).toHaveCount(0)
    await expect(page.getByText("В сохранённой схеме узел называется «Левое».", { exact: false })).toBeVisible()

    await expect(
      page.getByRole("button", { name: mode === "detailed" ? "Подробно" : "Кратко", exact: true }),
    ).toHaveAttribute("aria-pressed", "true")
    const width = page.viewportSize()?.width
    await page.screenshot({ path: testInfo.outputPath(`manual-edits-${width}.png`), animations: "disabled" })

    const composer = page.getByRole("textbox", { name: "Промпт", exact: true })
    await composer.fill("Черновик пользователя")
    await saved.getByRole("button", { name: "Попросить исправить", exact: true }).click()
    await expect(composer).toBeFocused()
    await expect(composer).toContainText("Черновик пользователя")
    await expect(composer).toContainText(
      'Проверьте, можно ли восстановить имя "Слияние" у узла 4527f5b0-c77f-4fcc-91be-fccae0406581, сейчас сохранённого как "Левое".',
    )
    expect(submitted).toBe(0)

    await page.getByRole("button", { name: mode === "detailed" ? "Кратко" : "Подробно", exact: true }).click()
    const details = edits.getByText("Узел добавлен", { exact: true })

    if (mode === "detailed") {
      await expect(details).toBeHidden()
      schemaAvailable = true
      await page.getByRole("button", { name: "Подробно", exact: true }).click()
      const filter = edits.getByRole("button", { name: "Фильтр", exact: true })
      const rename = edits.getByRole("listitem").filter({ hasText: "Было «Импорт»" })
      await expect(edits.getByRole("button", { name: "Сортировка", exact: true })).toHaveCount(0)
      const diagram = page.getByRole("region", { name: "Схема пакета" })
      await rename.getByRole("button", { name: "Продажи", exact: true }).click()
      await expect(diagram.getByRole("button", { name: "Продажи", exact: true })).toHaveAttribute("aria-pressed", "true")
      await page.goBack()
      await expect(filter).toBeVisible()
      filterLabel = "Фильтр после правки"
      await filter.click()
      await expect(diagram.getByRole("button", { name: "Фильтр после правки", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      )
      await expect(diagram.getByRole("button", { name: "Фильтр в окне", exact: true })).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath("manual-edits-open-fresh-node-1280.png"), animations: "disabled" })
    } else await expect(details).toBeVisible()
  })
}

test("shares one window schema check across manual edit notices", async ({ page }, testInfo) => {
  const filter = {
    guid: "98c84fbe-ad51-491a-bc90-a8bbc87067f8",
    label: "Фильтр",
    type: "filter",
    position: { x: 10, y: 20 },
  }

  const sort = {
    guid: "42f9a4f6-06ee-4327-8fd5-710bc67fb68b",
    label: "Сортировка",
    type: "sort",
    position: { x: 250, y: 20 },
  }

  const before = { document: "unsaved-package", workflow: "sales", nodes: [], links: [] }
  const withFilter = { ...before, nodes: [filter] }
  const withBoth = { ...before, nodes: [filter, sort] }

  const step = graphSteps()
  step("chat", "baseline", 1).settle(null, before)
  const first = step("chat", "filter-turn", 1)
  const firstEdits = first.settle(withFilter, withFilter)
  first.delivered()
  const secondEdits = step("chat", "sort-turn", 1).settle(withBoth, withBoth)

  if (!firstEdits || !secondEdits) throw Error("The manual edits producer returned no report")

  const firstID = "prt_added_filter"
  const secondID = "prt_added_sort"
  const tool = "loginom_dock_action_execute"
  const input = { action_key: "workflow.run" }
  const release = Promise.withResolvers<void>()
  let reads = 0
  let reading = false
  let sortLabel = sort.label

  const timeline = await setupTimeline(page, {
    locale: "ru",
    viewport: { width: 1280, height: 900 },
    settings: { newTimeline: true, timelineDetail: timelinePresets[2].value },
    async onRpc({ rpcID, method, body }) {
      if (rpcID !== "loginom.package" || method !== "schema") return

      expect(body).toEqual({ input: { sessionID } })
      reads += 1

      // The managed window rejects a second schema read while it is serving the first.
      if (reading) return { output: { snapshot: null } }

      reading = true

      try {
        await release.promise

        return {
          output: {
            snapshot: windowPackageSchema({
              ...withBoth,
              name: "Продажи",
              navigation_path: [],
              nodes: [{ ...filter, ports: [] }, { ...sort, label: sortLabel, ports: [] }],
            }),
          },
        }
      } finally {
        reading = false
      }
    },
    messages: [
      userMessage([userText("Запусти схему с фильтром.")], { id: "msg_filter_user", created: 1700000000000 }),
      assistantMessage(
        [toolPart(firstID, tool, "completed", input, { metadata: { loginom: editReceipt(firstEdits, "settled", firstID) } })],
        { id: "msg_filter_assistant", parentID: "msg_filter_user", created: 1700000001000 },
      ),
      userMessage([userText("Запусти схему после сортировки.")], { id: "msg_sort_user", created: 1700000003000 }),
      assistantMessage(
        [toolPart(secondID, tool, "completed", input, { metadata: { loginom: editReceipt(secondEdits, "settled", secondID) } })],
        { id: "msg_sort_assistant", parentID: "msg_sort_user", created: 1700000004000 },
      ),
    ],
  })

  await timeline.waitForPart(firstID)
  await timeline.waitForPart(secondID)
  expect(reads).toBe(0)

  const firstRow = page.locator(`[data-timeline-part-id="${renderedPartID(firstID)}"]`)
  const secondRow = page.locator(`[data-timeline-part-id="${renderedPartID(secondID)}"]`)

  try {
    await page.getByRole("button", { name: "Подробно", exact: true }).click()
    await expect(firstRow.getByText("Узел добавлен", { exact: true })).toBeVisible()
    await expect(secondRow.getByText("Узел добавлен", { exact: true })).toBeVisible()
    await expect.poll(() => reads).toBeGreaterThan(0)
  } finally {
    release.resolve()
  }

  await expect(firstRow.getByRole("button", { name: filter.label, exact: true })).toBeVisible()
  const sortLink = secondRow.getByRole("button", { name: sort.label, exact: true })
  await expect(sortLink).toBeVisible()
  expect(reads).toBe(1)
  await page.screenshot({ path: testInfo.outputPath("manual-edits-shared-schema-1280.png"), animations: "disabled" })

  sortLabel = "Сортировка в окне"
  await sortLink.click()
  const diagram = page.getByRole("region", { name: "Схема пакета" })
  await expect(diagram.getByRole("button", { name: sortLabel, exact: true })).toHaveAttribute("aria-pressed", "true")
  expect(reads).toBe(2)
})

for (const newTimeline of [false, true]) {
  const view = newTimeline ? "new" : "classic"
  test(`keeps manual Loginom edits above the failure card in the ${view} timeline`, async ({ page }, testInfo) => {
    const id = "prt_manual_edits_before_failure"
    const tool = "loginom_dock_action_execute"
    const input = { action_key: "workflow.run" }
    const before = { document: "sales-package", workflow: "sales", nodes: [], links: [] }

    const filter = {
      guid: "98c84fbe-ad51-491a-bc90-a8bbc87067f8",
      label: "Фильтр",
      type: "filter",
      position: { x: 10, y: 20 },
    }

    const step = graphSteps()
    step("chat", "previous-turn", 1).settle(null, before)
    const manualEdits = step("chat", "current-turn", 1).edits({ ...before, nodes: [filter] })

    if (!manualEdits) throw Error("The manual edits producer returned no report")

    const width = newTimeline ? 1280 : 390

    const timeline = await setupTimeline(page, {
      locale: "ru",
      viewport: { width, height: 900 },
      settings: { newTimeline, timelineDetail: timelinePresets[2].value },
      messages: [
        userMessage(),
        assistantMessage(
          [toolPart(id, tool, "running", input, { metadata: { loginomStep: receipts.waiting } })],
          { completed: false },
        ),
      ],
    })

    await timeline.waitForPart(id)
    const row = page.locator(`[data-timeline-part-id="${renderedPartID(id)}"]`)
    const notice = row.getByText("Учёл ваши правки: добавили «Фильтр».", { exact: true })
    await timeline.send(
      partUpdated(toolPart(id, tool, "running", input, { metadata: { loginom: editReceipt(manualEdits, "running") } })),
    )
    await expect(notice).toBeVisible()

    const error = "LOGINOM_RUNTIME_UNAVAILABLE"
    await timeline.send([
      ...partUpdated(
        toolPart(id, tool, "error", input, {
          error,
          metadata: { isError: true, loginom: editReceipt(manualEdits, "settled") },
        }),
      ),
      messageUpdated(assistantMessage([])),
      status("idle"),
    ])

    const card = row.locator('[data-kind="tool-error-card"]')
    const disclosure = card.getByRole("button", { name: /Шаг Loginom/ })
    await expect(disclosure).toBeVisible()

    if ((await disclosure.getAttribute("aria-expanded")) === "false") await disclosure.click()
    await expect(card.getByText(error, { exact: true })).toBeVisible()
    await expect(notice).toBeVisible()
    await expect(row).toContainText(/^Учёл ваши правки[\s\S]*LOGINOM_RUNTIME_UNAVAILABLE/)
    await page.screenshot({ path: testInfo.outputPath(`manual-edits-failure-${width}.png`), animations: "disabled" })
  })
}

for (const newTimeline of [false, true]) {
  const view = newTimeline ? "new" : "classic"
  test(`keeps manual Loginom edits and the native error in the ${view} timeline`, async ({ page }, testInfo) => {
    const id = "prt_renamed_node_execution_failed"
    const tool = "dock_node_apply"
    const toolName = "loginom_" + tool
    const operationId = "failed-import"
    const input = { operation_id: operationId }
    const guid = "fc94c88b-6b37-451b-9d57-a9378122d8a3"
    const node = { guid, label: "Импорт", type: "imports.text", position: { x: 0, y: 0 } }
    const before = { document: "sales-package", workflow: "sales", nodes: [node], links: [] }

    const step = graphSteps()
    step("chat", "previous-turn", 1).settle(null, before)
    const manualEdits = step("chat", "execute-turn", 1).edits({ ...before, nodes: [{ ...node, label: "Продажи" }] })

    if (!manualEdits) throw Error("The manual edits producer returned no report")

    const width = newTimeline ? 1280 : 390

    const timeline = await setupTimeline(page, {
      locale: "ru",
      viewport: { width, height: 900 },
      settings: { newTimeline, timelineDetail: timelinePresets[2].value },
      messages: [
        userMessage([userText("Запусти узел «Продажи».")]),
        assistantMessage(
          [toolPart(id, toolName, "running", input, { metadata: { loginomStep: receipts.waiting } })],
          { completed: false },
        ),
      ],
    })

    await timeline.waitForPart(id)
    const row = page.locator(`[data-timeline-part-id="${renderedPartID(id)}"]`)
    const notice = row.getByText(/^Учёл ваши правки.*Импорт.*Продажи/)
    const fixture = fileURLToPath(new URL("../fixtures/loginom-native-failure.ts", import.meta.url))
    const json = execFileSync("bun", [fixture], { input: JSON.stringify({ id, guid, operationId, manualEdits }), encoding: "utf8" })
    const record = Schema.Record(Schema.String, Schema.MutableJson)

    const emitted = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({
      progress: record,
      failure: Schema.Struct({ error: Schema.Struct({ message: Schema.String }), metadata: record }),
    })))(json)

    await timeline.send(partUpdated(toolPart(id, toolName, "running", input, { metadata: emitted.progress })))
    await expect(notice).toBeVisible()

    await timeline.send([
      ...partUpdated(toolPart(id, toolName, "error", input, {
        error: emitted.failure.error.message,
        metadata: emitted.failure.metadata,
      })),
      messageUpdated(assistantMessage([])),
      status("idle"),
    ])

    await expect(row.getByText(/NODE_EXECUTION_FAILED — Loginom не ответил · попытка 1/)).toBeVisible()
    await expect(notice).toBeVisible()
    await expect(row).toContainText(/^Учёл ваши правки[\s\S]*NODE_EXECUTION_FAILED/)
    await page.screenshot({ path: testInfo.outputPath(`manual-edits-native-failure-${width}.png`), animations: "disabled" })
  })
}

test("shows the omitted manual edits count only once in the detailed timeline", async ({ page }) => {
  const before = {
    document: "sales-package",
    workflow: "sales",
    nodes: Array.from({ length: 23 }, (_, index) => ({
      guid: `removed-${index}`,
      label: `Фильтр ${index}`,
      type: "filter",
      position: { x: 0, y: index },
    })),
    links: [],
  }

  const next = graphSteps()
  next("chat", "previous-turn", 1).settle(null, before)
  const manualEdits = next("chat", "current-turn", 1).edits({ ...before, nodes: [] })

  if (!manualEdits) throw Error("The manual edits producer returned no report")

  const loginom = editReceipt(manualEdits, "settled")

  const id = "prt_omitted_manual_edits"

  const timeline = await setupTimeline(page, {
    locale: "ru",
    settings: { timelineDetail: timelinePresets[1].value },
    messages: [
      userMessage(),
      assistantMessage([toolPart(id, "loginom_dock_action_execute", "completed", {}, { metadata: { loginom } })]),
    ],
  })

  await timeline.waitForPart(id)
  const row = page.locator(`[data-timeline-part-id="${renderedPartID(id)}"]`)
  await expect(row.getByText("ещё 3 правки", { exact: true })).toBeVisible()
  await expect(row.getByText(/ещё 3 правки|Не показано ручных правок · 3/)).toHaveCount(1)
})
