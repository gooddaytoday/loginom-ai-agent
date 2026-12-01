import { expect, test, type Locator } from "@playwright/test"
import { openLoginomSchemaConversation, packageFinding } from "../utils/loginom-schema"
import { sessionHref } from "../utils/app"
import { setupPackageChanges } from "../utils/loginom-package-changes"

async function openConversationDiagram(page: Parameters<typeof openLoginomSchemaConversation>[0]) {
  await page.getByRole("button", { name: "Schema", exact: true }).click()
  await page.getByRole("menuitem", { name: "Схема разговора" }).click()
}

for (const width of [1280, 390]) {
  test(`a finding opens the saved Loginom diagram and returns to the conversation at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    const conversation = await openLoginomSchemaConversation(page, "saved")
    await page.getByRole("button", { name: "Показать на схеме" }).click()
    await expect(page.getByRole("heading", { name: "Продажи.lgp" })).toBeVisible()
    await expect(page.getByText("Сохранённый файл")).toBeVisible()
    const graph = page.getByRole("region", { name: "Схема пакета", exact: true })
    const filter = graph.getByRole("button", { name: "Фильтр продаж" })
    const group = graph.getByRole("button", { name: "Итоги по регионам" })
    const csv = graph.getByRole("button", { name: "CSV продаж" })
    const unpositioned = graph.getByRole("button", { name: "Без координат" })
    await expect(filter).toHaveAttribute("aria-pressed", "true")
    await expect(filter.getByText("Замечание", { exact: true })).toBeVisible()
    await expect(group.getByText("Замечание", { exact: true })).toBeVisible()
    await expect(page.getByText(packageFinding, { exact: false })).toBeVisible()
    await expect(page.getByText("Узел Loginom", { exact: true })).toBeVisible()
    await expect(page.getByText("Выручка > 0", { exact: true })).toBeVisible()
    await expect(page.getByText("← «CSV продаж»", { exact: true })).toBeVisible()
    await expect(page.getByText("→ «Итоги по регионам»", { exact: true })).toBeVisible()
    await expect(page.getByText("Выход «Не соответствуют условию»").locator("..")).toContainText("не подключён")
    await expect(graph.locator('[data-slot="diagram-links"] path')).toHaveCount(3)
    const coordinates = await Promise.all([csv, filter, group, unpositioned].map((node) => node.boundingBox()))
    const [csvBox, filterBox, groupBox, fallbackBox] = coordinates
    expect(filterBox!.x - csvBox!.x).toBe(235)
    expect(groupBox!.y - filterBox!.y).toBe(-40)
    expect(fallbackBox!.x).toBeGreaterThan(groupBox!.x)

    if (width === 390) {
      await expect(page.getByText("Прокрутите схему вбок", { exact: false })).toBeVisible()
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

    await page.getByRole("button", { name: "Вернуться к разговору" }).click()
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

test("the Loginom window snapshot shows only the active workflow", async ({ page }) => {
  await openLoginomSchemaConversation(page, "window")
  await openConversationDiagram(page)
  await expect(page.getByText("Из окна Loginom", { exact: true })).toBeVisible()
  await expect(page.getByText("Пакет из окна Loginom › Модуль › Сценарий", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Контроль качества" }).click()
  await expect(page.getByText("Содержимое видно после сохранения пакета", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Войти в подмодель" })).toHaveCount(0)
})

test("browser Back and Forward reopen the finding's diagram and return action", async ({ page }) => {
  const conversation = await openLoginomSchemaConversation(page, "saved")
  const finding = page.getByRole("button", { name: "Показать на схеме" })

  await finding.click()
  const filter = page.getByRole("region", { name: "Схема пакета" }).getByRole("button", { name: "Фильтр продаж" })

  await expect(filter).toHaveAttribute("aria-pressed", "true")
  const url = page.url()
  await page.goBack()
  await expect(page).toHaveURL(sessionHref(conversation.session.id))
  await expect(finding).toBeVisible()
  await page.goForward()
  await expect(page).toHaveURL(url)
  await expect(filter).toHaveAttribute("aria-pressed", "true")
  await expect(page.getByText("Замечание агента:", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Вернуться к разговору" }).click()
  await expect(page).toHaveURL(sessionHref(conversation.session.id))
})

test("keyboard selection keeps the Loginom diagram scroll position and focus", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openLoginomSchemaConversation(page, "saved")
  await openConversationDiagram(page)
  const graph = page.getByRole("region", { name: "Схема пакета" })
  const node = graph.getByRole("button", { name: "Без координат" })

  const viewport = () =>
    graph.evaluate((element) => ({
      scrollLeft: element.scrollLeft,
      focus: document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName,
    }))

  await node.focus()
  await expect(node).toBeFocused()
  const before = await viewport()

  expect(before.scrollLeft).toBeGreaterThan(0)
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
  await expect(initialDetails).not.toBeInViewport()
  const graph = page.getByRole("region", { name: "Схема пакета", exact: true })

  await graph.getByRole("button", { name: "CSV продаж" }).click()
  await expect(page.getByRole("heading", { name: "CSV продаж" })).toBeInViewport({ ratio: 1 })
  await expect(page.getByText("Имя файла/URL", { exact: true })).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: testInfo.outputPath("loginom-schema-390-inspector.png") })
})

function fact(table: Locator, name: string) {
  return table.getByRole("row").filter({ has: table.page().getByRole("rowheader", { name, exact: true }) })
}

for (const width of [1280, 390]) {
  test(`compares a package copy with its original from the conversation at ${width}px`, async ({ page }, testInfo) => {
    const { calls, card, sessionID, version, revision } = await setupPackageChanges(page, { width, diagram: true })
    const tableName = "Настройки и связи"
    const port = "Вход «Входной источник данных»"
    const group = "Выручка по регионам"
    const added = "Проверка пустых значений"
    const removed = "Промежуточная выгрузка"
    const filter = "Фильтр по дате"
    const importer = "CSV продаж"

    await card.getByText("Изменённые узлы", { exact: true }).click()
    await card
      .getByRole("listitem")
      .filter({ has: page.getByText(group, { exact: true }).and(page.locator("strong")) })
      .getByText(tableName, { exact: true })
      .click()
    const fromCard = fact(card.getByRole("table", { name: tableName }), port)
    await expect(fromCard.getByRole("cell")).toHaveText([/← «CSV продаж»/, /← «Проверка пустых значений»/])
    const cardValues = await fromCard.getByRole("cell").allTextContents()
    const importRow = card
      .getByRole("listitem")
      .filter({ has: page.getByText(importer, { exact: true }).and(page.locator("strong")) })
    await importRow.getByText(tableName, { exact: true }).click()
    const file = (parent: Locator) => fact(parent.getByRole("table", { name: tableName }), "Имя файла/URL")
    const safeSource = "https://imports.example.invalid/sales.csv"
    const hiddenSource = /demo-user|demo-pass|fixture-query|fixture-fragment/
    await expect(file(importRow).getByRole("cell")).toContainText([safeSource, "Обновлённые продажи.csv"])
    await expect(card).not.toContainText(hiddenSource)

    await card.getByRole("button", { name: "Посмотреть на схеме" }).click()

    const schema = page
      .getByRole("main")
      .filter({ has: page.getByRole("heading", { name: "Изменения в «Продажи.lgp»" }) })

    const withChanges = schema.getByRole("button", { name: "С изменениями" })
    const asBefore = schema.getByRole("button", { name: "Как было" })
    const diagram = schema.getByRole("region", { name: "Схема пакета с изменениями" })
    const beforeDiagram = schema.getByRole("region", { name: "Схема пакета до изменений" })
    const table = schema.getByRole("table", { name: tableName })
    const node = (name: string) => diagram.getByRole("button", { name, exact: true })

    await expect(withChanges).toHaveAttribute("aria-pressed", "true")
    await expect(node(added)).toHaveAccessibleDescription("Новый")
    await expect(node(filter)).toHaveAccessibleDescription("Изменён")
    await expect(node(removed)).toHaveAccessibleDescription("Удалён")
    await expect(node(group)).toHaveAccessibleDescription("Изменён")

    if (width === 390) {
      await page.screenshot({ path: testInfo.outputPath("loginom-schema-diff-390-top.png"), animations: "disabled" })
    }

    await node(added).click()
    await expect(fact(table, "Условие").getByRole("cell")).toHaveText([/—/, /Выручка не пустое/])
    await node(removed).click()
    await expect(fact(table, "Вход «Источник данных»").getByRole("cell")).toHaveText([/← «Фильтр по дате»/, /—/])
    await node(filter).click()
    await expect(fact(table, "Условие").getByRole("cell")).toHaveText([/Выручка больше 0/, /Выручка больше 100/])
    await node(importer).click()
    await expect(file(schema).getByRole("cell")).toContainText([safeSource, "Обновлённые продажи.csv"])
    await expect(schema.getByText(hiddenSource)).toHaveCount(0)
    await node(group).click()
    await expect(node(group)).toHaveAttribute("aria-pressed", "true")
    const inDiagram = fact(table, port)
    await expect(inDiagram.getByRole("cell")).toHaveText(cardValues)
    await expect(fact(table, "Группа").getByRole("cell")).toHaveText("Регион · не менялось")

    if (width === 390) {
      await expect.poll(() => diagram.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0)
      await expect(inDiagram.getByText("Было:", { exact: true })).toBeVisible()
      await expect(inDiagram.getByText("Стало:", { exact: true })).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    }

    await page.screenshot({ path: testInfo.outputPath(`loginom-schema-diff-${width}.png`), animations: "disabled" })

    await asBefore.click()
    await expect(asBefore).toHaveAttribute("aria-pressed", "true")
    await expect(beforeDiagram.getByRole("button", { name: added })).toHaveCount(0)
    await expect(beforeDiagram.getByRole("button", { name: removed })).toBeVisible()
    await expect(beforeDiagram.getByRole("button", { name: group })).toHaveAttribute("aria-pressed", "true")
    await expect(table).toHaveCount(0)
    await expect(schema.getByText("← «CSV продаж»", { exact: true })).toBeVisible()
    await expect(schema.getByText("← «Проверка пустых значений»", { exact: true })).toHaveCount(0)
    await beforeDiagram.getByRole("button", { name: filter }).click()
    await expect(schema.getByText("Выручка > 0", { exact: true })).toBeVisible()
    await expect(schema.getByText("Выручка > 100", { exact: true })).toHaveCount(0)
    await beforeDiagram.getByRole("button", { name: importer, exact: true }).click()
    await expect(schema.getByText(safeSource, { exact: true })).toBeVisible()
    await expect(schema.getByText(hiddenSource)).toHaveCount(0)

    await withChanges.click()
    await expect(node(importer)).toHaveAttribute("aria-pressed", "true")
    await schema.getByRole("button", { name: "Сохранить новой версией" }).click()
    await expect(schema.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2.lgp")
    await schema.getByRole("button", { name: "Вернуться к разговору" }).click()
    await expect(page).toHaveURL(sessionHref(sessionID))
    await expect(card.getByRole("status")).toHaveText("Сохранено новой версией: Продажи — v2.lgp")
    await card.getByRole("button", { name: "Отменить сохранение" }).click()
    await expect(card.getByRole("button", { name: "Сохранить новой версией" })).toBeEnabled()
    expect(calls).toEqual([
      { method: "save-version", input: { sessionID, revision } },
      { method: "undo-save", input: { sessionID, path: version } },
    ])
  })
}

for (const diagram of ["unrelated", "missing-lineage", "different-revision", "different-path", "incomplete"] as const) {
  test(`keeps the Save card and recorded edits with an invalid schema pair: ${diagram}`, async ({ page }) => {
    const { card } = await setupPackageChanges(page, { diagram })
    await card.getByText("Изменённые узлы", { exact: true }).click()
    await expect(card.getByText("Ручная правка", { exact: true })).toBeVisible()
    await expect(card.getByText("Проверка пустых значений", { exact: true })).toHaveCount(0)
    await expect(card.getByText("Промежуточная выгрузка", { exact: true })).toHaveCount(0)
    await expect(card.getByRole("button", { name: "Посмотреть на схеме" })).toHaveCount(0)
    await expect(card.getByRole("button", { name: "Сохранить новой версией" })).toBeEnabled()
  })
}
