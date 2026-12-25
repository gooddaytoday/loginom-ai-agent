import { readFile } from "node:fs/promises"
import { expect, test } from "@playwright/test"
import { assistantMessage, setupTimeline, textPart, toolPart, userMessage, userText } from "../utils/timeline"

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
        assistantMessage([page("prt_page", true), textPart("prt_answer", "Дашборд готов.")]),
      ],
    })

    const card = window.getByRole("group", { name: "Продажи по филиалам" })
    await expect(card).toBeVisible()
    await expect(card.getByText("В таблице показаны не все строки")).toBeVisible()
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

test("a dashboard whose file is gone says so instead of failing silently", async ({ page: window }) => {
  await setupTimeline(window, {
    locale: "ru",
    settings: { newTimeline: true },
    messages: [userMessage([userText("Построй дашборд")]), assistantMessage([page("prt_page"), textPart("prt_answer", "Готово.")])],
  })
  await window.route("**/api/fs/read/**", (route) => route.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" } }))
  const card = window.getByRole("group", { name: "Продажи по филиалам" })
  await expect(card.getByText("В таблице показаны не все строки")).toHaveCount(0)
  await card.getByRole("button", { name: "Сохранить файл" }).click()
  await expect(window.getByText("Не удалось сохранить файл: дашборд удалён или перемещён.")).toBeVisible()
  await expect(card.getByRole("button", { name: "Сохранить файл" })).toBeEnabled()
})
