import { readFile } from "node:fs/promises"
import { expect, test, type Page } from "@playwright/test"
import { openProduct, packageSkills } from "../utils/loginom-packages"
import { openLoginomProjects } from "../utils/loginom-projects"
import { assistantMessage, reasoningPart, setupTimeline, textPart, toolPart, userMessage, userText } from "../utils/timeline"

const html = '<!doctype html><html lang="ru"><meta charset="utf-8"><title>Продажи</title><h1>Выручка 11,8 млн ₽</h1></html>'

const page = (id: string, partial = false, title = "Продажи по филиалам") =>
  toolPart(id, "dashboard_page", "completed", { title }, {
    metadata: {
      loginomDashboardPage: { version: 1, path: "dashboard.html", title, partial, created: true, sha256: "a".repeat(64) },
      createdFiles: ["dashboard.html"],
    },
  })

for (const width of [1280, 390])
  test(`the finished dashboard opens in the app and is saved as a file at ${width}px`, async ({ page: window }, testInfo) => {
    const read: string[] = []
    await setupTimeline(window, {
      locale: "ru",
      viewport: { width, height: 850 },
      settings: { newTimeline: true },
      fileContent: (path) => {
        read.push(path)
        return path.endsWith("dashboard.html") ? html : undefined
      },
      messages: [
        userMessage([userText("Построй дашборд")]),
        assistantMessage([reasoningPart("prt_thought", "Соберу страницу."), page("prt_page", true), textPart("prt_answer", "Дашборд готов.")]),
      ],
    })

    const card = window.getByRole("group", { name: "Продажи по филиалам" })
    await expect(card).toBeVisible()
    await expect(card.getByText("В таблице показаны не все строки")).toBeVisible()
    // The steps of a finished turn are folded away, so the card stands after the answer, not among them.
    const [answer, box] = await Promise.all([window.getByText("Дашборд готов.").boundingBox(), card.boundingBox()])
    expect(box!.y).toBeGreaterThan(answer!.y)
    await window.screenshot({ path: testInfo.outputPath(`dashboard-card-${width}.png`), animations: "disabled" })

    const saving = window.waitForEvent("download")
    await card.getByRole("button", { name: "Сохранить файл" }).click()
    const saved = await saving
    expect(saved.suggestedFilename()).toBe("Продажи по филиалам.html")
    expect(await readFile(await saved.path(), "utf8")).toBe(html)

    await card.getByRole("button", { name: "Открыть дашборд" }).click()
    await expect(window.frameLocator("iframe").getByRole("heading", { name: "Выручка 11,8 млн ₽" })).toBeVisible()
    await window.screenshot({ path: testInfo.outputPath(`dashboard-open-${width}.png`), animations: "disabled" })
    expect(read.every((path) => path.endsWith("dashboard.html"))).toBe(true)
  })

const folder = [
  { name: "dashboard.html", path: "dashboard.html", type: "file" as const },
  { name: "notes.md", path: "notes.md", type: "file" as const },
]

/** The product's window with a finished dashboard; `DASHBOARD_HTML` puts a real page in for the pictures. */
async function openFinished(window: Page, input: Parameters<typeof openProduct>[1] & { title?: string } = {}) {
  const { title, ...rest } = input
  const real = process.env.DASHBOARD_HTML
  const shown = real ? await readFile(real, "utf8") : html
  await openProduct(window, {
    fileList: () => folder,
    fileContent: (path) => (path.endsWith("dashboard.html") ? shown : path.endsWith("notes.md") ? "Заметка" : undefined),
    pageMessages: () => ({ items: [
      userMessage([userText("Построй дашборд")]),
      assistantMessage([page("prt_page", false, title), textPart("prt_answer", "Дашборд готов: [Открыть дашборд](dashboard.html). Ещё есть [заметка](notes.md).")]),
    ] }),
    ...rest,
  })

  return window.getByRole("group", { name: title ?? "Продажи по филиалам" })
}

const tree = (window: Page) => window.getByRole("combobox", { name: "Фильтровать файлы" })

for (const { width, side } of [{ width: 1280, side: 590 }, { width: 1440, side: 750 }])
  for (const from of ["the card", "the answer"])
    test(`a dashboard opened from ${from} takes the width the chat can spare at ${width}px`, async ({ page: window }, info) => {
      await window.setViewportSize({ width, height: 900 })
      await window.emulateMedia({ reducedMotion: "reduce" })
      const card = await openFinished(window)
      const button = card.getByRole("button", { name: "Открыть дашборд" })
      await expect(button).toBeVisible()

      // Another file keeps the person's own layout: half the window with the list of files beside it.
      await window.getByRole("link", { name: "заметка" }).click()
      await expect(tree(window)).toBeVisible()
      const chat = window.locator('[data-component="composer"]')
      const before = (await chat.boundingBox())!.width

      if (from === "the card") await button.click()
      else await window.getByRole("link", { name: "Открыть дашборд" }).click()
      const frame = window.locator("iframe")
      await expect(frame).toBeVisible()
      await expect.poll(async () => (await frame.boundingBox())!.width).toBeGreaterThanOrEqual(side)
      await expect(tree(window)).toHaveCount(0)
      await expect(window.getByRole("tab", { name: "Продажи по филиалам" })).toBeVisible()
      await window.screenshot({ path: info.outputPath(`wide-${from === "the card" ? "card" : "answer"}-${width}.png`), animations: "disabled" })

      await window.getByRole("tab", { name: "notes.md" }).click()
      await expect(tree(window)).toBeVisible()
      await expect.poll(async () => (await chat.boundingBox())!.width).toBe(before)
    })

test("a dashboard made again shows its new version when it is opened again", async ({ page: window }) => {
  const state = { html }
  const card = await openFinished(window, { fileContent: () => state.html })
  const open = card.getByRole("button", { name: "Открыть дашборд" })
  const heading = window.frameLocator("iframe").getByRole("heading")
  await open.click()
  await expect(heading).toHaveText("Выручка 11,8 млн ₽")
  state.html = html.replace("11,8", "12,4")
  await open.click()
  await expect(heading).toHaveText("Выручка 12,4 млн ₽")

  await window.route("**/api/fs/read/**", (route) =>
    route.fulfill({
      status: 404,
      headers: { "access-control-allow-origin": "*" },
      json: { _tag: "FileNotFoundError", path: "dashboard.html", message: "File not found: dashboard.html" },
    }),
  )
  await open.click()
  await expect(window.locator("iframe")).toHaveCount(0)
  await expect(window.getByText("Файл не найден: dashboard.html", { exact: true })).toBeVisible()
})

test("the saved file is named after the dashboard, and the app says that it is saved", async ({ page: window }) => {
  const card = await openFinished(window, { title: "Продажи: план/факт", window: { save: "written" } })
  await card.getByRole("button", { name: "Сохранить файл" }).click()
  await expect(window.getByLabel("Saved files")).toHaveText('["Продажи- план-факт.html"]')
  await expect(window.getByText("Файл сохранён", { exact: true })).toBeVisible()
})

test("a save the person cancelled is not called saved", async ({ page: window }) => {
  const card = await openFinished(window, { window: { save: "cancelled" } })
  await card.getByRole("button", { name: "Сохранить файл" }).click()
  await expect(window.getByLabel("Saved files")).toHaveText('["Продажи по филиалам.html"]')
  await expect(card.getByRole("button", { name: "Сохранить файл" })).toBeEnabled()
  await expect(window.getByText("Файл сохранён", { exact: true })).toHaveCount(0)
})

const failures = [
  {
    name: "whose file is gone",
    answer: { status: 404, json: { _tag: "FileNotFoundError", path: "dashboard.html", message: "File not found: dashboard.html" } },
    says: "Не удалось сохранить файл: дашборд удалён или перемещён.",
  },
  {
    name: "that the server could not read",
    answer: { status: 500, json: { _tag: "InternalServerError", message: "Unavailable" } },
    says: "Не удалось сохранить файл. Попробуйте ещё раз.",
  },
]

for (const { name, answer, says } of failures)
  test(`a dashboard ${name} says so when it is saved`, async ({ page: window }) => {
    await setupTimeline(window, {
      locale: "ru",
      settings: { newTimeline: true },
      messages: [userMessage([userText("Построй дашборд")]), assistantMessage([page("prt_page"), textPart("prt_answer", "Готово.")])],
    })
    await window.route("**/api/fs/read/**", (route) =>
      route.fulfill({ ...answer, headers: { "access-control-allow-origin": "*" } }),
    )
    const card = window.getByRole("group", { name: "Продажи по филиалам" })
    await expect(card.getByText("В таблице показаны не все строки")).toHaveCount(0)
    await card.getByRole("button", { name: "Сохранить файл" }).click()
    await expect(window.getByText(says, { exact: true })).toBeVisible()
    await expect(card.getByRole("button", { name: "Сохранить файл" })).toBeEnabled()
  })

const skills = [{ id: "loginom-dashboard" }, { id: "loginom-automation" }]

test("«Построить дашборд» on the card of a table sends the file with both skills", async ({ page: window }) => {
  const prompts: unknown[] = []
  await openLoginomProjects(window, {
    skills: packageSkills,
    onFileWrite: () => {},
    onPrompt: ({ body }) => void prompts.push(body),
    onRpc: ({ rpcID, method }) =>
      rpcID === "loginom.file-summary" && method === "read"
        ? { output: { status: "table", rows: 24, columns: [{ name: "Филиал", kind: "text" }, { name: "Сумма", kind: "number" }] } }
        : undefined,
  })
  await window.keyboard.press("Control+n")
  await expect(window.getByRole("heading", { level: 1, name: "Что сделать в Loginom?" })).toBeVisible()
  await window.locator('input[type="file"]').setInputFiles({ name: "sales.csv", mimeType: "text/csv", buffer: Buffer.from("a;1") })
  await window.locator('[data-slot="start-file"]').getByRole("button", { name: "Построить дашборд" }).click()
  await expect.poll(() => prompts).toMatchObject([
    { text: expect.stringContaining("Построй дашборд по приложенному файлу"), skills, metadata: { shownText: "Построить дашборд" } },
  ])
  expect(JSON.stringify(prompts)).toContain("sales.csv")
})

for (const width of [1280, 390])
  test(`«Построить дашборд» under a result names its node at ${width}px`, async ({ page: window }, testInfo) => {
    const prompts: unknown[] = []
    await window.setViewportSize({ width, height: 850 })
    const column = (name: string, type: string, index: number) => ({ index, name, label: name, type })
    const result = {
      v: 1, operationId: "totals", state: "settled", status: "SUCCEEDED",
      node: { guid: "g", label: "Итоги «по филиалам»", type: "transform.group_data" },
      ports: [{
        index: 1, guid: "g-out", rowCount: 24, columnCount: 2,
        preview: {
          schema: [column("Филиал", "string", 0), column("Сумма", "integer", 1)],
          sample: [[{ type: "string", value: "Тула", is_null: false }, { type: "integer", value: 7, is_null: false }]],
          sampleComplete: false,
        },
      }],
    }
    await openProduct(window, {
      skills: packageSkills,
      onPrompt: ({ body }) => void prompts.push(body),
      pageMessages: () => ({ items: [
        userMessage([userText("Посчитай итоги")]),
        assistantMessage([toolPart("prt_totals", "loginom_dock_node_apply", "completed", {}, { metadata: { loginom: result } }), textPart("prt_answer", "Итоги готовы.")]),
      ] }),
    })
    await expect(window.getByText("Итоги готовы.")).toBeVisible()
    const build = window.getByRole("button", { name: "Построить дашборд", exact: true })
    await expect(build).toBeVisible()
    await window.screenshot({ path: testInfo.outputPath(`dashboard-result-${width}.png`), animations: "disabled" })
    await build.click()
    await expect.poll(() => prompts).toMatchObject([
      {
        text: '@loginom-dashboard @loginom-automation Построй дашборд по результату узла {"label":"Итоги «по филиалам»","guid":"g","port":1} из этого разговора. Пакет не меняй.',
        skills,
        metadata: { shownText: "Построить дашборд" },
      },
    ])
  })
