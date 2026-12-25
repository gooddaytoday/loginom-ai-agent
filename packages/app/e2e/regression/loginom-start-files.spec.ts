import { expect, test, type Page } from "@playwright/test"
import type { FileSummary } from "../../../loginom-agent/src/file-summary-contract"
import { provider } from "../utils/app"
import { openLoginomProjects } from "../utils/loginom-projects"
import { MockRpcError } from "../utils/mock-api"

test.use({ storageState: { cookies: [], origins: [] } })

const summaries: Record<string, FileSummary> = {
  "sales.csv": {
    status: "table",
    rows: 1240,
    columns: [{ name: "Дата", kind: "date" }, { name: "Сумма", kind: "number" }, { name: "Филиал", kind: "text" }],
    period: { from: "2026-01-01", to: "2026-03-31" },
  },
  "stock.xlsx": { status: "table", columns: [{ name: "Товар", kind: "text" }, { name: "Остаток", kind: "number" }] },
  "broken.csv": { status: "unreadable" },
}

async function open(page: Page, width: number, answer?: (reads: number) => MockRpcError | undefined) {
  await page.setViewportSize({ width, height: 900 })
  const read: string[] = []
  await openLoginomProjects(page, {
    // Like the models people use, this one takes pictures and PDFs directly, so they never become files on the server.
    provider: provider({
      id: "sol",
      name: "Sol",
      capabilities: { tools: true, input: ["text", "image", "pdf"], output: ["text"] },
    }),
    onFileWrite: () => {},
    onRpc: ({ rpcID, method, body }) => {
      if (rpcID !== "loginom.file-summary" || method !== "read") return
      const path = String((body as { input?: { path?: unknown } }).input?.path)
      const name = path.split("/").at(-1) ?? ""
      read.push(name)
      const refused = answer?.(read.length)
      if (refused) return refused

      return { output: { ...(summaries[Object.keys(summaries).find((key) => name.endsWith(key)) ?? ""] ?? { status: "unreadable" }) } }
    },
  })
  await page.keyboard.press("Control+n")
  await expect(page.getByRole("heading", { level: 1, name: "Что сделать в Loginom?" })).toBeVisible()
  const add = (...names: string[]) =>
    page.locator('input[type="file"]').setInputFiles(
      names.map((name) => ({
        name,
        mimeType: name.endsWith(".pdf") ? "application/pdf" : "application/octet-stream",
        buffer: Buffer.from(name),
      })),
    )

  return { read, add, card: page.locator('[data-slot="start-file"]') }
}

for (const width of [1280, 390])
  test(`every attached file has its line at ${width}px`, async ({ page }, testInfo) => {
    const { read, add, card } = await open(page, width)
    await add("sales.csv", "stock.xlsx", "broken.csv", "contract.pdf", "Отчёт.lgp")
    await expect(page.getByRole("heading", { level: 1, name: "Вот что в файлах" })).toBeVisible()
    const line = (name: string) => card.getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) })
    await expect(card.getByRole("listitem")).toHaveCount(4)
    await expect(line("sales.csv")).toContainText(/Строк: 1\s240 · Столбцов: 3 · Период: 1 янв\. – 31 мар\. 2026/)
    // A file that was not read to its end has no row count, and the card does not guess one.
    await expect(line("stock.xlsx")).toContainText("Столбцов: 2")
    await expect(line("stock.xlsx")).not.toContainText("Строк")
    await expect(line("broken.csv")).toContainText("Не разобрал как таблицу, агент посмотрит сам")
    await expect(line("contract.pdf")).toContainText("Не таблица, агент посмотрит сам")
    // The package has a card of its own above the field, and nothing pushes the field out of the window.
    await expect(line("Отчёт.lgp")).toHaveCount(0)
    await expect(page.getByText("Отчёт.lgp", { exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Сначала план" })).toBeInViewport({ ratio: 1 })
    // A ready task would not say which file it means, and only tables are read.
    await expect(card.getByRole("button")).toHaveCount(0)
    expect(read.some((name) => /pdf|lgp/.test(name))).toBe(false)
    expect(await card.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: testInfo.outputPath(`start-files-${width}.png`) })
  })

test("a single table offers what its columns allow without guessing what a sum means", async ({ page }, testInfo) => {
  const { add, card } = await open(page, 1280)
  await add("sales.csv")
  await expect(page.getByRole("heading", { level: 1, name: "Вот что в файле" })).toBeVisible()
  await expect(card.getByRole("button")).toHaveText(["Показать итоги по месяцам", "Построить дашборд", "Построить прогноз", "Найти ошибки"])
  await page.screenshot({ path: testInfo.outputPath("start-file-one.png") })
  // The second file turns the card into the list and takes the ready tasks away.
  await add("contract.pdf")
  await expect(page.getByRole("heading", { level: 1, name: "Вот что в файлах" })).toBeVisible()
  await expect(card.getByRole("listitem")).toHaveCount(2)
  await expect(card.getByRole("button")).toHaveCount(0)
})

// The folder of a new conversation is still starting on the server when the person drops the file.
test("a file added before the folder has started is read as soon as it has", async ({ page }) => {
  const { add, read, card } = await open(page, 1280, (reads) =>
    reads < 3 ? new MockRpcError({ type: "rpc.unavailable", message: "RPC is unavailable: loginom.file-summary" }) : undefined,
  )
  await add("sales.csv")
  await expect(card.getByRole("button").first()).toBeVisible()
  expect(read).toHaveLength(3)
})
