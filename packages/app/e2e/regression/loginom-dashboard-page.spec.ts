import { readFile } from "node:fs/promises"
import { expect, test } from "@playwright/test"
import { openProduct, packageSkills } from "../utils/loginom-packages"
import { openLoginomProjects } from "../utils/loginom-projects"
import { assistantMessage, reasoningPart, setupTimeline, textPart, toolPart, userMessage, userText } from "../utils/timeline"

const html = '<!doctype html><html lang="ru"><meta charset="utf-8"><title>Продажи</title><h1>Выручка 11,8 млн ₽</h1></html>'

const page = (id: string, partial = false) =>
  toolPart(id, "dashboard_page", "completed", { title: "Продажи по филиалам" }, {
    metadata: {
      loginomDashboardPage: { version: 1, path: "dashboard.html", title: "Продажи по филиалам", partial, created: true, sha256: "a".repeat(64) },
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
    expect(saved.suggestedFilename()).toBe("dashboard.html")
    expect(await readFile(await saved.path(), "utf8")).toBe(html)

    await card.getByRole("button", { name: "Открыть дашборд" }).click()
    await expect(window.frameLocator("iframe").getByRole("heading", { name: "Выручка 11,8 млн ₽" })).toBeVisible()
    await window.screenshot({ path: testInfo.outputPath(`dashboard-open-${width}.png`), animations: "disabled" })
    expect(read.every((path) => path.endsWith("dashboard.html"))).toBe(true)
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
