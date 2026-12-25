import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, readdir, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import type { Source } from "../src/dashboard-page"
import { readDashboardPage, type DashboardPageInput } from "../src/dashboard-page-contract"
import { dashboardPage } from "../src/dashboard-page-tool"
import { permits } from "../src/access"
import { planningCall } from "../src/planning"

// The tool against a real folder; its sources, permissions and place in a conversation are checked on a server in
// `server/test/loginom-dashboard-page.test.ts`.
let folder = ""
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "dashboard-page-"))
})
afterEach(() => rm(folder, { recursive: true, force: true }))

const source: Source = {
  id: "regions",
  node: "Итоги по регионам",
  at: 0,
  tables: [
    {
      port: 0,
      columns: [
        { name: "Region", label: "Регион", type: "string" },
        { name: "Amount", label: "Выручка", type: "real" },
      ],
      rows: [
        [
          { type: "string", raw: "Урал" },
          { type: "real", raw: "2100000.25" },
        ],
        [
          { type: "string", raw: "Центр" },
          { type: "real", raw: "5100000.5" },
        ],
      ],
      total: 2,
      complete: true,
    },
  ],
}
const description: DashboardPageInput = {
  title: "Продажи",
  kpis: [{ label: "Выручка", source: "regions", column: "Amount", take: "sum", unit: "₽" }],
  charts: [
    { title: "По регионам", kind: "bars", source: "regions", category: "Region", values: ["Amount"], unit: "₽" },
  ],
  table: { source: "regions" },
}
const page = (input: Partial<DashboardPageInput> = {}, denied?: Error) =>
  dashboardPage({ directory: folder, sources: async () => [source], denied: async () => denied })
    .execute({ ...description, ...input }, { sessionID: "ses_test" } as unknown as ToolContext)
    .then((result) => ({
      text: String(result.content).replaceAll("\u00a0", " "),
      record: readDashboardPage(result.metadata)!,
      metadata: result.metadata,
    }))
const file = (name = "dashboard.html") => Bun.file(join(folder, name)).text()

test("the reply gives the link and the numbers for the answer", async () => {
  const { text, record, metadata } = await page()
  expect(text).toContain("[Открыть дашборд](dashboard.html)")
  expect(text).toContain("Выручка — 7 200 000,75 ₽")
  expect(text).toContain("«По регионам»: Центр — 5 100 000,50 ₽; Урал — 2 100 000,25 ₽")
  expect(text).toContain("«Итоги по регионам», строк: 2")
  expect(record).toMatchObject({ version: 1, path: "dashboard.html", title: "Продажи", partial: false, created: true })
  expect(record.sha256).toBe(new Bun.CryptoHasher("sha256").update(await file()).digest("hex"))
  expect(metadata?.createdFiles).toEqual(["dashboard.html"])
})

test("an edit rewrites the same page", async () => {
  const first = await page()
  // A shorter page leaves nothing of the longer one behind.
  const second = await page({ page: "dashboard.html", title: "Продажи 2025", table: undefined, charts: undefined })
  expect(second.record).toMatchObject({ path: "dashboard.html", title: "Продажи 2025", created: false })
  expect(second.record.sha256).not.toBe(first.record.sha256)
  expect(second.metadata?.createdFiles).toEqual([])
  expect(await file()).toContain("Продажи 2025")
  expect(await file()).toEndWith("-->")
  expect((await file()).match(/<\/html>/g)).toHaveLength(1)
  expect(await readdir(folder)).toEqual(["dashboard.html"])
  // Models also repeat the link or the full path.
  for (const name of ["./dashboard.html", join(folder, "dashboard.html")])
    expect((await page({ page: name })).record).toMatchObject({ path: "dashboard.html", created: false })
})

test("a new dashboard never takes the place of another file", async () => {
  await page()
  expect((await page()).record.path).toBe("dashboard-2.html")
  await Bun.write(join(folder, "dashboard-3.html"), "<p>своя страница</p>")
  expect((await page()).record.path).toBe("dashboard-4.html")
  expect(await file("dashboard-3.html")).toBe("<p>своя страница</p>")
})

test("a file this tool did not make, or a person changed, is left as it is", async () => {
  await Bun.write(join(folder, "dashboard.html"), "<p>своя страница</p>")
  const other = await page({ page: "dashboard.html" })
  expect(other.record).toMatchObject({ path: "dashboard-2.html", created: true })
  expect(other.text).toContain("dashboard.html")
  expect(await file()).toBe("<p>своя страница</p>")

  const changed = (await file("dashboard-2.html")).replace("По регионам", "Моя подпись")
  await Bun.write(join(folder, "dashboard-2.html"), changed)
  expect((await page({ page: "dashboard-2.html" })).record.path).toBe("dashboard-3.html")
  expect(await file("dashboard-2.html")).toBe(changed)
})

test("the tool writes only in the conversation's folder", async () => {
  const outside = await mkdtemp(join(tmpdir(), "dashboard-outside-"))
  try {
    await Bun.write(join(outside, "dashboard.html"), "outside")
    for (const name of [join(outside, "dashboard.html"), "../dashboard.html", "reports/dashboard.html", "report.html"])
      expect((await page({ page: name })).record).toMatchObject({ created: true })
    expect(await Bun.file(join(outside, "dashboard.html")).text()).toBe("outside")
    await symlink(join(outside, "dashboard.html"), join(folder, "dashboard-9.html"))
    expect((await page({ page: "dashboard-9.html" })).record.created).toBe(true)
    expect(await Bun.file(join(outside, "dashboard.html")).text()).toBe("outside")
  } finally {
    await rm(outside, { recursive: true, force: true })
  }
})

test("a refused description or a forbidden write leaves no file", async () => {
  await expect(page({ table: { source: "нет" } })).rejects.toThrow("table.source: DASHBOARD_SOURCE_UNKNOWN")
  await expect(page({}, Error("denied by a rule"))).rejects.toThrow("denied by a rule")
  expect(await readdir(folder)).toEqual([])
})

test("the page is made in an ordinary conversation, not while planning, reviewing or in a dashboard's own folder", () => {
  expect(permits("default", "dashboard_page")).toBe(true)
  expect(permits("loginom-automation", "dashboard_page")).toBe(true)
  expect(permits("package-review", "dashboard_page")).toBe(false)
  expect(permits("loginom-dashboard", "dashboard_page")).toBe(false)
  expect(planningCall("dashboard_page")).toBe(false)
})
