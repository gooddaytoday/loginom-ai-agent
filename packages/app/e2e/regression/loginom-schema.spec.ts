import { expect, test, type Page } from "@playwright/test"
import { openConversationDiagram, openLoginomSchemaConversation, packageFinding } from "../utils/loginom-schema"
import { holdRoute, sessionHref } from "../utils/app"
import { packageChangesState, setupPackageChanges } from "../utils/loginom-package-changes"

/** In a narrow window the diagram covers the chat; in a wide one it stands beside it and closes with its button. */
async function closeDiagram(page: Page, width: number) {
  // Below 768 px the diagram is a dialog over the chat, closed by Escape.
  if (width < 768) await page.keyboard.press("Escape")
  else await page.getByRole("complementary").getByRole("button", { name: "Закрыть вкладку" }).click()
  await expect(page.getByRole("region", { name: "Схема пакета", exact: true })).toBeHidden()
}

/** The whole diagram is shrunk to the panel; its row counts show at reading size. */
async function enlargeDiagram(page: Page) {
  await page.getByRole("button", { name: "Крупнее", exact: true }).click()
}

for (const width of [1280, 390]) {
  test(`a finding opens the saved Loginom diagram and returns to the conversation at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    const conversation = await openLoginomSchemaConversation(page, "saved")
    await page.getByRole("button", { name: "Показать на схеме" }).click()
    await expect(page.getByText("Сохранённый файл")).toBeVisible()
    // Geometry and text sizes are read at reading size; the panel opens with the whole diagram shrunk.
    await enlargeDiagram(page)
    const graph = page.getByRole("region", { name: "Схема пакета", exact: true })
    const filter = graph.getByRole("button", { name: "Фильтр продаж" })
    const group = graph.getByRole("button", { name: "Итоги по регионам" })
    const csv = graph.getByRole("button", { name: "CSV продаж" })
    const unpositioned = graph.getByRole("button", { name: "Без координат" })
    await expect(filter).toHaveAttribute("aria-pressed", "true")
    const status = filter.getByText("Замечание", { exact: true })
    await expect(status).toBeVisible()
    expect(await status.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(12)
    await expect(group.getByText("Замечание", { exact: true })).toBeVisible()
    await expect(page.locator(".loginom-schema-beside").getByText(packageFinding, { exact: false })).toBeVisible()
    await expect(page.getByText("Выручка > 0", { exact: true })).toBeVisible()
    await expect(page.getByText("← «CSV продаж»", { exact: true })).toBeVisible()
    await expect(page.getByText("→ «Итоги по регионам»", { exact: true })).toBeVisible()
    await expect(page.getByText("Выход «Не соответствуют условию»").locator("..")).toContainText("не подключён")
    await expect(graph.locator('[data-slot="diagram-links"] path')).toHaveCount(3)
    const coordinates = await Promise.all([csv, filter, group, unpositioned].map((node) => node.boundingBox()))
    const [csvBox, filterBox, groupBox, fallbackBox] = coordinates
    // The panel arranges the nodes to its width: the flow still reads forward and no card covers another.
    expect(filterBox!.x).toBeGreaterThan(csvBox!.x)
    const boxes = [csvBox!, filterBox!, groupBox!, fallbackBox!]

    for (const [index, box] of boxes.entries())
      for (const other of boxes.slice(index + 1))
        expect(
          box.x + box.width <= other.x ||
            other.x + other.width <= box.x ||
            box.y + box.height <= other.y ||
            other.y + other.height <= box.y,
        ).toBe(true)

    if (width === 390) {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    }

    await page.screenshot({ path: testInfo.outputPath(`loginom-schema-${width}.png`) })

    await csv.click()
    await expect(page.getByRole("heading", { name: "CSV продаж" })).toBeVisible()
    await expect(page.getByText("Имя файла/URL", { exact: true })).toBeVisible()
    await expect(page.getByText("sales.csv", { exact: true })).toBeVisible()
    await expect(page.getByText("Вход «Подключение»", { exact: true })).toHaveCount(0)
    await expect(page.getByText("Вход «Управляющие переменные»", { exact: true })).toHaveCount(0)
    await expect(page.getByText("Разделитель столбцов", { exact: true }).locator("..")).toContainText(";")
    await group.click()
    await expect(page.getByText("Группа", { exact: true }).locator("..")).toContainText("Регион")
    await expect(page.getByText("Показатели", { exact: true }).locator("..")).toContainText(
      "Выручка · Сумма, Минимум, Максимум, Среднее",
    )
    await expect(filter.getByText("Замечание", { exact: true })).toBeVisible()
    await graph.getByRole("button", { name: "Контроль качества" }).click()
    await page.getByRole("button", { name: "Войти в подмодель" }).click()
    await expect(page.getByText("Продажи.lgp › Контроль качества", { exact: true })).toBeVisible()
    await expect(page.getByText("Вход подмодели", { exact: true })).toBeVisible()
    await expect(page.getByText("Выход подмодели", { exact: true })).toBeVisible()
    await page.getByRole("button", { name: "Внутренняя проверка" }).click()
    await expect(page.getByText("← «Вход подмодели»", { exact: true })).toBeVisible()
    await page.getByRole("button", { name: "Выйти из подмодели" }).click()
    await expect(graph.getByRole("button", { name: "Контроль качества" })).toHaveAttribute("aria-pressed", "true")

    await closeDiagram(page, width)
    await expect(page).toHaveURL(sessionHref(conversation.session.id))
    await expect(page.getByRole("button", { name: "Показать на схеме" })).toBeVisible()

    await openConversationDiagram(page)

    await expect(filter).toHaveAttribute("aria-pressed", "false")
    await expect(graph.getByText("Замечание", { exact: true })).toHaveCount(0)
    await unpositioned.click()
    await expect(page.getByRole("heading", { name: "Без координат" })).toBeVisible()
    await expect(page.getByText("Имя файла/URL", { exact: true })).toHaveCount(0)
    await expect(page.getByText("Разделитель столбцов", { exact: true })).toHaveCount(0)
  })
}

test.describe("dense Loginom links", () => {
  test.use({ hasTouch: true, timezoneId: "UTC" })

  test("keeps a row count reachable by hover and touch across a 20px gap", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openLoginomSchemaConversation(page, "tight")
    await openConversationDiagram(page)
    await enlargeDiagram(page)
    const diagram = page.getByRole("region", { name: "Схема пакета", exact: true })
    const count = diagram.getByRole("button", { name: "Число строк на связи Источник А → Приёмник А: 12 345" })
    await expect(count).toHaveText("Источник А → Приёмник А · …")
    const tooltip = page.getByRole("tooltip")
    await count.hover()
    await expect(tooltip).toHaveText("Число строк на связи Источник А → Приёмник А: 12 345 · запуск в 14:05")
    await diagram.getByRole("button", { name: "Источник А", exact: true }).hover()
    await expect(tooltip).toBeHidden()
    await count.tap()
    await expect(tooltip).toHaveText("Число строк на связи Источник А → Приёмник А: 12 345 · запуск в 14:05")
    await page.screenshot({ path: testInfo.outputPath("loginom-tight-link-390.png"), animations: "disabled" })
    await diagram.getByRole("button", { name: "Источник А", exact: true }).tap()
    await expect(diagram.getByRole("button", { name: "Источник А", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
  })

  for (const width of [1440, 390]) {
    test(`keeps row counts off the crossing and names each link at ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 900 })
      await openLoginomSchemaConversation(page, "crossing")
      await openConversationDiagram(page)
      await enlargeDiagram(page)
      const diagram = page.getByRole("region", { name: "Схема пакета", exact: true })
      const firstLabel = "Число строк на связи Источник А → Приёмник А: 12 345"
      const secondLabel = "Число строк на связи Источник Б → Приёмник Б: 98 765"
      const first = diagram.getByRole("button", { name: firstLabel })
      const second = diagram.getByRole("button", { name: secondLabel })
      await expect(first).toHaveText("…")
      await expect(second).toHaveText("…")
      const firstBox = await first.boundingBox()
      const secondBox = await second.boundingBox()

      if (!firstBox || !secondBox) throw new Error("Expected two visible counts")
      expect(
        firstBox.x + firstBox.width <= secondBox.x ||
          secondBox.x + secondBox.width <= firstBox.x ||
          firstBox.y + firstBox.height <= secondBox.y ||
          secondBox.y + secondBox.height <= firstBox.y,
      ).toBe(true)
      const paths = diagram.locator('[data-slot="diagram-links"] path')
      await expect(paths).toHaveCount(2)

      const [crossing] = await paths.evaluateAll((elements) =>
        elements.flatMap((element) => {
          if (!(element instanceof SVGPathElement)) return []
          const matrix = element.getScreenCTM()

          if (!matrix) return []
          const point = element.getPointAtLength(element.getTotalLength() / 2).matrixTransform(matrix)

          return [{ x: point.x, y: point.y }]
        }),
      )

      if (!crossing) throw new Error("Expected the visible crossing point")

      for (const box of [firstBox, secondBox]) {
        expect(
          crossing.x < box.x ||
            crossing.x > box.x + box.width ||
            crossing.y < box.y ||
            crossing.y > box.y + box.height,
        ).toBe(true)
      }

      const firstTip = page.getByRole("tooltip", { name: `${firstLabel} · запуск в 14:05` })
      const secondTip = page.getByRole("tooltip", { name: `${secondLabel} · запуск в 14:06` })
      await first.hover()
      await expect(firstTip).toBeVisible()
      await second.hover()
      await expect(firstTip).toBeHidden()
      await expect(secondTip).toBeInViewport({ ratio: 1 })
      await page.screenshot({ path: testInfo.outputPath(`loginom-crossing-links-${width}.png`), animations: "disabled" })
    })
  }
})

for (const width of [1280, 390]) {
  test.describe(`Loginom link counts at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: width === 390, timezoneId: "UTC" })

    test("shows confirmed single digits on spacious links", async ({ page }, testInfo) => {
      await openLoginomSchemaConversation(page, "single-digits")
      await openConversationDiagram(page)
      await enlargeDiagram(page)
      const diagram = page.getByRole("region", { name: "Схема пакета", exact: true })
      const zero = diagram.getByRole("button", { name: "Число строк на связи Источник А → Приёмник А: 0" })
      const nine = diagram.getByRole("button", { name: "Число строк на связи Источник Б → Приёмник Б: 9" })
      await expect(zero).toHaveText("0")
      await expect(nine).toHaveText("9")
      await expect(zero).toBeInViewport()
      await expect(nine).toBeInViewport()
      await page.screenshot({ path: testInfo.outputPath(`loginom-single-digits-${width}.png`), animations: "disabled" })
    })

    test("shows timed table counts and hides untimed and variable counts", async ({ page }, testInfo) => {
      await openLoginomSchemaConversation(page, "row-counts")

      await openConversationDiagram(page)
      await enlargeDiagram(page)

      const diagram = page.getByRole("region", { name: "Схема пакета", exact: true })
      const count = diagram.getByRole("button", { name: "Число строк на связи CSV продаж → Фильтр продаж: 12 345" })
      await expect(count).toHaveText(width === 390 ? "…" : "12 345")
      await expect(diagram.getByRole("button", { name: /^Число строк на связи/ })).toHaveCount(1)
      await expect(diagram.getByRole("button", { name: "Параметры", exact: true })).toBeVisible()

      if (width === 390) {
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
        await expect(diagram.getByText("12 345", { exact: true })).toHaveCount(0)
        const source = await diagram.getByRole("button", { name: "CSV продаж", exact: true }).boundingBox()
        const target = await diagram.getByRole("button", { name: "Фильтр продаж", exact: true }).boundingBox()
        const marker = await count.boundingBox()

        if (!source || !target || !marker) throw new Error("Expected both nodes and the link marker in the diagram")
        expect(marker.x).toBeGreaterThanOrEqual(source.x + source.width)
        expect(marker.x + marker.width).toBeLessThanOrEqual(target.x)
        await count.tap()
      } else {
        await count.hover()
      }

      const tooltip = page.getByRole("tooltip", { name: /запуск в 14:05/ })
      await expect(tooltip).toHaveText("Число строк на связи CSV продаж → Фильтр продаж: 12 345 · запуск в 14:05")
      await page.screenshot({ path: testInfo.outputPath(`loginom-link-counts-${width}.png`), animations: "disabled" })
      await diagram.getByRole("button", { name: "Итоги по регионам", exact: true }).click()
      await expect(page.getByText("← «Фильтр продаж»", { exact: true })).toBeVisible()
    })
  })
}

test("the Loginom window snapshot shows only the active workflow", async ({ page }) => {
  await openLoginomSchemaConversation(page, "window")
  await openConversationDiagram(page)
  // The panel leaves out the source and a path that says nothing at the top of a scenario.
  await expect(page.getByRole("region", { name: "Схема пакета", exact: true })).toBeVisible()
  await expect(page.getByText("Из окна Loginom", { exact: true })).toHaveCount(0)
  await page.getByRole("button", { name: "Контроль качества" }).click()
  await expect(page.getByText("Содержимое видно после сохранения пакета", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Войти в подмодель" })).toHaveCount(0)
})

test("closing the diagram keeps the finding's action, which reopens on the same node", async ({ page }) => {
  await openLoginomSchemaConversation(page, "saved")
  const finding = page.getByRole("button", { name: "Показать на схеме" })
  const filter = page.getByRole("region", { name: "Схема пакета" }).getByRole("button", { name: "Фильтр продаж" })

  await finding.click()
  await expect(filter).toHaveAttribute("aria-pressed", "true")
  await closeDiagram(page, page.viewportSize()!.width)
  await finding.click()
  await expect(filter).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByText("Замечание агента:", { exact: true })).toBeVisible()
})

test("keyboard selection keeps the Loginom diagram scroll position and focus", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 500 })
  await openLoginomSchemaConversation(page, "saved")
  await openConversationDiagram(page)
  await enlargeDiagram(page)
  const node = page.getByRole("region", { name: "Схема пакета" }).getByRole("button", { name: "Без координат" })

  // The dialog scrolls up and down, whichever element inside it does the scrolling.
  const viewport = () =>
    node.evaluate((element) => {
      const tops: number[] = []

      for (let parent = element.parentElement; parent; parent = parent.parentElement) tops.push(parent.scrollTop)

      return { tops, focus: document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName }
    })

  // The first choice may scroll its details into view; with them on screen, choosing again must not move anything.
  const first = page.getByRole("region", { name: "Схема пакета" }).getByRole("button", { name: "CSV продаж" })
  await first.press("Enter")
  await expect(page.getByRole("heading", { name: "CSV продаж" })).toBeInViewport()
  await node.focus()
  await expect(node).toBeFocused()
  const before = await viewport()

  expect(Math.max(...before.tops)).toBeGreaterThan(0)
  await node.press("Enter")
  await expect(node).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByRole("heading", { name: "Без координат" })).toBeVisible()
  await expect.poll(viewport).toEqual(before)
  await expect(node).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath("loginom-schema-keyboard-390.png") })
})

test("selecting a node on a short phone brings its details into view", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 560 })
  await openLoginomSchemaConversation(page, "saved")
  await page.getByRole("button", { name: "Показать на схеме" }).click()
  const initialDetails = page.getByRole("heading", { name: "Фильтр продаж" })
  await expect(initialDetails).toBeVisible()
  const graph = page.getByRole("region", { name: "Схема пакета", exact: true })

  await graph.getByRole("button", { name: "CSV продаж" }).click()
  await expect(page.getByRole("heading", { name: "CSV продаж" })).toBeInViewport({ ratio: 1 })
  await expect(page.getByText("Имя файла/URL", { exact: true })).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: testInfo.outputPath("loginom-schema-390-inspector.png") })
})

const packageJournal = /\/loginom\.package-copy\/status(?:\?|$)/

for (const newTimeline of [false, true]) {
  for (const width of [1440, 390]) {
    const viewport = `${newTimeline ? "new" : "original"} timeline at ${width}px`

    test(`focus after actions: Escape dismisses a comparison link tooltip before leaving in the ${viewport}`, async ({
      page,
    }, testInfo) => {
      const { card, sessionID } = await setupPackageChanges(page, {
        review: "changes",
        schemaLinkCounts: true,
        width,
        newTimeline,
      })

      const opener = card.getByRole("button", { name: "Посмотреть на схеме", exact: true })
      await opener.press("Enter")
      const heading = page.getByRole("heading", { name: "Изменения в «Продажи.lgp»", exact: true })
      const graph = page.getByRole("region", { name: "Схема пакета с изменениями" })
      const count = graph.getByRole("button", { name: /^Число строк на связи Импорт продаж → Фильтр по дате:/ })
      const tooltip = page.getByRole("tooltip", { name: /^Число строк на связи Импорт продаж → Фильтр по дате:/ })

      await count.click()
      await expect(tooltip).toBeVisible()
      await expect(count).toBeFocused()
      await page.keyboard.press("Escape")
      await expect(heading).toBeVisible()
      await expect(tooltip).toBeHidden()
      await expect(count).toBeFocused()

      await page.screenshot({ path: testInfo.outputPath(`comparison-link-escape-${width}.png`), animations: "disabled" })

      const mode = page.getByRole("button", { name: "С изменениями", exact: true })
      await mode.focus()
      await mode.hover()
      await count.hover()
      await expect(tooltip).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(heading).toBeVisible()
      await expect(tooltip).toBeHidden()
      await expect(mode).toBeFocused()

      await page.keyboard.press("Escape")
      await expect(page).toHaveURL(sessionHref(sessionID))
      await expect(opener).toBeFocused()
    })

    test(`focus after actions: enters the named comparison and returns to its opener in the ${viewport}`, async ({
      page,
    }, testInfo) => {
      const { card, sessionID } = await setupPackageChanges(page, { review: "changes", width, newTimeline })
      const opener = card.getByRole("button", { name: "Посмотреть на схеме", exact: true })
      await opener.press("Enter")
      const comparison = page.getByRole("main", { name: "Изменения в «Продажи.lgp»", exact: true })
      await expect(comparison).toBeFocused()
      await expect(page.getByRole("region", { name: "Схема пакета с изменениями" })).toBeVisible()
      await expect(card).toHaveAttribute("aria-busy", "false")
      const journal = await holdRoute(page, packageJournal)

      try {
        await page.keyboard.press("Escape")
        await expect(page).toHaveURL(sessionHref(sessionID))
        await journal.arrived
        await expect(card).toHaveAttribute("aria-busy", "true")
        await expect(page.getByRole("textbox", { name: "Промпт", exact: true })).toBeFocused()
        journal.release()
        await expect(opener).toBeFocused()
        await page.screenshot({ path: testInfo.outputPath(`comparison-focus-${width}.png`), animations: "disabled" })
      } finally {
        journal.release()
      }
    })

    for (const userMovesFocus of [false, true]) {
      const expected = userMovesFocus ? "keeps the user's new focus" : "restores the comparison opener"

      test(`focus after actions: ${expected} after overlapping journal requests in the ${viewport}`, async ({ page }) => {
        const { card, sessionID } = await setupPackageChanges(page, { review: "changes", width, newTimeline })
        const opener = card.getByRole("button", { name: "Посмотреть на схеме", exact: true })
        const prompt = page.getByRole("textbox", { name: "Промпт", exact: true })
        const details = card.getByRole("button", { name: /^Изменённые узлы/ })
        await opener.press("Enter")
        await expect(page.getByRole("main", { name: "Изменения в «Продажи.lgp»", exact: true })).toBeFocused()
        await expect(card).toHaveAttribute("aria-busy", "false")
        const initial = await holdRoute(page, packageJournal)

        try {
          await page.keyboard.press("Escape")
          await expect(page).toHaveURL(sessionHref(sessionID))
          const initialRequest = await initial.arrived
          await expect(prompt).toBeFocused()
          const background = await holdRoute(page, packageJournal)

          try {
            await page.evaluate(() => window.dispatchEvent(new Event("focus")))
            const backgroundRequest = await background.arrived
            const initialReply = page.waitForResponse((response) => response.request() === initialRequest)
            initial.release()
            expect((await initialReply).status()).toBe(200)
            // The first successful receipt may render the opener while the newer read is pending.
            await expect(card).toHaveAttribute("data-loginom-initial-journal", "fresh")
            await expect(card).toHaveAttribute("aria-busy", "true")
            await expect(opener).toBeEnabled()
            await expect(prompt).toBeFocused()

            if (userMovesFocus) {
              await details.click()
              await expect(details).toBeFocused()
            }

            const backgroundReply = page.waitForResponse((response) => response.request() === backgroundRequest)
            background.release()
            expect((await backgroundReply).status()).toBe(200)
            await expect(opener).toBeEnabled()
            await expect(userMovesFocus ? details : opener).toBeFocused()
          } finally {
            background.release()
          }
        } finally {
          initial.release()
        }
      })
    }

    test(`focus after actions: keeps the prompt focused after a failed comparison return in the ${viewport}`, async ({
      page,
    }, testInfo) => {
      const { card, sessionID, failNextStatus } = await setupPackageChanges(page, { review: "changes", width, newTimeline })
      const opener = card.getByRole("button", { name: "Посмотреть на схеме", exact: true })
      await opener.press("Enter")
      await expect(page.getByRole("main", { name: "Изменения в «Продажи.lgp»", exact: true })).toBeFocused()
      await expect(card).toHaveAttribute("aria-busy", "false")
      await failNextStatus()

      await page.keyboard.press("Escape")
      await expect(page).toHaveURL(sessionHref(sessionID))
      const retry = card.getByRole("button", { name: "Повторить проверку", exact: true })
      const prompt = page.getByRole("textbox", { name: "Промпт", exact: true })
      await expect(retry).toBeVisible()
      await expect(prompt).toBeFocused()

      const refresh = await holdRoute(page, packageJournal)

      try {
        await page.evaluate(() => window.dispatchEvent(new Event("focus")))
        await refresh.arrived
        refresh.release()
        await expect(opener).toBeVisible()
        await expect(card).toHaveAttribute("aria-busy", "false")
        await expect(prompt).toBeFocused()
        await page.screenshot({ path: testInfo.outputPath(`comparison-recheck-focus-${width}.png`), animations: "disabled" })
      } finally {
        refresh.release()
      }
    })
  }
}

test("focus after actions: waits for the initial comparison check before restoring focus", async ({ page }) => {
  const { card, sessionID } = await setupPackageChanges(page, { review: "changes", width: 1440 })
  const opener = card.getByRole("button", { name: "Посмотреть на схеме", exact: true })
  const prompt = page.getByRole("textbox", { name: "Промпт", exact: true })
  await opener.press("Enter")
  await expect(page.getByRole("main", { name: "Изменения в «Продажи.lgp»", exact: true })).toBeFocused()
  await expect(card).toHaveAttribute("aria-busy", "false")

  const initial = Promise.withResolvers<void>()
  const initialStarted = Promise.withResolvers<void>()
  await page.route(packageJournal, async (route) => {
    initialStarted.resolve()
    await initial.promise
    await route.fulfill({ status: 503, json: { message: "Initial journal failure" } })
  }, { times: 1 })

  try {
    await page.keyboard.press("Escape")
    await expect(page).toHaveURL(sessionHref(sessionID))
    await initialStarted.promise
    await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    await expect(opener).toBeVisible()
    await expect(prompt).toBeFocused()

    const failure = page.waitForResponse((response) => packageJournal.test(response.url()) && response.status() === 503)
    initial.resolve()
    await failure
    await expect(prompt).toBeFocused()
  } finally {
    initial.resolve()
  }
})

for (const width of [1440, 390]) {
  test(`opens both diagram modes from a published Save review at ${width}px`, async ({ page }, testInfo) => {
    const { card, calls, sessionID, version, revision, savedRecordID, statusReads } = await setupPackageChanges(page, {
      review: "changes",
      schemaLinkCounts: true,
      width,
    })

    await page.setViewportSize({ width, height: 1080 })
    const recorded = "Настройки и связи"
    const group = "Выручка по регионам"
    const input = /^Вход «Входной источник данных» /
    const secrets = /demoUser|examplePass|stubQuery|stubFragment/
    const disclosure = card.getByRole("button", { name: /^Изменённые узлы/ })
    const verify = card.getByRole("region", { name: "Проверено приложением" })
    await expect(verify.getByText("На выходе «Соответствуют условию»: 120 строк в исходнике, 108 в копии.")).toBeVisible()
    await expect(disclosure).toHaveAttribute("aria-expanded", "false")
    await card.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath(`d4a-card-collapsed-${width}.png`), animations: "disabled" })
    await disclosure.click()
    const row = card.getByRole("listitem").filter({ has: page.getByText(group, { exact: true }) })
    await row.getByText(recorded, { exact: true }).click()

    const beforeAfter = width === 390
      ? ["Было: ← «Фильтр по дате»", "Стало: ← «Проверка пустых значений»"]
      : ["← «Фильтр по дате»", "← «Проверка пустых значений»"]

    await expect(row.getByRole("row", { name: input }).getByRole("cell")).toHaveText(beforeAfter, { useInnerText: true })
    await card.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath(`d4a-card-expanded-${width}.png`), animations: "disabled" })
    await card.getByRole("button", { name: "Посмотреть на схеме" }).click()

    const schema = page.getByRole("main").filter({ has: page.getByRole("heading", { name: "Изменения в «Продажи.lgp»" }) })
    const changed = schema.getByRole("region", { name: "Схема пакета с изменениями" })
    const prior = schema.getByRole("region", { name: "Схема пакета до изменений" })
    const withChanges = schema.getByRole("button", { name: "С изменениями" })
    const asBefore = schema.getByRole("button", { name: "Как было" })
    const added = "Проверка пустых значений"
    const removed = "Промежуточная выгрузка"
    await expect(withChanges).toHaveAttribute("aria-pressed", "true")
    await expect(changed.getByRole("button", { name: added })).toHaveAccessibleDescription("Новый")
    await expect(changed.getByRole("button", { name: group })).toHaveAccessibleDescription("Изменён")
    await expect(changed.getByRole("button", { name: /^Число строк на связи/ })).toHaveCount(1)
    await expect(changed.getByRole("button", { name: "Число строк на связи Импорт продаж → Фильтр по дате: 0" })).toBeVisible()
    await expect(changed.getByRole("button", { name: removed })).toHaveAccessibleDescription("Удалён")
    await changed.getByRole("button", { name: group }).click()
    const table = schema.getByRole("table", { name: recorded })
    await expect(table.getByRole("row", { name: input }).getByRole("cell")).toHaveText(beforeAfter, { useInnerText: true })
    await page.screenshot({ path: testInfo.outputPath(`d4a-schema-${width}.png`), animations: "disabled" })

    await asBefore.click()
    await expect(asBefore).toHaveAttribute("aria-pressed", "true")
    await expect(prior.getByRole("button", { name: group })).toHaveAttribute("aria-pressed", "true")
    await expect(prior.getByRole("button", { name: added })).toHaveCount(0)
    await expect(prior.getByRole("button", { name: removed })).toBeVisible()
    await expect(prior.getByRole("button", { name: /^Число строк на связи/ })).toHaveCount(0)
    await prior.getByRole("button", { name: "Импорт продаж" }).click()
    await expect(schema.getByText("продажи.csv|https://example.test/sales.csv", { exact: true })).toBeVisible()
    await expect(page.getByText(secrets)).toHaveCount(0)

    await schema.getByRole("button", { name: "Сохранить новой версией" }).click()
    await expect(schema.getByRole("region", { name: "Изменения пакета" }).getByRole("status")).toHaveAttribute("title", version)
    await expect(withChanges).toHaveAttribute("aria-pressed", "true")
    await expect(changed.getByRole("button", { name: "Импорт продаж", exact: true })).toHaveAttribute("aria-pressed", "true")
    await schema.getByRole("button", { name: "Вернуться к разговору" }).click()
    await expect(page).toHaveURL(sessionHref(sessionID))
    await expect(card).toBeVisible()
    await expect(card.getByRole("status")).toHaveText(`Сохранено новой версией: Продажи — v2`)
    await card.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath(`d4a-version-${width}.png`), animations: "disabled" })
    await card.getByRole("button", { name: "Отменить сохранение" }).click()
    await expect(card.getByRole("button", { name: "Сохранить новой версией" })).toBeEnabled()
    expect(calls).toEqual([
      { method: "save-version", input: { sessionID, revision } },
      { method: "undo-save", input: { sessionID, path: version, recordID: savedRecordID } },
    ])
    expect(statusReads()).toBe(3)
  })

  test(`checks a lost publication reply across the diagram and conversation at ${width}px`, async ({ page }, testInfo) => {
    const state = packageChangesState()

    const { card, calls, copy, revision, sessionID, version } =
      await setupPackageChanges(page, { review: "changes", width, interrupted: "saved", state })

    await page.setViewportSize({ width, height: 1080 })
    await card.getByRole("button", { name: "Сохранить новой версией" }).click()
    const check = () => page.getByRole("button", { name: "Проверить сохранение" })
    await expect(check()).toBeEnabled()
    await card.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath(`d4a-check-save-${width}.png`), animations: "disabled" })
    await card.getByRole("button", { name: "Посмотреть на схеме" }).click()
    await expect(page.getByRole("heading", { name: "Изменения в «Продажи.lgp»" })).toBeVisible()
    await expect(page.getByRole("alert")).toContainText("Не удалось подтвердить результат")
    await expect(page.getByRole("button", { name: "Сохранить новой версией" })).toHaveCount(0)
    await check().click()
    await expect(page.getByRole("region", { name: "Изменения пакета" }).getByRole("status")).toHaveAttribute("title", version)
    await page.getByRole("button", { name: "Вернуться к разговору" }).click()
    await expect(card.getByRole("status")).toHaveAttribute("title", version)
    await expect(card.getByRole("button", { name: "Отменить сохранение", exact: true })).toBeEnabled()
    expect(calls).toEqual([
      { method: "save-version", input: { sessionID, revision } },
      { method: "check-save", input: { sessionID, revision, copyPath: copy } },
    ])
    expect(state.publications).toBe(1)
  })

  test(`retries a replacement interrupted before dispatch and recovers after dispatch at ${width}px`, async ({ page }) => {
    const { card, calls, copy, interruptLatestReview, interruptReplacementReply, revision, sessionID } =
      await setupPackageChanges(page, { review: "changes", width })

    const save = card.getByRole("button", { name: "Сохранить новой версией" })
    const replace = card.getByRole("button", { name: "Заменить исходный…" })

    const confirm = page.getByRole("dialog", { name: "Заменить исходный пакет?" })
      .getByRole("button", { name: "Заменить", exact: true })

    const diagram = card.getByRole("button", { name: "Посмотреть на схеме" })
    const back = page.getByRole("button", { name: "Вернуться к разговору" })

    await replace.click()
    await interruptLatestReview()
    await confirm.click()
    await expect(save).toBeEnabled()
    await expect(replace).toBeEnabled()
    await expect(card.getByRole("alert")).toHaveText("Не удалось подготовить запись. Повторите действие.")
    expect(calls).toEqual([])

    await diagram.click()
    await back.click()
    await expect(save).toBeEnabled()
    await expect(replace).toBeEnabled()
    await replace.click()
    await interruptReplacementReply()
    await confirm.click()
    await expect(card.getByRole("alert")).toHaveText("Замена исходного пакета не подтверждена.")
    expect(calls).toEqual([{
      method: "replace-original",
      input: { sessionID, sourcePath: copy, fingerprint: revision, confirmed: true },
    }])

    await diagram.click()
    await back.click()
    await expect(card.getByRole("button", { name: "Завершить замену" })).toBeEnabled()
    await expect(save).toHaveCount(0)
    await expect(replace).toHaveCount(0)
    expect(calls).toHaveLength(1)
  })
}

test("a confirmed empty Save result appears in the summary while the archived links show no counts", async ({ page }) => {
  const { card } = await setupPackageChanges(page, { review: "empty-copy" })
  await expect(card.getByText("На одном и том же выходе: 120 строк в исходнике, 0 в копии.")).toBeVisible()
  await card.getByRole("button", { name: "Посмотреть на схеме" }).click()
  const changed = page.getByRole("region", { name: "Схема пакета с изменениями" })
  await expect(changed.getByRole("button", { name: "Импорт продаж", exact: true })).toBeVisible()
  await expect(changed.getByRole("button", { name: /^Число строк на связи/ })).toHaveCount(0)
  await page.getByRole("button", { name: "Как было" }).click()
  const prior = page.getByRole("region", { name: "Схема пакета до изменений" })
  await expect(prior.getByRole("button", { name: "Импорт продаж", exact: true })).toBeVisible()
  await expect(prior.getByRole("button", { name: /^Число строк на связи/ })).toHaveCount(0)
})

for (const width of [1280, 390]) {
  test(`marks a confirmed CSV encoding change on the diagram at ${width}px`, async ({ page }, testInfo) => {
    const { card } = await setupPackageChanges(page, { review: "encoding", width })

    await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
    const nodes = card.getByRole("list", { name: "Изменённые узлы" })
    await expect(nodes.getByRole("listitem")).toHaveCount(1)
    await expect(nodes.getByText("Импорт продаж", { exact: true })).toBeVisible()
    await expect(nodes.getByText("изменены настройки")).toBeVisible()
    await card.getByRole("button", { name: "Посмотреть на схеме" }).click()

    const changed = page.getByRole("region", { name: "Схема пакета с изменениями" })
    const changedImporter = changed.getByRole("button", { name: "Импорт продаж" })
    await expect(changedImporter).toHaveAccessibleDescription("Изменён")
    await expect(changedImporter.getByText("Изменён", { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath(`loginom-schema-encoding-${width}.png`), animations: "disabled" })

    await page.getByRole("button", { name: "Как было" }).click()
    const prior = page.getByRole("region", { name: "Схема пакета до изменений" })
    const importer = prior.getByRole("button", { name: "Импорт продаж" })
    await expect(importer).toBeVisible()
    await expect(importer).not.toHaveAccessibleDescription("Изменён")
  })
}

for (const width of [1280, 390]) {
  test(`steps collapsed into a submodel are one line and are not marked removed at ${width}px`, async ({ page }) => {
    const { card } = await setupPackageChanges(page, { review: "collapsed", width })
    const block = "Подготовка продаж"

    await expect(card.getByRole("list", { name: "Итоги изменений" }).getByRole("listitem")).toHaveText(["+1 добавлено", "~1 изменено"])
    await card.getByRole("button", { name: "Изменённые узлы (2)" }).click()
    const rows = card.getByRole("list", { name: "Изменённые узлы" }).getByRole("listitem")
    await expect(rows).toHaveCount(2)
    const collapsed = rows.filter({ hasText: `3 шага собраны в подмодель «${block}»` })
    await collapsed.getByText("Настройки и связи", { exact: true }).click()
    await expect(collapsed.getByRole("row", { name: /^Шаги/ })).toContainText("Сумма, Отбор, Проверка")
    await expect(collapsed.getByRole("row", { name: /^Вход «p»/ })).toContainText("← «Продажи»")
    await expect(rows.filter({ hasText: "Сумма — изменены настройки" })).toBeVisible()

    await card.getByRole("button", { name: "Посмотреть на схеме" }).click()
    const schema = page.getByRole("main").filter({ has: page.getByRole("heading", { name: "Изменения в «Продажи.lgp»" }) })
    const diagram = schema.getByRole("region", { name: "Схема пакета с изменениями" })
    await expect(diagram.getByRole("button")).toHaveText([/^Продажи/, new RegExp(`^Новый${block}`), /^Группы/, /^Итог/])
    await diagram.getByRole("button", { name: block }).click()
    await schema.getByRole("button", { name: "Войти в подмодель" }).click()
    await expect(diagram.getByRole("button")).toHaveText([/^ИзменёнСумма/, /^Отбор/, /^Проверка/])
  })

  test(`steps taken out of a submodel are one line and are not marked new at ${width}px`, async ({ page }) => {
    const { card } = await setupPackageChanges(page, { review: "expanded", width })
    const block = "Подготовка продаж"

    await expect(card.getByRole("list", { name: "Итоги изменений" }).getByRole("listitem")).toHaveText(["~1 изменено", "−1 удалено"])
    await card.getByRole("button", { name: "Изменённые узлы (2)" }).click()
    const rows = card.getByRole("list", { name: "Изменённые узлы" }).getByRole("listitem")
    await expect(rows).toHaveCount(2)
    const expanded = rows.filter({ hasText: `3 шага вынесены из подмодели «${block}»` })
    await expanded.getByText("Настройки и связи", { exact: true }).click()
    await expect(expanded.getByRole("row", { name: /^Шаги/ })).toContainText("Сумма, Отбор, Проверка")
    await expect(rows.filter({ hasText: "Сумма — изменены настройки" })).toBeVisible()

    await card.getByRole("button", { name: "Посмотреть на схеме" }).click()
    const schema = page.getByRole("main").filter({ has: page.getByRole("heading", { name: "Изменения в «Продажи.lgp»" }) })
    const diagram = schema.getByRole("region", { name: "Схема пакета с изменениями" })
    await expect(diagram.getByRole("button")).toHaveText([
      /^Продажи/, /^ИзменёнСумма/, /^Отбор/, /^Проверка/, /^Группы/, /^Итог/, new RegExp(`^Удалён${block}`),
    ])
    await diagram.getByRole("button", { name: block }).click()
    await expect(schema.getByRole("row", { name: /^Шаги/ })).toContainText("Сумма, Отбор, Проверка")
    await expect(schema.getByRole("button", { name: "Войти в подмодель" })).toBeHidden()
  })
}

test("returning from the diagram reads a version undone in another tab", async ({ page, context }) => {
  const state = packageChangesState()
  const first = await setupPackageChanges(page, { review: "changes", state })
  await first.card.getByRole("button", { name: "Сохранить новой версией" }).click()
  await expect(first.card.getByRole("status")).toHaveAttribute("title", first.version)
  await first.card.getByRole("button", { name: "Посмотреть на схеме" }).click()
  await expect(page.getByRole("heading", { name: "Изменения в «Продажи.lgp»" })).toBeVisible()

  const otherTab = await context.newPage()
  const second = await setupPackageChanges(otherTab, { review: "changes", state })
  await expect(second.card.getByRole("status")).toHaveAttribute("title", first.version)
  await second.card.getByRole("button", { name: "Отменить сохранение" }).click()
  await expect(second.card.getByRole("status")).toHaveAttribute("title", first.copy)
  await page.bringToFront()

  await page.getByRole("button", { name: "Вернуться к разговору" }).click()
  await expect(first.card.getByRole("status")).toHaveAttribute("title", first.copy)
  await expect(first.card.getByRole("button", { name: "Сохранить новой версией" })).toBeEnabled()
  await expect(first.card.getByRole("button", { name: "Открыть", exact: true })).toHaveCount(0)
  expect(first.calls).toEqual([{ method: "save-version", input: { sessionID: first.sessionID, revision: first.revision } }])
})

test("returning before the save reply checks for an undo in another tab once the reply arrives", async ({ page, context }) => {
  const state = packageChangesState()
  const saveReply = Promise.withResolvers<void>()
  const first = await setupPackageChanges(page, { review: "changes", state, saveReply: saveReply.promise })
  const save = first.card.getByRole("button", { name: "Сохранить новой версией" })

  try {
    await save.click()
    await expect.poll(() => state.publications).toBe(1)
    await first.card.getByRole("button", { name: "Посмотреть на схеме" }).click()
    await expect(page.getByRole("heading", { name: "Изменения в «Продажи.lgp»" })).toBeVisible()

    const second = await setupPackageChanges(await context.newPage(), { review: "changes", state })
    await expect(second.card.getByRole("status")).toHaveAttribute("title", first.version)
    await second.card.getByRole("button", { name: "Отменить сохранение" }).click()
    await expect(second.card.getByRole("status")).toHaveAttribute("title", first.copy)
    await page.bringToFront()

    await page.getByRole("button", { name: "Вернуться к разговору" }).click()
    await expect(save).toBeDisabled()
    await expect.poll(first.statusReads).toBeGreaterThanOrEqual(3)
  } finally {
    saveReply.resolve()
  }

  await expect(first.card.getByRole("status")).toHaveAttribute("title", first.copy)
  await expect(save).toBeEnabled()
  await expect(first.card.getByRole("button", { name: "Открыть", exact: true })).toHaveCount(0)
  expect(state.publications).toBe(1)
  expect(first.statusReads()).toBeGreaterThanOrEqual(4)
})

for (const width of [1440, 390]) {
  test(`returning before the open reply checks for an undo in another tab at ${width}px`, async ({ page, context }) => {
    const state = packageChangesState()
    const openReply = Promise.withResolvers<void>()
    const first = await setupPackageChanges(page, { review: "changes", width, state, openPackageReply: openReply.promise })
    const save = first.card.getByRole("button", { name: "Сохранить новой версией" })
    const open = first.card.getByRole("button", { name: "Открыть", exact: true })

    try {
      await save.click()
      await expect(first.card.getByRole("status")).toHaveAttribute("title", first.version)
      await open.click()
      await expect.poll(() => first.calls.at(-1)).toEqual({
        method: "open", input: { sessionID: first.sessionID, path: first.version },
      })
      await first.card.getByRole("button", { name: "Посмотреть на схеме" }).click()
      await expect(page.getByRole("heading", { name: "Изменения в «Продажи.lgp»" })).toBeVisible()

      const second = await setupPackageChanges(await context.newPage(), { review: "changes", width, state })
      await expect(second.card.getByRole("status")).toHaveAttribute("title", first.version)
      await second.card.getByRole("button", { name: "Отменить сохранение" }).click()
      await expect(second.card.getByRole("status")).toHaveAttribute("title", first.copy)
      await page.bringToFront()

      await page.getByRole("button", { name: "Вернуться к разговору" }).click()
      await expect(first.card.getByRole("status")).toHaveAttribute("title", first.copy)
      await expect(open).toHaveCount(0)
      await expect(save).toBeDisabled()
    } finally {
      openReply.resolve()
    }

    await expect(first.card.getByRole("status")).toHaveAttribute("title", first.copy)
    await expect(save).toBeEnabled()
    await expect(open).toHaveCount(0)
    await expect(first.card.getByText("Не удалось открыть пакет в Loginom.", { exact: true })).toHaveCount(0)
    expect(state.publications).toBe(1)
  })
}

test("keeps the Save card when its diagram belongs to another revision", async ({ page }) => {
  const { card } = await setupPackageChanges(page, { review: "changes", wrongSchemaRevision: true })

  await expect(card.getByRole("button", { name: "Сохранить новой версией" })).toBeEnabled()
  await expect(card.getByRole("button", { name: "Посмотреть на схеме" })).toHaveCount(0)
  await card.getByRole("button", { name: /^Изменённые узлы/ }).click()
  await expect(card.getByText("Проверка пустых значений", { exact: true })).toBeVisible()
})
