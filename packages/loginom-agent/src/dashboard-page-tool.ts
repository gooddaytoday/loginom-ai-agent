// `dashboard_page`: writes the dashboard of an ordinary conversation into its folder. The person asked for this page, so
// it is written without the question about project files; a deny of the rules or of the administrator still stops it. It
// changes only a page it made itself that nobody has touched since: anything else keeps its place under its name.
import { createHash } from "node:crypto"
import { constants } from "node:fs"
import { lstat, open, writeFile } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { Tool } from "@opencode/schema/tool"
import { DashboardPageError, isOwnPage, renderDashboardPage, type Source } from "./dashboard-page"
import {
  DashboardPageInput,
  dashboardPageMarker,
  dashboardPageTool,
  type DashboardPageRecord,
} from "./dashboard-page-contract"

const pageName = /^dashboard(?:-\d+)?\.html$/

export function dashboardPage(options: {
  directory: string
  sources: (sessionID: string) => Promise<Source[]>
  /** Why the rules or the administrator's policy deny writing this file of the folder, if they do. */
  denied: (call: ToolContext, file: string) => Promise<unknown>
}) {
  const write = async (call: ToolContext, wanted: string | null | undefined, html: string) => {
    const allow = async (name: string) => {
      const denied = await options.denied(call, name)
      if (denied) throw denied
    }
    const path = wanted?.trim() ? resolve(options.directory, wanted.trim()) : undefined
    const name = path && dirname(path) === resolve(options.directory) ? basename(path) : ""
    if (path && pageName.test(name) && (await own(path))) {
      await allow(name)
      if (await rewrite(path, html)) return { name, created: false }
    }
    for (let index = 1; ; index++) {
      const name = index === 1 ? "dashboard.html" : `dashboard-${index}.html`
      if (await present(join(options.directory, name))) continue
      await allow(name)
      const written = await writeFile(join(options.directory, name), html, { flag: "wx" }).then(
        () => true,
        (error: unknown) => {
          // Another call took the name first.
          if (code(error) === "EEXIST") return false
          throw failed(error)
        },
      )
      if (written) return { name, created: true }
    }
  }

  return {
    name: dashboardPageTool,
    description:
      "Build a dashboard for the user: one page with main numbers, charts and a table, saved in the conversation's folder and opened in the app. Describe what to show by the operation_id and column names of Loginom operations of this conversation; the tool takes the values from their replies, so never type values yourself. Use it instead of writing HTML. To change the page, call it again with page and the whole changed description. Numbers for your answer are in its reply.",
    input: DashboardPageInput,
    options: { codemode: false, permission: "edit" },
    execute: async (input: DashboardPageInput, call: ToolContext) => {
      const page = render(input, await options.sources(call.sessionID))
      const { name, created } = await write(call, input.page, page.html)
      const moved = created && !!input.page?.trim()
      const record: DashboardPageRecord = {
        version: 1,
        path: name,
        title: input.title,
        partial: page.partial,
        created,
        sha256: createHash("sha256").update(page.html).digest("hex"),
      }
      return {
        content: [
          `${created ? "Дашборд готов" : "Дашборд обновлён"}: [Открыть дашборд](${name})`,
          ...(moved
            ? [
                `«${input.page}» не страница этого инструмента или изменена вручную, она осталась как была. Это новая страница.`,
              ]
            : []),
          ...(page.kpis.length
            ? [
                `Главные числа: ${page.kpis.map((kpi) => `${kpi.label} — ${kpi.shown}${kpi.note ? ` (${kpi.note})` : ""}`).join("; ")}.`,
              ]
            : []),
          ...page.charts.map(
            (chart) =>
              `График «${chart.title}»${chart.series.length ? ` (${chart.series.join(" / ")})` : ""}: ${chart.points.join("; ") || "нет данных"}.`,
          ),
          `Построен по таблицам: ${page.sources.map((source) => `«${source.node}», строк: ${source.tables.map((table) => table.total).join(" и ")}`).join("; ")}.`,
          ...(page.partial ? ["В таблице на странице показаны не все строки, страница об этом говорит."] : []),
          `Числа для ответа бери отсюда. Правка: снова ${dashboardPageTool} с page: "${name}" и всем описанием.`,
        ].join("\n"),
        metadata: { [dashboardPageMarker]: record, createdFiles: created ? [name] : [] },
      }
    },
  }
}

function render(input: DashboardPageInput, sources: Source[]) {
  try {
    return renderDashboardPage(input, sources)
  } catch (error) {
    if (error instanceof DashboardPageError) throw new Tool.Error({ message: error.message })
    throw error
  }
}

const code = (error: unknown) => (error instanceof Error && "code" in error ? String(error.code) : "")
const failed = (error: unknown) =>
  new Tool.Error({
    message: `DASHBOARD_WRITE_FAILED: страница не записана в папку разговора (${code(error) || "ошибка диска"}). Скажи об этом пользователю: проверить место на диске и права на папку может только он.`,
  })

const present = (path: string) =>
  lstat(path).then(
    () => true,
    (error: unknown) => {
      if (code(error) === "ENOENT") return false
      throw failed(error)
    },
  )

/** Runs `use` on a regular file of a page's size; a link, a folder or a missing file has none. */
async function withFile<A>(path: string, flags: number, use: (file: Awaited<ReturnType<typeof open>>) => Promise<A>) {
  const found = await lstat(path).catch(() => undefined)
  if (!found?.isFile() || found.size > 5_000_000) return
  const file = await open(path, flags | (constants.O_NOFOLLOW ?? 0)).catch(() => undefined)
  if (!file) return
  return use(file).finally(() => file.close())
}
const own = (path: string) => withFile(path, constants.O_RDONLY, async (file) => isOwnPage(await file.readFile("utf8")))
/** Checked again on the open file: the person may have changed it while the rules were asked. */
const rewrite = (path: string, html: string) =>
  withFile(path, constants.O_RDWR, async (file) => {
    if (!isOwnPage(await file.readFile("utf8"))) return false
    const bytes = Buffer.from(html)
    // The old tail goes last: a disk without room leaves the file as long as it was.
    return file
      .write(bytes, 0, bytes.length, 0)
      .then(() => file.truncate(bytes.length))
      .then(
        () => true,
        (error: unknown) => {
          throw failed(error)
        },
      )
  })
