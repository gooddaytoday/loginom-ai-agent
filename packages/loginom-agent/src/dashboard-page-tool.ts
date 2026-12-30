// `dashboard_page`: writes the dashboard of an ordinary conversation into its folder. The person asked for this page, so
// it is written without the question about project files; a deny of the rules or of the administrator still stops it. It
// changes only a page of the same conversation that nobody has touched since: anything else keeps its place and name.
import { constants } from "node:fs"
import { lstat, open, writeFile } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { Tool } from "@opencode/schema/tool"
import { DashboardPageError, oneLine, pageOwner, quoted, renderDashboardPage, type Source } from "./dashboard-page"
import {
  DashboardPageInput,
  dashboardPageMarker,
  dashboardPageTool,
  type DashboardPageRecord,
} from "./dashboard-page-contract"

const pageName = /^dashboard(?:-\d+)?\.html$/

/** What stands under a page's name. */
type Found = "own" | "missing" | "changed" | "other" | "closed"
const kept: Record<Exclude<Found, "own" | "missing">, string> = {
  changed: "сделал не этот инструмент или её изменили вручную",
  other: "сделана в другом разговоре",
  closed: "закрыта для записи",
}

export function dashboardPage(options: {
  directory: string
  sources: (sessionID: string) => Promise<Source[]>
  /** Why the rules or the administrator's policy deny writing this file of the folder, if they do. */
  denied: (call: ToolContext, file: string) => Promise<unknown>
}) {
  const allow = async (call: ToolContext, name: string) => {
    const denied = await options.denied(call, name)
    if (denied) throw denied
  }
  /** Writes the page and says under which name, whether the file is new, and why the wanted one was left alone. */
  const write = async (call: ToolContext, wanted: string | undefined, html: string) => {
    const path = wanted ? resolve(options.directory, wanted) : ""
    const name = dirname(path) === resolve(options.directory) && pageName.test(basename(path)) ? basename(path) : ""
    let found = name ? await visit(path, call.sessionID) : undefined
    if (found === "own") {
      await allow(call, name)
      // Checked again on the open file: the person may have changed it while the rules were asked.
      found = await visit(path, call.sessionID, html)
      if (found === "own") return { name, created: false }
    }
    const note =
      !wanted || found === "missing"
        ? undefined
        : found
          ? `«${name}» ${kept[found]}: она осталась как была, это новая страница.`
          : `Страницы «${oneLine(wanted)}» у этого инструмента нет, это новая страница.`
    // A page that is gone is made again under its name.
    for (let index = found === "missing" ? 0 : 1; ; index++) {
      const free = index === 0 ? name : index === 1 ? "dashboard.html" : `dashboard-${index}.html`
      if (await present(join(options.directory, free))) continue
      await allow(call, free)
      const written = await writeFile(join(options.directory, free), html, { flag: "wx" }).then(
        () => true,
        (error: unknown) => {
          // Another call took the name first.
          if (code(error) === "EEXIST") return false
          throw failed(error)
        },
      )
      if (written) return { name: free, created: true, note }
    }
  }

  return {
    name: dashboardPageTool,
    description:
      "Build a dashboard for the user: one page with main numbers, charts and a table, saved in the conversation's folder and opened in the app. Describe what to show by the operation_id and column names of Loginom operations of this conversation; the tool takes the values from their replies, so never type values yourself. Use it instead of writing HTML. To change the page, call it again with page and the whole changed description. Numbers for your answer are in its reply.",
    input: DashboardPageInput,
    options: { codemode: false, permission: "edit" },
    execute: async (input: DashboardPageInput, call: ToolContext) => {
      const page = render(input, await options.sources(call.sessionID), call.sessionID)
      const { name, created, note } = await write(call, input.page?.trim(), page.html)
      const record: DashboardPageRecord = { version: 1, path: name, title: input.title, partial: page.partial }
      return {
        content: [
          `${created ? "Дашборд готов" : "Дашборд обновлён"}: [Открыть дашборд](${name})`,
          ...(note ? [note] : []),
          ...(page.kpis.length
            ? [
                `Главные числа: ${page.kpis
                  .map((kpi) => oneLine(`${kpi.label} — ${kpi.shown}${kpi.note ? ` (${kpi.note})` : ""}`))
                  .join("; ")}.`,
              ]
            : []),
          ...page.charts.map((chart) => {
            const series = chart.series.length ? ` (${chart.series.join(" / ")})` : ""
            const points = chart.points.map((point) => `${quoted(point.name)} — ${point.shown}`)
            return `${oneLine(`График «${chart.title}»${series}`)}: ${[...points, ...(chart.note ? [chart.note] : [])].join("; ") || "нет данных"}.`
          }),
          `Построен по таблицам: ${page.sources.map((source) => `${quoted(source.node)}, строк: ${source.tables.map((table) => table.total).join(" и ")}`).join("; ")}.`,
          ...(page.partial ? ["В таблице на странице показаны не все строки, страница об этом говорит."] : []),
          `Числа для ответа бери отсюда. Правка: снова ${dashboardPageTool} с page: "${name}" и всем описанием; другие названия столбцов — labels.`,
        ]
          // A unit such as «шт.» already ends the sentence.
          .map((line) => line.replace(/\.\.$/, "."))
          .join("\n"),
        metadata: { [dashboardPageMarker]: record, createdFiles: created ? [name] : [] },
      }
    },
  }
}

function render(input: DashboardPageInput, sources: Source[], conversation: string) {
  try {
    return renderDashboardPage(input, sources, conversation)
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

/** Finds what `path` holds; with `html`, a page of the conversation gets it as its new text. */
async function visit(path: string, conversation: string, html?: string): Promise<Found> {
  const stat = await lstat(path).catch((error: unknown) => {
    if (code(error) === "ENOENT") return
    throw failed(error)
  })
  if (!stat) return "missing"
  if (!stat.isFile() || stat.size > 5_000_000) return "changed"
  const file = await open(path, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0)).catch(() => undefined)
  if (!file) return "closed"
  try {
    const owner = pageOwner(await file.readFile("utf8"), conversation)
    if (owner !== "this") return owner ?? "changed"
    if (html === undefined) return "own"
    const bytes = Buffer.from(html)
    // The old tail goes last: a disk without room leaves the file as long as it was.
    await file.write(bytes, 0, bytes.length, 0)
    await file.truncate(bytes.length)
    return "own"
  } catch (error) {
    throw failed(error)
  } finally {
    await file.close()
  }
}
