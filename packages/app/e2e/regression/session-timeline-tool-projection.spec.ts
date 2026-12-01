import { expect, test } from "@playwright/test"
import { timelinePresets } from "@opencode/session-ui/timeline/detail"
import { finalMessageID, finalPartID, setupPackageChanges } from "../utils/loginom-package-changes"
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
  const { card, calls, sessionID, version, copy, revision } = await setupPackageChanges(page)
  await expect(card.getByText("копия агента")).toBeVisible()
  const finalReply = page.getByText("Внёс изменения в копию пакета.", { exact: true })
  await expect(finalReply).toBeVisible()
  await expect
    .poll(async () =>
      finalReply.evaluate((reply) => {
        const result = document.querySelector('section[aria-label="Изменения пакета"]')

        return !!result && Boolean(reply.compareDocumentPosition(result) & Node.DOCUMENT_POSITION_FOLLOWING)
      }),
    )
    .toBe(true)
  await expect(card.getByRole("list", { name: "Счётчики изменений" }).getByRole("listitem")).toHaveText([
    "+1 добавлено",
    "~3 изменено",
    "−1 удалено",
  ])
  await expect(card.getByText("Сверка запуском: в копии 120 строк, как в исходном пакете.")).toBeVisible()
  const loginom = card.getByRole("button", { name: "Посмотреть в Loginom" })
  await expect(loginom).toBeVisible()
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
  const filter = nodes.getByRole("listitem").filter({ has: page.getByText("Фильтр по дате", { exact: true }) })
  await filter.getByText("Настройки и связи", { exact: true }).click()
  await expect(filter.getByRole("list", { name: "Изменения связей" }).getByRole("listitem")).toHaveText([
    "Вход · удалена связь ← «Импорт продаж»",
    "Вход · добавлена связь ← «Импорт продаж»",
  ])
  await loginom.click()
  await expect.poll(() => calls.slice()).toEqual([{ method: "open", input: { sessionID, path: copy } }])

  const save = card.getByRole("button", { name: "Сохранить новой версией" })
  await save.click()
  await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2.lgp")
  await page.reload()
  await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2.lgp")
  await card.getByRole("button", { name: "Открыть", exact: true }).click()
  await expect.poll(() => calls.at(-1)).toEqual({ method: "open", input: { sessionID, path: version } })
  await card.getByRole("button", { name: "Отменить сохранение" }).click()
  await expect(save).toBeEnabled()
  expect(calls).toEqual([
    { method: "open", input: { sessionID, path: copy } },
    { method: "save-version", input: { sessionID, revision } },
    { method: "open", input: { sessionID, path: version } },
    { method: "undo-save", input: { sessionID, path: version } },
  ])
  await card.getByRole("button", { name: "Отменить изменения" }).click()
  await expect(card.getByRole("status")).toHaveText("Изменения отменены.")
  await expect(save).toHaveCount(0)
  expect(calls.at(-1)).toEqual({ method: "discard", input: { sessionID, revision } })
})

test("confirms replacement on a narrow screen and restores the previous version", async ({ page }, testInfo) => {
  const { card, calls, sessionID, backup, schemaUrl, revision, copy } = await setupPackageChanges(page, {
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
    { method: "restore-previous", input: { sessionID, backupPath: backup } },
  ])
})

test("shows settings and connections published by a confirmed package save", async ({ page }, testInfo) => {
  const { card } = await setupPackageChanges(page, { review: "changes" })
  await page.setViewportSize({ width: 1280, height: 1080 })
  const disclosure = card.getByRole("button", { name: /^Изменённые узлы/ })
  await expect(card.getByRole("button", { name: "Сохранить новой версией" })).toBeVisible()
  await expect(card.getByRole("list", { name: "Изменённые узлы" })).toBeHidden()
  await disclosure.click()
  const nodes = card.getByRole("list", { name: "Изменённые узлы" })
  await expect(nodes.getByRole("listitem")).toHaveCount(5)

  const importer = nodes.getByRole("listitem").filter({ has: page.getByText("Импорт продаж", { exact: true }) })
  await expect(importer.getByText("изменены настройки")).toBeVisible()
  await importer.getByText("Настройки и связи", { exact: true }).click()
  const settings = importer.getByRole("table", { name: "Настройки и связи" })
  await expect(settings.getByRole("columnheader")).toHaveText(["Настройка или порт", "Было", "Стало"])
  await expect(settings.getByRole("row", { name: /^Разделитель столбцов / }).getByRole("cell")).toHaveText(
    ["точка с запятой (;)", "запятая (,)"],
    { useInnerText: true },
  )
  const file = settings.getByRole("row", { name: /^Имя файла\/URL / }).getByRole("cell")
  await expect(file).toHaveText("продажи.csv|https://example.test/sales.csv · не менялось")
  await expect(file).toHaveAttribute("colspan", "2")
  await importer.getByText("Настройки и связи", { exact: true }).click()

  const added = nodes.getByRole("listitem").filter({ has: page.getByText("Проверка пустых значений", { exact: true }) })
  await added.getByText("Настройки и связи", { exact: true }).click()
  await expect(added.getByText("Узел Loginom — Фильтр строк", { exact: true })).toBeVisible()
  await expect(added.getByRole("row", { name: /^Условие / }).getByRole("cell")).toHaveText(["—", "Цена не пустое"], {
    useInnerText: true,
  })
  await expect(added.getByRole("row", { name: /^Выход «Не соответствуют условию» / }).getByRole("cell")).toHaveText(
    ["—", "не подключён"],
    { useInnerText: true },
  )
  await added.getByText("Настройки и связи", { exact: true }).click()

  const removed = nodes.getByRole("listitem").filter({ has: page.getByText("Промежуточная выгрузка", { exact: true }) })
  await removed.getByText("Настройки и связи", { exact: true }).click()
  await expect(removed.getByRole("row", { name: /^Имя / }).getByRole("cell")).toHaveText(
    ["Промежуточная выгрузка", "—"],
    { useInnerText: true },
  )
  await removed.getByText("Настройки и связи", { exact: true }).click()

  const revenue = nodes.getByRole("listitem").filter({ has: page.getByText("Выручка по регионам", { exact: true }) })
  await expect(revenue.getByText("Изменён", { exact: true })).toBeVisible()
  await expect(revenue.getByText("изменены связи")).toBeVisible()
  await revenue.getByText("Настройки и связи", { exact: true }).click()
  await expect(revenue.getByRole("row", { name: /^Показатели / }).getByRole("cell")).toHaveText(
    "Выручка — сумма · не менялось",
  )
  await expect(revenue.getByRole("row", { name: /^Вход «Входной источник данных» / }).getByRole("cell")).toHaveText(
    ["← «Фильтр по дате»", "← «Проверка пустых значений»"],
    { useInnerText: true },
  )
  await importer.getByText("Настройки и связи", { exact: true }).click()
  await card.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath("settings-and-connections-1280.png"), animations: "disabled" })
})

test("stacks a setting name over its labelled values on a narrow screen", async ({ page }, testInfo) => {
  const { card } = await setupPackageChanges(page, { review: "changes", width: 390 })
  await page.setViewportSize({ width: 390, height: 1080 })
  await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
  const node = card.getByRole("listitem").filter({ has: page.getByText("Выручка по регионам", { exact: true }) })
  await node.getByText("Настройки и связи", { exact: true }).click()
  const row = node.getByRole("row", { name: /^Вход «Входной источник данных» / })
  await expect(row.getByText("Было:", { exact: true })).toBeVisible()
  await expect(row.getByText("Стало:", { exact: true })).toBeVisible()
  expect(
    await row.evaluate((element) => {
      const boxes = Array.from(element.children, (cell) => cell.getBoundingClientRect())
      const [label, before, after] = boxes

      return (
        !!label &&
        !!before &&
        !!after &&
        label.bottom <= before.top &&
        label.bottom <= after.top &&
        label.width > before.width &&
        label.width > after.width &&
        after.right <= window.innerWidth
      )
    }),
  ).toBe(true)
  await card.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath("settings-and-connections-390.png"), animations: "disabled" })
})

test("keeps the only changed setting in a large package and replaces from the version shown", async ({ page }) => {
  const { card, calls, sessionID, revision, version, savedFingerprint } = await setupPackageChanges(page, {
    review: "setting",
  })

  await expect(card.getByRole("list", { name: "Счётчики изменений" }).getByRole("listitem")).toHaveText([
    "+0 добавлено",
    "~1 изменено",
    "−0 удалено",
  ])
  await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
  await card.getByText("Настройки и связи", { exact: true }).click()
  await expect(card.getByRole("row", { name: /^Разделитель столбцов / }).getByRole("cell")).toHaveText(
    ["точка с запятой (;)", "запятая (,)"],
    { useInnerText: true },
  )
  await card.getByRole("button", { name: "Сохранить новой версией" }).click()
  await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2.lgp")
  await card.getByRole("button", { name: "Открыть", exact: true }).click()
  await card.getByRole("button", { name: "Заменить исходный…" }).click()
  await page
    .getByRole("dialog", { name: "Заменить исходный пакет?" })
    .getByRole("button", { name: "Заменить", exact: true })
    .click()
  await expect(card.getByRole("status")).toContainText("Исходный пакет заменён.")
  expect(calls).toEqual([
    { method: "save-version", input: { sessionID, revision } },
    { method: "open", input: { sessionID, path: version } },
    {
      method: "replace-original",
      input: { sessionID, sourcePath: version, fingerprint: savedFingerprint, confirmed: true },
    },
  ])
})

test("shows a change to the hidden part of the import URL without displaying it", async ({ page }) => {
  const { card } = await setupPackageChanges(page, { review: "hidden" })
  await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
  await card.getByText("Настройки и связи", { exact: true }).click()
  await expect(card.getByRole("row", { name: /^Имя файла\/URL / }).getByRole("cell")).toHaveText(
    [
      "продажи.csv|https://example.test/sales.csv",
      "продажи.csv|https://example.test/sales.csv · скрытая часть изменена",
    ],
    { useInnerText: true },
  )
  await expect(card).not.toContainText(/stub(?:Query|Changed|Fragment)/)
})

for (const width of [1280, 390]) {
  test(`compares the separator after 320 other edits (${width}px)`, async ({ page }, testInfo) => {
    const { card } = await setupPackageChanges(page, { review: "large-setting", width })
    await card.getByRole("button", { name: "Изменённые узлы (321)", exact: true }).click()
    const imported = card.getByRole("listitem").filter({ has: page.getByText("Импорт продаж", { exact: true }) })
    await imported.getByText("Настройки и связи", { exact: true }).click()
    const row = imported.getByRole("row", { name: /^Разделитель столбцов / })
    await expect(row.getByRole("cell")).toHaveText(
      width === 390 ? ["Было: точка с запятой (;)", "Стало: запятая (,)"] : ["точка с запятой (;)", "запятая (,)"],
      { useInnerText: true },
    )
    await row.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath(`large-separator-${width}.png`), animations: "disabled" })
  })
}

test("explains when a changed setting itself exceeds the snapshot budget", async ({ page }) => {
  const { card } = await setupPackageChanges(page, { review: "oversize-setting" })
  await card.getByRole("button", { name: "Изменённые узлы (1)", exact: true }).click()
  await card.getByText("Настройки и связи", { exact: true }).click()
  await expect(card.getByText("Изменённые значения настроек недоступны.", { exact: true })).toBeVisible()
  await expect(card.getByRole("table", { name: "Настройки и связи" })).toHaveCount(0)
})

for (const { review, width } of [
  { review: "replaced-import", width: 1280 },
  { review: "large-replaced-import", width: 1280 },
  { review: "large-replaced-import", width: 390 },
] as const) {
  test(`compares settings of an added and a removed import (${review}, ${width}px)`, async ({ page }, testInfo) => {
    const { card } = await setupPackageChanges(page, { review, width })
    await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
    for (const [name, before, after] of [
      ["Новый импорт CSV", "—", "запятая (,)"],
      ["Прежний импорт CSV", "точка с запятой (;)", "—"],
    ]) {
      const imported = card.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) })
      await imported.getByText("Настройки и связи", { exact: true }).click()
      const row = imported.getByRole("row", { name: /^Разделитель столбцов / })
      await expect(row.getByRole("cell")).toHaveText(
        width === 390 ? [`Было: ${before}`, `Стало: ${after}`] : [before, after], { useInnerText: true },
      )
      if (review === "large-replaced-import") {
        await row.scrollIntoViewIfNeeded()
        await page.screenshot({ path: testInfo.outputPath(`replaced-import-${before === "—" ? "added" : "removed"}-${width}.png`), animations: "disabled" })
      }
    }
  })
}

test("explains when added and removed import settings exceed the snapshot budget", async ({ page }) => {
  const { card } = await setupPackageChanges(page, { review: "oversize-replaced-import" })
  await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
  await card.getByText("Настройки и связи", { exact: true }).nth(0).click()
  await card.getByText("Настройки и связи", { exact: true }).nth(1).click()
  const notes = card.getByText("Изменённые значения настроек недоступны.", { exact: true })
  await expect(notes).toHaveCount(2)
  await expect(notes.nth(0)).toBeVisible()
  await expect(notes.nth(1)).toBeVisible()
})

for (const { review, width } of [
  { review: "ports", width: 1280 },
  { review: "large-ports", width: 1280 },
  { review: "large-ports", width: 390 },
] as const) {
  test(`names both outputs in the input comparison (${review}, ${width}px)`, async ({ page }, testInfo) => {
    const { card } = await setupPackageChanges(page, { review, width })
    await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
    const revenue = card.getByRole("listitem").filter({ has: page.getByText("Выручка по регионам", { exact: true }) })
    await revenue.getByText("Настройки и связи", { exact: true }).click()
    const compared = revenue.getByRole("row", { name: /^Вход «Входной источник данных» / })
    const before = "← «Фильтр по дате» · «Соответствуют условию»"
    const after = "← «Фильтр по дате» · «Не соответствуют условию»"
    await expect(compared.getByRole("cell")).toHaveText(
      width === 390 ? [`Было: ${before}`, `Стало: ${after}`] : [before, after], { useInnerText: true },
    )
    if (review === "large-ports") {
      await compared.scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath(`large-rewire-${width}.png`), animations: "disabled" })
    }
  })
}

test("shows both filter bounds when the upper bound changes in a saved LGP", async ({ page }) => {
  const { card } = await setupPackageChanges(page, { review: "range" })
  await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
  const filter = card.getByRole("listitem").filter({ hasText: "Полностью наблюдаемые периоды" })
  await filter.getByText("Настройки и связи", { exact: true }).click()
  await expect(filter.getByRole("row", { name: /^Условие / }).getByRole("cell")).toHaveText(
    ["observed равно 1 И age_month между 0 и 2", "observed равно 1 И age_month между 0 и 3"],
    { useInnerText: true },
  )
})

test("shows the Loginom name for a Union node in a saved LGP", async ({ page }) => {
  const { card } = await setupPackageChanges(page, { review: "union" })
  await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
  const union = card.getByRole("listitem").filter({ hasText: "Товарные строки" })
  await union.getByText("Настройки и связи", { exact: true }).click()
  await expect(union.getByText("Узел Loginom — Объединение", { exact: true })).toBeVisible()
})

test("shows that redacted filter values changed", async ({ page }) => {
  const { card } = await setupPackageChanges(page, { review: "credentials" })
  await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
  await card.getByText("Настройки и связи", { exact: true }).click()
  const condition = card.getByRole("row", { name: /^Условие / })
  await expect(condition.getByRole("cell")).toHaveCount(2)
  await expect(condition.getByRole("cell").nth(0)).toContainText("Authorization равно [redacted]")
  await expect(condition.getByRole("cell").nth(1)).toContainText("скрытая часть изменена")
  await expect(condition).not.toContainText(/sample(?:Authorization|Password|Access|Russian|Lower|Upper)/)
})

test("shows an added link as an event when both snapshots exceed the budget", async ({ page }) => {
  const { card } = await setupPackageChanges(page, { review: "fanout" })
  await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
  const source = card.getByRole("listitem").filter({ has: page.getByText("Импорт продаж", { exact: true }) })
  await source.getByText("Настройки и связи", { exact: true }).click()
  await expect(source.getByRole("list", { name: "Изменения связей" }).getByRole("listitem"))
    .toHaveText(["Выход «Выходной набор данных» · добавлена связь → «Проверка пустых значений» · «Входной источник данных»"])
  await expect(source.getByRole("table")).toHaveCount(0)
})

test("a snapshot pair without a confirmed change offers no package actions", async ({ page }) => {
  const { card, calls } = await setupPackageChanges(page, { review: "snapshot-only" })
  await expect(page.getByText("Внёс изменения в копию пакета.")).toBeVisible()
  await expect(card).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Заменить исходный…" })).toHaveCount(0)
  expect(calls).toEqual([])
})

for (const reload of [false, true]) {
  test(`checks an interrupted save ${reload ? "after reloading" : "in the current card"} and opens the confirmed version`, async ({ page }) => {
    const { card, calls, copy, revision, sessionID, statusReads, version } =
      await setupPackageChanges(page, { interrupted: "saved" })
    await card.getByRole("button", { name: "Сохранить новой версией" }).click()
    await expect(card.getByRole("alert")).toContainText("Не удалось подтвердить результат")
    if (reload) await page.reload()
    await expect(card.getByRole("status")).toHaveText("Подтверждение сохранения прервалось.")
    await card.getByRole("button", { name: "Проверить сохранение" }).click()
    await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2.lgp")
    await expect(card.getByRole("button", { name: "Отменить сохранение" })).toBeEnabled()
    await card.getByRole("button", { name: "Открыть", exact: true }).click()
    await expect.poll(() => calls).toEqual([
      { method: "save-version", input: { sessionID, revision } },
      { method: "check-save", input: { sessionID, revision, copyPath: copy } },
      { method: "open", input: { sessionID, path: version } },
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
    const { card, calls, revision, sessionID, statusReads, version } = await setupPackageChanges(page, {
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
      { method: "undo-save", input: { sessionID, path: version } },
      { method: "undo-save", input: { sessionID, path: version } },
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
  const { card, calls, copy, revision, sessionID } = await setupPackageChanges(page, { truncated: true })
  await expect(card.getByRole("list", { name: "Счётчики изменений" })).toContainText("~148 изменено")
  await card.getByRole("button", { name: "Изменённые узлы (150)", exact: true }).click()
  await expect(card.getByRole("list", { name: "Изменённые узлы" }).getByRole("listitem")).toHaveCount(5)
  await expect(card.getByText("Показана часть деталей. Счётчики учитывают все изменения.")).toBeVisible()
  await expect(card.getByRole("button", { name: "Отменить изменения" })).toBeEnabled()
  await card.getByRole("button", { name: "Посмотреть в Loginom" }).click()
  await card.getByRole("button", { name: "Сохранить новой версией" }).click()
  await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2.lgp")
  expect(calls).toEqual([
    { method: "open", input: { sessionID, path: copy } },
    { method: "save-version", input: { sessionID, revision } },
  ])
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
  expect(calls).toEqual([
    { method: "replace-original", input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true } },
  ])
})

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
  expect(calls).toEqual([
    { method: "replace-original", input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true } },
  ])
})

function questionInput() {
  return { questions: [{ header: "Stability", question: "Keep it stable?", options: [] }] }
}
