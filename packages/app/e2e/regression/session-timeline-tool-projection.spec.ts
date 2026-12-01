import { expect, test } from "@playwright/test"
import { timelinePresets } from "@opencode/session-ui/timeline/detail"
import { finalMessageID, finalPartID, packageChangesState, setupPackageChanges } from "../utils/loginom-package-changes"
import { assistantMessage, partUpdated, setupTimeline, textPart, toolPart, userMessage } from "../utils/timeline"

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

test("shows a package changes result and saves and undoes a version", async ({ page }, testInfo) => {
  const { card, calls, sessionID, version, copy, revision, savedRecordID } = await setupPackageChanges(page)
  await expect(card.getByText("копия агента")).toBeVisible()
  const finalReply = page.getByText("Внёс изменения в копию пакета.", { exact: true })
  await expect(finalReply).toBeVisible()
  await expect.poll(async () => finalReply.evaluate((reply) => {
    const result = document.querySelector('section[aria-label="Изменения пакета"]')
    return !!result && Boolean(reply.compareDocumentPosition(result) & Node.DOCUMENT_POSITION_FOLLOWING)
  })).toBe(true)
  await expect(card.getByRole("list", { name: "Счётчики изменений" }).getByRole("listitem")).toHaveText([
    "+1 добавлено",
    "~3 изменено",
    "−1 удалено",
  ])
  await expect(card.getByText("Сверка запуском: в копии 120 строк, как в исходном пакете.")).toBeVisible()
  // В-72: viewing needs its own Loginom window; the card never switches the agent's working window.
  await expect(card.getByRole("status")).toHaveText(copy)
  await expect(card.getByRole("button", { name: "Посмотреть в Loginom" })).toHaveCount(0)
  await expect(card.getByRole("button", { name: "Посмотреть на схеме" })).toHaveCount(0)
  const disclosure = card.getByRole("button", { name: "Изменённые узлы (5)", exact: true })
  await expect(disclosure).toHaveAttribute("aria-expanded", "false")
  await card.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath("package-changes-1280.png"), animations: "disabled" })
  await disclosure.click()
  const nodes = card.getByRole("list", { name: "Изменённые узлы" })
  await expect(nodes.getByRole("listitem")).toHaveCount(5)
  await expect(nodes.getByText("Импорт продаж — изменены связи", { exact: true })).toBeVisible()
  await expect(nodes.getByText(/Фильтр по дате — .*изменены связи/)).toBeVisible()
  await expect(nodes.getByText(/Итоги продаж — переименован из «Группировка»/)).toBeVisible()
  await expect(nodes.locator("del")).toHaveText("Промежуточная выгрузка")

  const save = card.getByRole("button", { name: "Сохранить новой версией" })
  await save.click()
  await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2.lgp")
  await page.reload()
  await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2.lgp")
  await expect(card.getByRole("button", { name: "Открыть", exact: true })).toHaveCount(0)
  await card.getByRole("button", { name: "Отменить сохранение" }).click()
  await expect(save).toBeEnabled()
  expect(calls).toEqual([
    { method: "save-version", input: { sessionID, revision } },
    { method: "undo-save", input: { sessionID, path: version, recordID: savedRecordID } },
  ])
  await card.getByRole("button", { name: "Отменить изменения" }).click()
  await expect(card.getByRole("status")).toHaveText("Изменения отменены.")
  await expect(save).toHaveCount(0)
  expect(calls.at(-1)).toEqual({ method: "discard", input: { sessionID, revision } })
})

test("an older tab cannot undo a publication saved again at the same path", async ({ page, context }) => {
  const state = packageChangesState()
  const first = await setupPackageChanges(page, { state })
  const saved = "Сохранено новой версией: Продажи — v2.lgp"
  const save = "Сохранить новой версией"
  const undo = "Отменить сохранение"
  await first.card.getByRole("button", { name: save }).click()
  await expect(first.card.getByRole("status")).toHaveText(saved)

  const nextPage = await context.newPage()
  const second = await setupPackageChanges(nextPage, { state })
  await expect(second.card.getByRole("status")).toHaveText(saved)
  await second.card.getByRole("button", { name: undo, exact: true }).click()
  await second.card.getByRole("button", { name: save }).click()
  await expect(second.card.getByRole("status")).toHaveText(saved)

  await first.card.getByRole("button", { name: undo, exact: true }).click()
  await expect(first.card.getByRole("alert")).toHaveText("Карточка больше не соответствует текущему пакету. Пакет не изменён.")
  expect(first.calls.at(-1)).toEqual({
    method: "undo-save",
    input: { sessionID: first.sessionID, path: first.version, recordID: first.savedRecordID },
  })
  await nextPage.reload()
  await expect(second.card.getByRole("status")).toHaveText(saved)
  await second.card.getByRole("button", { name: undo, exact: true }).click()
  await expect(second.card.getByRole("button", { name: save })).toBeEnabled()
})

test("confirms replacement on a narrow screen and restores the previous version", async ({ page }, testInfo) => {
  const { card, calls, sessionID, backup, schemaUrl, revision, copy, backupRecordID } = await setupPackageChanges(page, {
    width: 390,
    schema: true,
  })
  const replace = card.getByRole("button", { name: "Заменить исходный…" })
  await expect(replace).toBeEnabled()
  await page.getByText("Внёс изменения в копию пакета.", { exact: true })
    .evaluate((reply) => reply.scrollIntoView({ block: "start" }))
  await page.screenshot({ path: testInfo.outputPath("package-changes-390.png"), animations: "disabled" })
  const opened = page.context().waitForEvent("page")
  await card.getByRole("button", { name: "Посмотреть на схеме" }).click()
  const schemaPage = await opened
  await schemaPage.waitForURL(schemaUrl)
  await schemaPage.close()

  await replace.click()
  const dialog = page.getByRole("dialog", { name: "Заменить исходный пакет?" })
  await expect(dialog).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  expect(calls).toEqual([])

  await replace.click()
  await dialog.getByRole("button", { name: "Заменить", exact: true }).click()
  await expect(card.getByRole("status")).toHaveText(`Исходный пакет заменён. Резервная копия: ${backup}`)
  await page.reload()
  await expect(card.getByRole("status")).toHaveText(`Исходный пакет заменён. Резервная копия: ${backup}`)
  await card.getByRole("button", { name: "Вернуть прежнюю версию" }).click()
  await expect(card.getByRole("status")).toHaveText("Прежняя версия восстановлена.")
  expect(calls).toEqual([
    { method: "replace-original", input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true } },
    { method: "restore-previous", input: { sessionID, backupPath: backup, recordID: backupRecordID } },
  ])
})

for (const reload of [false, true]) {
  test(`checks an interrupted save ${reload ? "after reloading" : "in the current card"} and offers to undo the confirmed version`, async ({ page }) => {
    const { card, calls, copy, revision, sessionID, statusReads } =
      await setupPackageChanges(page, { interrupted: "saved" })
    await card.getByRole("button", { name: "Сохранить новой версией" }).click()
    await expect(card.getByRole("alert")).toContainText("Не удалось подтвердить результат")
    if (reload) await page.reload()
    await expect(card.getByRole("status")).toHaveText("Подтверждение сохранения прервалось.")
    await card.getByRole("button", { name: "Проверить сохранение" }).click()
    await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2.lgp")
    await expect(card.getByRole("button", { name: "Отменить сохранение" })).toBeEnabled()
    expect(calls).toEqual([
      { method: "save-version", input: { sessionID, revision } },
      { method: "check-save", input: { sessionID, revision, copyPath: copy } },
    ])
    expect(statusReads()).toBe(reload ? 2 : 1)
  })
}

test("returns to the draft when the interrupted save was not applied", async ({ page }) => {
  const { card, calls, copy, revision, sessionID } = await setupPackageChanges(page, { interrupted: "draft" })
  const save = card.getByRole("button", { name: "Сохранить новой версией" })
  await save.click()
  await card.getByRole("button", { name: "Проверить сохранение" }).click()
  await expect(save).toBeEnabled()
  await expect(card.getByRole("alert")).toHaveCount(0)
  expect(calls).toEqual([
    { method: "save-version", input: { sessionID, revision } },
    { method: "check-save", input: { sessionID, revision, copyPath: copy } },
  ])
})

for (const reload of [false, true]) {
  test(`finishes an interrupted discard ${reload ? "after reloading" : "in the current card"}`, async ({ page }, testInfo) => {
    const { card, calls, revision, sessionID, statusReads } = await setupPackageChanges(page, {
      interruptedDiscard: true,
      width: reload ? 1280 : 390,
    })
    await card.getByRole("button", { name: "Отменить изменения" }).click()
    await expect(card.getByRole("alert")).toHaveText("Подтверждение отмены прервалось.")
    if (reload) await page.reload()
    await expect(card.getByRole("button", { name: "Сохранить новой версией" })).toHaveCount(0)
    const resume = card.getByRole("button", { name: "Завершить отмену" })
    await expect(resume).toBeEnabled()
    if (!reload) await page.screenshot({ path: testInfo.outputPath("package-changes-discard-390.png"), animations: "disabled" })
    await resume.click()
    await expect(card.getByRole("status")).toHaveText("Изменения отменены.")
    expect(calls).toEqual([
      { method: "discard", input: { sessionID, revision } },
      { method: "discard", input: { sessionID, revision } },
    ])
    expect(statusReads()).toBe(reload ? 2 : 1)
  })
}

for (const reload of [false, true]) {
  test(`finishes an interrupted undo ${reload ? "after reloading" : "in the current card"}`, async ({ page }, testInfo) => {
    const { card, calls, revision, sessionID, statusReads, version, savedRecordID } = await setupPackageChanges(page, {
      interruptedUndo: true,
      width: reload ? 1280 : 390,
    })
    const save = card.getByRole("button", { name: "Сохранить новой версией" })
    await save.click()
    await card.getByRole("button", { name: "Отменить сохранение", exact: true }).click()
    await expect(card.getByRole("alert")).toHaveText("Подтверждение отмены сохранения прервалось.")
    if (reload) await page.reload()
    await expect(save).toHaveCount(0)
    const resume = card.getByRole("button", { name: "Завершить отмену сохранения" })
    await expect(resume).toBeEnabled()
    if (!reload) await page.screenshot({ path: testInfo.outputPath("package-changes-undo-390.png"), animations: "disabled" })
    await resume.click()
    await expect(save).toBeEnabled()
    expect(calls).toEqual([
      { method: "save-version", input: { sessionID, revision } },
      { method: "undo-save", input: { sessionID, path: version, recordID: savedRecordID } },
      { method: "undo-save", input: { sessionID, path: version, recordID: savedRecordID } },
    ])
    expect(statusReads()).toBe(reload ? 2 : 1)
  })
}

for (const published of [false, true]) {
  for (const reload of [false, true]) {
    test(`finishes an interrupted replacement from a ${published ? "saved version" : "draft"} ${reload ? "after reloading" : "in the current card"}`, async ({ page }, testInfo) => {
      const { card, calls, revision, copy, version, savedFingerprint, savedRecordID, sessionID, statusReads, backup } =
        await setupPackageChanges(page, { interruptedReplace: true, width: reload ? 390 : 1280 })
      if (published) {
        await card.getByRole("button", { name: "Сохранить новой версией" }).click()
        await expect(card.getByRole("status")).toContainText("Сохранено новой версией")
      }
      await card.getByRole("button", { name: "Заменить исходный…" }).click()
      const dialog = page.getByRole("dialog", { name: "Заменить исходный пакет?" })
      await dialog.getByRole("button", { name: "Заменить", exact: true }).click()
      await expect(card.getByRole("alert")).toHaveText("Подтверждение замены прервалось.")
      if (reload) await page.reload()
      const resume = card.getByRole("button", { name: "Завершить замену" })
      await expect(resume).toBeEnabled()
      await expect(card.getByRole("button", { name: "Заменить исходный…" })).toHaveCount(0)
      if (published && reload)
        await page.screenshot({ path: testInfo.outputPath("package-changes-replace-recovery-390.png"), animations: "disabled" })
      await resume.click()
      await expect(card.getByRole("status")).toHaveText(`Исходный пакет заменён. Резервная копия: ${backup}`)
      await expect(card.getByRole("button", { name: "Вернуть прежнюю версию" })).toBeEnabled()
      const input = {
        sessionID, sourcePath: published ? version : copy, fingerprint: published ? savedFingerprint : revision, confirmed: true,
        ...(published && { recordID: savedRecordID }),
      }
      expect(calls).toEqual([
        ...(published ? [{ method: "save-version", input: { sessionID, revision } }] : []),
        { method: "replace-original", input },
        { method: "replace-original", input },
      ])
      expect(statusReads()).toBe(reload ? 2 : 1)
    })
  }
}

for (const reload of [false, true]) {
  test(`checks an interrupted restore ${reload ? "after reloading" : "in the current card"}`, async ({ page }, testInfo) => {
    const { card, calls, revision, copy, sessionID, statusReads, backup, backupRecordID } =
      await setupPackageChanges(page, { interruptedRestore: true, width: reload ? 390 : 1280 })
    await card.getByRole("button", { name: "Заменить исходный…" }).click()
    const dialog = page.getByRole("dialog", { name: "Заменить исходный пакет?" })
    await dialog.getByRole("button", { name: "Заменить", exact: true }).click()
    const restore = card.getByRole("button", { name: "Вернуть прежнюю версию" })
    await restore.click()
    await expect(card.getByRole("alert")).toHaveText("Подтверждение возврата прежней версии прервалось.")
    if (reload) await page.reload()
    const resume = card.getByRole("button", { name: "Завершить возврат" })
    await expect(resume).toBeEnabled()
    await expect(restore).toHaveCount(0)
    if (reload)
      await page.screenshot({ path: testInfo.outputPath("package-changes-restore-recovery-390.png"), animations: "disabled" })
    await resume.click()
    await expect(card.getByRole("status")).toHaveText("Прежняя версия восстановлена.")
    expect(calls).toEqual([
      { method: "replace-original", input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true } },
      { method: "restore-previous", input: { sessionID, backupPath: backup, recordID: backupRecordID } },
      { method: "restore-previous", input: { sessionID, backupPath: backup, recordID: backupRecordID } },
    ])
    expect(statusReads()).toBe(reload ? 2 : 1)
  })
}

for (const newTimeline of [false, true]) {
  test(`keeps the confirmation active while the final reply is updated (${newTimeline ? "new timeline" : "original timeline"})`, async ({ page }) => {
    const { card, calls, copy, revision, sessionID, statusReads, timeline } = await setupPackageChanges(page, { newTimeline })
    await card.getByRole("button", { name: "Заменить исходный…" }).click()
    const dialog = page.getByRole("dialog", { name: "Заменить исходный пакет?" })
    const backgroundCard = page.getByRole("region", { name: "Изменения пакета", includeHidden: true })
    await expect(dialog).toBeVisible()
    await expect(backgroundCard).toHaveAttribute("aria-busy", "true")
    await timeline.send(partUpdated({ ...textPart(finalPartID, "Сценарий продаж обновлён."), messageID: finalMessageID }))
    await expect(page.getByText("Сценарий продаж обновлён.", { exact: true })).toBeAttached()
    await expect(backgroundCard).toHaveAttribute("aria-busy", "true")
    await dialog.getByRole("button", { name: "Заменить", exact: true }).click()
    await expect(card.getByRole("status")).toContainText("Исходный пакет заменён.")
    expect(statusReads()).toBe(1)
    expect(calls).toEqual([
      { method: "replace-original", input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true } },
    ])
  })
}

test("keeps the full counters and actions when the diff has partial details", async ({ page }) => {
  const { card, calls, revision, sessionID } = await setupPackageChanges(page, { truncated: true })
  await expect(card.getByRole("list", { name: "Счётчики изменений" })).toContainText("~148 изменено")
  await card.getByRole("button", { name: "Изменённые узлы (150)", exact: true }).click()
  await expect(card.getByRole("list", { name: "Изменённые узлы" }).getByRole("listitem")).toHaveCount(5)
  await expect(card.getByText("Показана часть деталей. Счётчики учитывают все изменения.")).toBeVisible()
  await expect(card.getByRole("button", { name: "Отменить изменения" })).toBeEnabled()
  await card.getByRole("button", { name: "Сохранить новой версией" }).click()
  await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2.lgp")
  expect(calls).toEqual([{ method: "save-version", input: { sessionID, revision } }])
})

test("keeps actions above all 150 changed node rows on a narrow screen", async ({ page }, testInfo) => {
  const { card } = await setupPackageChanges(page, { width: 390, renames: 150 })
  const save = card.getByRole("button", { name: "Сохранить новой версией" })
  const disclosure = card.getByRole("button", { name: "Изменённые узлы (150)", exact: true })
  await expect(disclosure).toHaveAttribute("aria-expanded", "false")
  await expect(save).toBeInViewport()
  await expect(card.getByRole("list", { name: "Изменённые узлы" })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("package-changes-390-long.png"), animations: "disabled" })
  await disclosure.click()
  const nodes = card.getByRole("list", { name: "Изменённые узлы" })
  await expect(nodes.getByRole("listitem")).toHaveCount(150)
  await expect(nodes.getByRole("listitem").last()).toContainText("Узел 150")
  await expect.poll(() => save.evaluate((button) => {
    const list = button.closest("section")?.querySelector('ul[aria-label="Изменённые узлы"]')
    return !!list && Boolean(button.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING)
  })).toBe(true)
  await disclosure.click()
  await expect(disclosure).toHaveAttribute("aria-expanded", "false")
  await expect(save).toBeInViewport()
})

test("keeps the draft when Loginom says the package is busy", async ({ page }) => {
  const { card, calls, sessionID, revision, copy } = await setupPackageChanges(page, { busy: true })
  await card.getByRole("button", { name: "Заменить исходный…" }).click()
  await page
    .getByRole("dialog", { name: "Заменить исходный пакет?" })
    .getByRole("button", { name: "Заменить", exact: true })
    .click()
  await expect(card.getByRole("alert")).toHaveText("Пакет занят. Закройте его в Loginom и попробуйте ещё раз.")
  await expect(card.getByRole("button", { name: "Сохранить новой версией" })).toBeEnabled()
  await expect(card.getByRole("button", { name: "Вернуть прежнюю версию" })).toHaveCount(0)
  expect(calls).toEqual([{ method: "replace-original", input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true } }])
})

for (const newTimeline of [false, true]) {
  const name = newTimeline ? "new timeline" : "original timeline"
  test(`saves the previous card after a stopped continuation without a new card (${name})`, async ({ page }, info) => {
    const width = newTimeline ? 390 : 1280
    const { card, calls, revision, sessionID } = await setupPackageChanges(page, {
      newTimeline, stopped: newTimeline ? "idle" : "assistant", width,
    })
    await expect(page.getByText("Улучши пакет ещё.", { exact: true })).toBeVisible()
    await expect(card).toHaveCount(1)
    const save = card.getByRole("button", { name: "Сохранить новой версией" })
    await expect(save).toBeEnabled()
    await card.scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath(`package-changes-after-stop-${width}.png`), animations: "disabled" })

    await save.click()
    await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2.lgp")
    expect(calls).toEqual([{ method: "save-version", input: { sessionID, revision } }])
  })

  test(`re-enables the previous card after a save attempt during a stopped edit (${name})`, async ({ page }, info) => {
    const width = newTimeline ? 390 : 1280
    const { card, calls, copy, interruptContinuation, revision, sessionID } = await setupPackageChanges(page, {
      newTimeline, running: true, width,
    })
    await expect(page.getByText("Улучши пакет ещё.", { exact: true })).toBeVisible()
    const save = card.getByRole("button", { name: "Сохранить новой версией" })
    const actions = [
      save,
      card.getByRole("button", { name: "Заменить исходный…" }),
      card.getByRole("button", { name: "Отменить изменения" }),
    ]
    await expect(card.getByRole("status")).toHaveText(copy)
    await card.scrollIntoViewIfNeeded()
    if (await save.isVisible() && await save.isEnabled()) {
      await save.click()
      await expect(card.getByRole("alert")).toHaveText("Карточка больше не соответствует текущему пакету. Пакет не изменён.")
      expect(calls).toEqual([])
    }

    for (const action of actions) await expect(action).toHaveCount(0)
    expect(calls).toEqual([])
    await page.screenshot({ path: info.outputPath(`package-changes-during-edit-${width}.png`), animations: "disabled" })

    await interruptContinuation()
    for (const action of actions) await expect(action).toBeEnabled()
    await expect(card.getByRole("alert")).toHaveCount(0)
    await card.scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath(`package-changes-unlocked-after-stop-${width}.png`), animations: "disabled" })
    await save.click()
    await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2.lgp")
    expect(calls).toEqual([{ method: "save-version", input: { sessionID, revision } }])
  })
}

test("does not send a package mutation from a superseded turn", async ({ page }) => {
  const { card, calls } = await setupPackageChanges(page, { stale: true })
  const save = card.getByRole("button", { name: "Сохранить новой версией" })
  await save.click()
  await expect(card.getByRole("alert")).toHaveText(
    "Карточка больше не соответствует текущему пакету. Пакет не изменён.",
  )
  await expect(save).toBeDisabled()
  expect(calls).toEqual([])
})

test("does not report replacement when the confirmed revision has changed", async ({ page }) => {
  const { card, calls, sessionID, revision, copy } = await setupPackageChanges(page, { changed: true })
  const replace = card.getByRole("button", { name: "Заменить исходный…" })
  await replace.click()
  await page
    .getByRole("dialog", { name: "Заменить исходный пакет?" })
    .getByRole("button", { name: "Заменить", exact: true })
    .click()
  await expect(card.getByRole("alert")).toHaveText(
    "Карточка больше не соответствует текущему пакету. Пакет не изменён.",
  )
  await expect(replace).toBeDisabled()
  expect(calls).toEqual([{ method: "replace-original", input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true } }])
})

function questionInput() {
  return { questions: [{ header: "Stability", question: "Keep it stable?", options: [] }] }
}
