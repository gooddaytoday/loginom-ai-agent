// The dashboard page of an ordinary conversation: a description plus the rows Loginom returned become one static HTML
// file. The description has no numbers, so the page cannot show one that Loginom did not return. Pure: the same input
// gives the same file. The values are untrusted data: every text is escaped, and the page runs no scripts.
import { createHash } from "node:crypto"
import { dashboardPageData, type DashboardPageInput } from "./dashboard-page-contract"
import { dashboardPageCss } from "./dashboard-page.css"

type Type = "integer" | "real" | "datetime" | "boolean" | "string"
/** `raw` is the exact value as Loginom gave it: numbers as decimal text, dates as local ISO. */
export type Cell = {
  type: Type
  raw: string | null
  hidden?: true
  /** A date whose calendar form did not arrive. */
  unread?: true
}
export type Column = { name: string; label: string; type: Type; /** What the page calls the column; the rules go by the names of Loginom. */ own?: string; /** Amounts of the column are shown without kopecks. */ whole?: boolean }
export type Table = {
  port: number
  columns: Column[]
  rows: Cell[][]
  total: number
  complete: boolean
  /** The execution the rows are of: reading it again gives the same rows. */
  run?: string
  /** The port gives variables, read as a table of one row. */
  variables?: true
}
/** `at` is when the rows were first received; `guid` and `package` tell the node from others with its name. */
export type Source = { id: string; node: string; at: number; tables: Table[]; guid?: string; package?: string }

type Chart = NonNullable<DashboardPageInput["charts"]>[number]
type Fact = { block: string; source: string; column: string; row: number; raw: string | null; shown: string }

export class DashboardPageError extends Error {}

const generator = `<meta name="generator" content="Loginom AI Agent dashboard 1">`
const seal = (html: string) => `<!--${createHash("sha256").update(html).digest("hex")}-->`

const owner = (conversation: string) =>
  `<meta name="loginom-conversation" content="${createHash("sha256").update(conversation).digest("hex").slice(0, 16)}">`

/** Whose page `html` is: of this conversation, of another one, or none that this tool made and nobody has changed. */
export function pageOwner(html: string, conversation: string) {
  const at = html.lastIndexOf("<!--")
  if (!html.includes(generator) || html.slice(at) !== seal(html.slice(0, at))) return
  return html.includes(owner(conversation)) ? "this" : "other"
}

/** Text from the data in a line of its own: it cannot begin another one in a reply to the model. */
export const oneLine = (text: string) => text.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim()
/** A name from the data, in quotes: what it says is not said by the tool. */
export const quoted = (text: string) =>
  JSON.stringify(text).replace(
    /[\u0085\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  )

const esc = (text: string) => text.toWellFormed().replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
/** JSON that is the same text for a parser of the page and for a model that reads the file. */
const plain = (json: string) => json.toWellFormed().replaceAll("&", "\\u0026").replaceAll("<", "\\u003c")
/** A description with a line for each field, number and chart: a reader of the file gets lines of a limited length. */
const lines = (value: object) =>
  `{\n${Object.entries(value)
    .filter(([, item]) => item !== undefined)
    .map(([name, item]) => {
      const text = Array.isArray(item)
        ? `[\n${item.map((one) => JSON.stringify(one)).join(",\n")}\n]`
        : JSON.stringify(item)
      return `${JSON.stringify(name)}:${text}`
    })
    .join(",\n")}\n}`
export const plural = (count: number, one: string, few: string, many: string) => {
  const form = new Intl.PluralRules("ru-RU").select(count)
  return `${integer(count)} ${form === "one" ? one : form === "few" ? few : many}`
}
const formats = new Map<string, Intl.NumberFormat>()
function format(options: Intl.NumberFormatOptions) {
  const key = JSON.stringify(options)
  const found = formats.get(key) ?? new Intl.NumberFormat("ru-RU", options)
  formats.set(key, found)
  return found
}
export const integer = (value: number | bigint) => format({ maximumFractionDigits: 0 }).format(value)

function number(value: number) {
  const size = Math.abs(value)
  if (size !== 0 && (size >= 1e15 || size < 1e-4)) {
    const [digits, power] = value.toExponential(2).split("e")
    const top = [...String(Number(power))].map((char) => (char === "-" ? "⁻" : "⁰¹²³⁴⁵⁶⁷⁸⁹"[Number(char)])).join("")
    return `${format({ maximumFractionDigits: 2 }).format(Number(digits))}·10${top}`
  }
  return format(size < 1 ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: 2 }).format(value)
}

const scales = [
  [1e12, "трлн"],
  [1e9, "млрд"],
  [1e6, "млн"],
  [1e3, "тыс."],
] as const

/** «{Выручка}» in a conclusion stands for the main number with that label. */
const reference = /\{([^{}]+)\}/g
/** The only digits a conclusion has of its own: «2026 год», «2025–2026 годы». */
const calendar = /(?<!\p{N})(?:(?:19|20)[0-9]{2}\s*[-–—]\s*)?(?:19|20)[0-9]{2}(?=\s*год(?:а|у|ом|е|ы|ов|ам|ами|ах)?(?!\p{L}))/gu
/** «5 м» is a number with its unit, not a name. */
const measure = /^[\p{N}\s.,]+\p{L}{1,4}\.?$/u
const cut = (text: string, word: string) =>
  text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "gu"), " ")
const isNumber = (type: Type) => type === "integer" || type === "real"
/** The number of a cell, or nothing for NULL, a hidden value and one that is not finite. */
function num(cell: Cell) {
  if (cell.raw === null || cell.hidden || !isNumber(cell.type)) return
  const value = Number(cell.raw)
  return Number.isFinite(value) ? value : undefined
}

const textMonth = /^\d{4}-(?:0[1-9]|1[0-2])$/
const named = (column: Column, words: string) =>
  new RegExp(`(?:^|[^\\p{L}])(?:${words})(?:$|[^\\p{L}])`, "iu").test(`${column.name} ${column.label}`)
const numbersOf = (table: Table, index: number) => table.rows.flatMap((row) => num(row[index]) ?? [])
const inPercents = (column: Column) => /%|процент|percent/iu.test(`${column.name} ${column.label}`)
/**
 * Whether the name of a column says that its values do not add up: an average, a rate or a share. Only clear words count,
 * and a word like «сумма» or «количество» wins: a wrong refusal would stop a right page.
 */
function averaged(column: Column) {
  const text = label(column)
  const parts = text.split("|")
  // Loginom names a calculated field «поле|функция».
  if (
    parts.length > 1 &&
    /^(?:среднее|медиана|минимум|максимум|average|avg|median|min|max)/iu.test(parts[parts.length - 1].trim())
  )
    return true
  if (
    /(?:^|[^\p{L}])(?:сумм\p{L}*|итог\p{L}*|всего|количеств\p{L}*|кол-во|числ\p{L}|sum|count|total)(?:$|[^\p{L}])/iu.test(
      text,
    )
  )
    return false
  return (
    /_(?:avg|average|mean|median)$/iu.test(column.name) ||
    /_(?:avg|average|mean|median)$/iu.test(text) ||
    /%|^(?:средн(?:ий|яя|ее|ие|его|ей|их)|медиана|доля|процент|курс|ставка|конверсия|рентабельность|коэффициент|average|avg|mean|median|percent|rate|ratio)(?:$|[^\p{L}])/iu.test(
      text,
    )
  )
}
const years = (table: Table, index: number) => {
  const sizes = table.rows.flatMap((row) => num(row[index]) ?? [])
  return (
    named(table.columns[index], "год|year") && sizes.length > 0 && sizes.every((size) => size >= 1000 && size < 3000)
  )
}
const months = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"]
const rate = /(?:^|[^\p{L}])(?:доля|курс|ставка|конверсия|рентабельность|маржинальность|коэффициент|rate|ratio|share)(?:$|[^\p{L}])/iu
/** «Без копеек» is about amounts: percents and small values such as rates keep their digits. */
const withoutKopecks = (column: Column, sizes: number[]) =>
  column.whole === true && !inPercents(column) && !rate.test(`${column.name} ${column.label}`) && sizes.some((size) => Math.abs(size) >= 100) && sizes.every((size) => Math.abs(size) < 1e15)
const shape = (table: Table, index: number) => {
  const cells = table.rows.map((row) => row[index]).filter((cell) => cell.raw !== null && !cell.hidden)
  const column = table.columns[index]
  const sizes = cells.flatMap((cell) => num(cell) ?? [])
  const different = (length: number) => new Set(cells.map((cell) => cell.raw!.slice(0, length))).size
  const rounded = withoutKopecks(column, sizes)
  return {
    rounded,
    // As much of the time as tells the values apart: to the minute, the second or the millisecond.
    precision: [16, 19].find((length) => different(length) === different(23)) ?? 23,
    // Years and codes are names, not amounts: no digit groups.
    plain: column.type === "integer" && (named(column, "id|код|code|номер|инн|кпп|№") || years(table, index)),
    // Money columns line up on two digits; fractions and very small values keep the significant digits of each.
    fixed:
      rounded ||
      sizes.every((size) => size === 0 || (Math.abs(size) >= 0.1 && Math.abs(size) < 1e15)) &&
      sizes.some((size) => size === 0 || Math.abs(size) >= 1),
    digits: !rounded && sizes.some((size) => !Number.isInteger(size)) ? 2 : 0,
  }
}
type Shape = ReturnType<typeof shape> & { period?: "year" | "month" }
/** Only an axis has periods: anywhere else the first of March is a day. */
function periodOf(table: Table, index: number): Shape["period"] {
  const dates = table.rows.flatMap((row) => row[index].raw ?? [])
  const every = (pattern: RegExp) => dates.length > 1 && dates.every((date) => pattern.test(date))
  // A package may keep the month as text, «2026-01», or as its number.
  const column = table.columns[index]
  if (column.type === "string")
    return named(column, "месяц\\p{L}{0,2}|month|период|period") && every(textMonth) ? "month" : undefined
  if (column.type === "integer")
    return [column.name, column.label].some((name) => /^(?:месяц|month|(?:номер|№) ?месяца)$/iu.test(name.trim())) &&
      every(/^(?:[1-9]|1[0-2])$/)
      ? "month"
      : undefined
  return every(/^\d{4}-01-01T00:00:00/) ? "year" : every(/-01T00:00:00/) ? "month" : undefined
}

/** What a reader sees for a cell; `like` makes a column's values look alike. */
function shown(cell: Cell, like?: Partial<Shape>) {
  if (cell.hidden) return "скрыто"
  if (cell.raw === null) return "—"
  if (cell.unread) return "не распознано"
  if (cell.type === "boolean") return cell.raw === "true" ? "Да" : "Нет"
  if (cell.type === "datetime") {
    const [, year, month, day] = /^(\d{4})-(\d\d)-(\d\d)T/.exec(cell.raw) ?? []
    if (!year) return cell.raw
    if (like?.period === "year") return year
    if (like?.period === "month") return `${months[Number(month) - 1]} ${year}`
    const time = cell.raw.slice(11, like?.precision ?? 16)
    // Loginom keeps a time of day as the time of its zero date.
    if (cell.raw.startsWith("1899-12-30T")) return time
    return `${day}.${month}.${year}${/^[0:.]+$/.test(cell.raw.slice(11)) ? "" : ` ${time}`}`
  }
  if (cell.type === "integer" && like?.period === "month") return months[Number(cell.raw) - 1]
  if (cell.type === "string" && like?.period === "month") return `${months[Number(cell.raw.slice(5)) - 1]} ${cell.raw.slice(0, 4)}`
  if (!isNumber(cell.type)) return cell.raw.length > 300 ? `${[...cell.raw].slice(0, 300).join("")}…` : cell.raw
  const value = num(cell)
  if (value === undefined) return cell.raw === "Infinity" ? "∞" : cell.raw === "-Infinity" ? "−∞" : "не число"
  if (like?.plain && Number.isInteger(value)) return cell.raw
  if (cell.type === "integer") return integer(BigInt(cell.raw))
  if (like?.fixed)
    return format({ minimumFractionDigits: like.digits, maximumFractionDigits: like.digits, signDisplay: "negative" }).format(value)
  return number(value)
}

function compact(value: number) {
  const [size, name] = scales.find(([size]) => Math.abs(value) >= size) ?? [1, ""]
  return Math.abs(value) >= 1e15
    ? number(value)
    : `${format({ maximumSignificantDigits: 3 }).format(value / size)} ${name}`
}
/** Characters that a tile must fit in one line: the whole of a short value, the longest word of a long one. */
const fitted = (text: string) => (text.length <= 16 ? text.length : Math.max(...text.split(" ").map((word) => word.length)))
/** «тыс. ₽» already counts in thousands: «1,5 млн тыс. ₽» would be read wrong. */
const scaled = (unit?: string | null) => /^(?:тыс|млн|млрд|трлн)/iu.test(unit?.trim() ?? "")
const withUnit = (text: string, unit?: string | null) => (unit?.trim() ? `${text} ${unit.trim()}` : text)
/** A cell with its unit; a missing or hidden value has none. */
const amount = (cell: Cell, like: Partial<Shape> | undefined, unit?: string | null) =>
  num(cell) === undefined ? shown(cell, like) : withUnit(shown(cell, like), unit)

const typeNames: Record<Type, string> = {
  integer: "целое число",
  real: "число",
  datetime: "дата",
  boolean: "да/нет",
  string: "текст",
}
const list = (columns: Column[]) =>
  columns
    .slice(0, 40)
    // A plain name reads as it is; any other has to be copied exactly.
    .map(
      (column) =>
        `${/^[\p{L}\p{N}_ .,%&/()|-]+$/u.test(column.name) ? column.name : quoted(column.name)} («${column.label || column.name}», ${typeNames[column.type]})`,
    )
    .join(", ") || "нет"
const describe = (source: Source) =>
  oneLine(
    `${source.id} — «${source.node}», ` +
      source.tables
        .map((table) => {
          const port = source.tables.length > 1 ? `порт ${table.port}${table.variables ? ", переменные" : ""}, ` : ""
          return `${port}строк: ${table.total}, колонки: ${list(table.columns)}`
        })
        .join("; "),
  )

/** `conversation` is the one that owns the page: only it may change the file later. */
export function renderDashboardPage(input: DashboardPageInput, read: Source[], conversation = "") {
  const problems: string[] = []
  const isColumn = (column: Column, name: string) => column.name === name || column.label === name
  // An exact name wins: a label may repeat the name of another column.
  const renamed = (table: Table, name: string) => {
    const exact = table.columns.filter((column) => column.name === name)
    return exact.length ? exact : table.columns.filter((column) => column.label === name)
  }
  // A unit says it of the column everywhere on the page: one value is never rounded in one place and exact in another.
  const percent = [
    ...(input.kpis ?? []).map((kpi) => ({ source: kpi.source, unit: kpi.unit, columns: [kpi.column] })),
    ...(input.charts ?? []).map((chart) => ({ source: chart.source, unit: chart.unit, columns: chart.values })),
  ].filter((block) => /^(?:%|процент)/iu.test(block.unit?.trim() ?? ""))
  const sources: Source[] = read.map((source) => ({
    ...source,
    tables: source.tables.map((table) => ({
      ...table,
      columns: table.columns.map((column) => ({
        ...column,
        own: input.labels?.find((item) => (item.source ?? source.id) === source.id && renamed(table, item.column).includes(column))?.label,
        whole:
          input.whole_numbers === true &&
          !percent.some((block) => block.source === source.id && block.columns.some((name) => isColumn(column, name))),
      })),
    })),
  }))
  // The sources a refusal lists with their columns, once for all wrong fields.
  const named = new Set<Source>()
  const refuse = (field: string, code: string, text: string) => {
    problems.push(`- ${field}: ${code}: ${oneLine(text)}`)
    return undefined
  }
  const used = new Map<string, Source>()
  const facts: Fact[] = []
  const shownTables = new Map<Table, Source>()
  /** Whether a number of the page lost its digits after the comma. */
  let rounding = false
  const roundsOff = (table: Table, index: number) =>
    shape(table, index).rounded && numbersOf(table, index).some((value) => !Number.isInteger(value))
  const conclusions = (input.conclusions ?? []).filter((text) => text.trim())

  /** The table of a field's `source` and the indexes of its columns, each by name or by an unambiguous label. */
  const open = (
    field: string,
    from: { source: string; port?: number | null },
    columns: [field: string, name: string][],
    numbers = false,
  ) => {
    const source = sources.find((item) => item.id === from.source)
    if (!source) {
      sources.slice(-8).forEach((item) => named.add(item))
      return refuse(
        `${field}.source`,
        "DASHBOARD_SOURCE_UNKNOWN",
        `в этом разговоре нет операции «${from.source}» с прочитанной таблицей`,
      )
    }
    const find = (table: Table, name: string) => {
      const exact = table.columns.findIndex((column) => column.name === name)
      if (exact >= 0) return exact
      const labelled = table.columns.flatMap((column, index) => (column.label === name ? [index] : []))
      return labelled.length === 1 ? labelled[0] : -1
    }
    const ported = source.tables.filter((table) => from.port == null || table.port === from.port)
    const ports = [...new Set(source.tables.map((table) => table.port))]
    if (!ported.length)
      return refuse(
        `${field}.port`,
        "DASHBOARD_PORT_UNKNOWN",
        `у операции нет таблицы на порту ${from.port}, есть порт ${ports.join(" и ")}`,
      )
    const fitting = ported.filter((table) => columns.every(([, name]) => find(table, name) >= 0))
    const choice = fitting.length ? fitting : ported
    // A node can give a table and variables under one number: the main numbers are variables, the rest are rows.
    const alike = choice.every((table) => table.port === choice[0].port)
    const table = choice.length > 1 && alike ? choice.find((table) => !!table.variables === numbers) : choice[0]
    if (!table || (choice.length > 1 && !alike)) {
      named.add(source)
      return refuse(
        `${field}.port`,
        "DASHBOARD_PORT_REQUIRED",
        `у операции несколько таблиц, укажи порт: ${ports.join(" или ")}`,
      )
    }
    const indexes = columns.map(([at, name]) => {
      const index = find(table, name)
      if (index < 0) {
        const alike = table.columns.flatMap((column) => (column.label === name ? [column.name] : []))
        refuse(
          `${field}.${at}`,
          "DASHBOARD_COLUMN_UNKNOWN",
          alike.length
            ? `подпись «${name}» у нескольких колонок, назови одну по имени: ${alike.join(" или ")}`
            : `нет колонки «${name}»`,
        )
      }
      return index
    })
    if (indexes.includes(-1)) {
      named.add(source)
      return
    }
    const newer = newerThan(source, table)
    if (newer) {
      named.add(newer)
      return refuse(
        `${field}.source`,
        "DASHBOARD_SOURCE_OUTDATED",
        `узел «${source.node}» с тех пор посчитан заново, его строки — в операции «${newer.id}»`,
      )
    }
    used.set(source.id, source)
    shownTables.set(table, source)
    return { source, table, indexes }
  }
  /** The operation that has the rows of a later run of the same node and port, a whole one if there is any. */
  const newerThan = (source: Source, table: Table) => {
    const later = sources.slice(sources.indexOf(source) + 1).flatMap((item) =>
      item.guid !== undefined &&
      item.guid === source.guid &&
      // A package copied as a file keeps the GUIDs of its nodes.
      !(item.package && source.package && item.package !== source.package)
        ? item.tables
            .filter((other) => other.port === table.port && other.variables === table.variables)
            .map((other) => ({ item, table: other }))
        : [],
    )
    const last = later.at(-1)
    if (!last?.table.run || !table.run || last.table.run === table.run) return
    return (later.findLast((other) => other.table.run === last.table.run && other.table.complete) ?? last).item
  }
  const numeric = (field: string, source: Source, table: Table, index: number) => {
    const column = table.columns[index]
    if (isNumber(column.type)) return true
    named.add(source)
    refuse(field, "DASHBOARD_COLUMN_NOT_NUMERIC", `в колонке «${column.name}» ${typeNames[column.type]}, а нужно число`)
    return false
  }
  /** A number or a chart over a part of the rows would be wrong, so only the table may be partial. */
  const whole = (field: string, table: Table) => {
    if (table.complete) return true
    const next =
      table.total <= 100
        ? "Прочитай узел ещё раз с sample_rows: 100 и передай операцию чтения. Если снова пришли не все строки, посчитай"
        : "Посчитай"
    refuse(
      `${field}.source`,
      "DASHBOARD_SOURCE_PARTIAL",
      `прочитано строк: ${table.rows.length} из ${table.total}, итог по части строк неверен. ${next} итоги узлом transform.group_data (главные числа — variables.from_table) и передай их операцию`,
    )
    return false
  }

  /** What Loginom could not calculate or hid is not zero: a sum over the rest would pass for the whole one. */
  const summable = (field: string, table: Table, index: number) => {
    const column = table.columns[index]
    const all = numbersOf(table, index).reduce((sum, value) => sum + value, 0)
    // Shares of one whole do add up, to one or to a hundred percent.
    const parts =
      /доля|%|процент|percent/iu.test(label(column)) && [1, 100].some((size) => Math.abs(all / size - 1) < 0.011)
    if (averaged(column) && !parts) {
      refuse(
        field,
        "DASHBOARD_NOT_ADDITIVE",
        `«${label(column)}» — среднее, доля или ставка, такие значения не складываются. Посчитай показатель по всем строкам узлом variables.from_table или сравни значения через bars`,
      )
      return false
    }
    const lost = table.rows.filter((row) => row[index].raw !== null && num(row[index]) === undefined).length
    if (!lost) return true
    refuse(
      field,
      "DASHBOARD_NOT_A_NUMBER",
      `в колонке «${table.columns[index].name}» не числа или скрытые значения: ${lost} из ${table.rows.length}, сумма и доли по остальным неверны. Исправь их в Loginom узлом transform.calculator или покажи значения через bars`,
    )
    return false
  }

  /** A full read gives dates as stored bytes: nothing can be ordered or named by them. */
  const legible = (field: string, table: Table, index: number) => {
    if (!table.rows.some((row) => row[index].unread)) return true
    refuse(
      field,
      "DASHBOARD_DATE_UNREADABLE",
      `даты колонки «${table.columns[index].name}» пришли без календарного вида. Прочитай узел через loginom_dock_node_read без read.coverage и передай операцию чтения`,
    )
    return false
  }
  const percents = (field: string, unit: string | null | undefined, table: Table, index: number) => {
    const found = numbersOf(table, index)
    if (!/^(?:%|процент)/iu.test(unit?.trim() ?? "") || inPercents(table.columns[index])) return
    if (!found.some(Boolean) || found.some((value) => Math.abs(value) > 1)) return
    refuse(
      field,
      "DASHBOARD_UNIT_PERCENT",
      `значения колонки «${table.columns[index].name}» от −1 до 1 — это доли единицы, а не проценты. Умножь их на 100 узлом transform.calculator или убери единицу`,
    )
  }

  const kpis = (input.kpis ?? []).flatMap((kpi, position) => {
    const field = `kpis[${position}]`
    const found = open(field, kpi, [["column", kpi.column]], true)
    if (!found) return []
    const { source, table, indexes } = found
    const [index] = indexes
    const take = kpi.take ?? "only"
    if (take === "sum" && !numeric(`${field}.column`, source, table, index)) return []
    if (!whole(field, table)) return []
    if (take === "sum" && !summable(`${field}.column`, table, index)) return []
    percents(`${field}.unit`, kpi.unit, table, index)
    if (!table.rows.length)
      return [{ label: kpi.label, shown: "Нет данных", note: undefined, big: "—", small: ["Нет данных"], missing: true }]
    if (take === "only" && table.rows.length > 1)
      return (
        refuse(
          `${field}.take`,
          "DASHBOARD_KPI_NOT_SINGLE",
          `в таблице ${plural(table.rows.length, "строка", "строки", "строк")}, а нужно одно число. Укажи take: first, last или sum либо посчитай итог узлом variables.from_table и передай его операцию`,
        ) ?? []
      )
    if (!legible(`${field}.column`, table, index)) return []
    const byDate = take === "first" || take === "last"
    if (byDate && timeOf(table) >= 0 && !legible(`${field}.take`, table, timeOf(table))) return []
    const edge = byDate ? edgeOf(table, take, index) : undefined
    if (edge && edge.same > 1)
      return (
        refuse(
          `${field}.take`,
          "DASHBOARD_KPI_NOT_SINGLE",
          `на ${edge.name} приходится ${plural(edge.same, "строка", "строки", "строк")}, а нужна одна. Посчитай итог по датам узлом transform.group_data и передай его операцию`,
        ) ?? []
      )
    const row = edge?.row ?? 0
    const cell = take === "sum" ? total(table, index) : table.rows[row][index]
    const value = num(cell)
    const rounded = value !== undefined && (shape(table, index).rounded || withoutKopecks(table.columns[index], [value]))
    if (rounded && !Number.isInteger(value)) rounding = true
    // Amounts have two digits after the comma or none.
    const like = {
      plain: take !== "sum" && shape(table, index).plain,
      fixed: rounded || (value !== undefined && Math.abs(value) >= 1000 && Math.abs(value) < 1e15),
      digits: rounded || Number.isInteger(value) ? 0 : 2,
    }
    const text = shown(cell, like)
    const short =
      value !== undefined && Math.abs(value) >= 1e6 && !like.plain && !scaled(kpi.unit) ? compact(value) : text
    const note = edge?.name ?? (take === "sum" && empty(table, index) ? without(empty(table, index)) : undefined)
    facts.push({
      block: kpi.label,
      source: source.id,
      column: table.columns[index].name,
      row: take === "sum" ? -1 : row,
      raw: cell.raw,
      shown: text,
    })
    return [
      {
        label: kpi.label,
        shown: amount(cell, like, kpi.unit),
        big: value === undefined ? text : withUnit(short, kpi.unit),
        missing: cell.raw === null || !!cell.hidden || !!cell.unread || (isNumber(cell.type) && value === undefined),
        note,
        small: [...(note ? [note] : []), ...(short === text ? [] : [withUnit(text, kpi.unit)])],
      },
    ]
  })

  const charts = (input.charts ?? []).flatMap((chart, position) => {
    const field = `charts[${position}]`
    const found = open(field, chart, [
      ["category", chart.category],
      ...chart.values.map((name, index): [string, string] => [`values[${index}]`, name]),
    ])
    if (!found) return []
    const { source, table, indexes } = found
    const [category, ...values] = indexes
    if (chart.kind === "share" && values.length > 1)
      refuse(`${field}.values`, "DASHBOARD_SHARE_SINGLE", "доли считаются по одной колонке, для нескольких возьми bars")
    if (!values.map((index, at) => numeric(`${field}.values[${at}]`, source, table, index)).every(Boolean)) return []
    if (!whole(field, table)) return []
    values.forEach((index) => percents(`${field}.unit`, chart.unit, table, index))
    if (chart.kind === "share" && !summable(`${field}.values[0]`, table, values[0])) return []
    if (chart.kind === "share" && table.rows.some((row) => (num(row[values[0]]) ?? 0) < 0))
      refuse(
        `${field}.kind`,
        "DASHBOARD_SHARE_NEGATIVE",
        "есть отрицательные значения, доли по ним не считаются: возьми bars",
      )
    if (!legible(`${field}.category`, table, category)) return []
    const seen = new Set<string | null>()
    const repeated = table.rows.find((row) => seen.has(row[category].raw) || !seen.add(row[category].raw))
    if (repeated)
      refuse(
        `${field}.category`,
        "DASHBOARD_CATEGORY_REPEATED",
        `значение «${shown(repeated[category])}» встречается несколько раз. Возьми колонку, где значения не повторяются, или сгруппируй таблицу по ней узлом transform.group_data`,
      )
    values.forEach((index) => {
      const like = shape(table, index)
      table.rows.forEach((row, at) =>
        facts.push({
          block: chart.title,
          source: source.id,
          column: table.columns[index].name,
          row: at,
          raw: row[index].raw,
          shown: shown(row[index], like),
        }),
      )
    })
    // Series of one chart have the same digits: one that keeps them keeps them for all.
    if (values.every((index) => shape(table, index).digits === 0) && values.some((index) => roundsOff(table, index))) rounding = true
    return [chartCard(chart, table, category, values)]
  })

  const wanted = input.table
  const order = wanted?.order
  const opened =
    wanted &&
    open("table", wanted, [
      ...(wanted.columns ?? []).map((name, index): [string, string] => [`columns[${index}]`, name]),
      ...(order ? [["order.column", order.column] as [string, string]] : []),
    ])
  const by = order && opened ? opened.indexes.pop() : undefined
  if (opened && by !== undefined) {
    const column = opened.table.columns[by]
    if (!opened.table.complete)
      refuse(
        "table.order",
        "DASHBOARD_ORDER_PARTIAL",
        "прочитаны не все строки, порядок был бы неверным. Отсортируй узлом transform.sorting и передай его операцию или убери table.order",
      )
    else if (
      legible("table.order.column", opened.table, by) &&
      column.type === "string" &&
      opened.table.rows.some(({ [by]: cell }) => /^[\p{N}\s.,:/+−-]*\p{N}[\p{N}\s.,:/+−-]*$/u.test(cell.raw ?? "") && !/^\d{4}-\d\d(?:-\d\d)?$/.test(cell.raw!))
    )
      refuse(
        "table.order",
        "DASHBOARD_ORDER_TEXT",
        `в колонке «${column.name}» числа или даты записаны текстом, порядок был бы неверным. Возьми колонку с числом или датой или убери table.order`,
      )
    opened.table = { ...opened.table, rows: inOrder(opened.table.rows, by, order?.direction === "asc") }
  }
  const rows = opened && (opened.indexes.length ? opened.indexes : opened.table.columns.map((_, index) => index))
  const partial = !!opened && !opened.table.complete
  if (opened && opened.table.total > 0 && !opened.table.rows.length)
    refuse(
      "table.source",
      "DASHBOARD_SOURCE_PARTIAL",
      `прочитано строк: 0 из ${opened.table.total}. Прочитай узел с sample_rows: 100 и передай операцию чтения`,
    )

  if (opened && rows) rows.every((index) => legible("table.source", opened.table, index))
  if (opened && rows?.some((index) => roundsOff(opened.table, index))) rounding = true

  // A refused block has no table here, and what it shows cannot be told from a mistake: its own refusal comes first.
  if (!problems.length) {
    // Texts of the shown tables may have digits of their own: «Магазин 12».
    const words = [...shownTables.keys()]
      .flatMap((table) => table.rows.flat())
      .flatMap((cell) =>
        cell.type === "string" && cell.raw && /\p{N}/u.test(cell.raw) && /\p{L}/u.test(cell.raw) && !measure.test(cell.raw.trim())
          ? [cell.raw.trim()]
          : [],
      )
      .toSorted((a, b) => b.length - a.length)
    const labels = (input.kpis ?? []).map((kpi) => kpi.label.trim())
    conclusions.forEach((text, index) => {
      const field = `conclusions[${index}]`
      for (const [, inside] of text.matchAll(reference)) {
        const name = inside.trim()
        const count = labels.filter((item) => item === name).length
        if (!count)
          refuse(
            field,
            "DASHBOARD_CONCLUSION_UNKNOWN",
            `нет главного числа ${quoted(name)}. В скобках — название из kpis: ${labels.map(quoted).join(", ") || "пока ни одного"}`,
          )
        else if (count > 1)
          refuse(field, "DASHBOARD_CONCLUSION_AMBIGUOUS", `главных чисел с названием ${quoted(name)} несколько, назови их по-разному`)
        else if (kpis.some((kpi) => kpi.label.trim() === name && kpi.missing))
          refuse(field, "DASHBOARD_CONCLUSION_EMPTY", `у главного числа ${quoted(name)} нет значения, напиши вывод без него`)
      }
      if (/[{}]/.test(text.replace(reference, "")))
        refuse(field, "DASHBOARD_CONCLUSION_UNKNOWN", "в фигурных скобках стоит только название главного числа: {название}")
      const own = words.reduce(cut, text.replace(reference, " ")).replace(calendar, "")
      if (/\p{N}/u.test(own))
        refuse(
          field,
          "DASHBOARD_CONCLUSION_NUMBER",
          "числа на странице берутся только из таблиц. Добавь число в kpis и назови его в выводе в скобках: {название}, или напиши вывод словами. Год пиши со словом «год»",
        )
    })

    input.labels?.forEach((item, index) => {
      const tables = [...shownTables].flatMap(([table, source]) => ((item.source ?? source.id) === source.id ? [table] : []))
      const meanings = [...new Set(tables.flatMap((table) => renamed(table, item.column).map(label)))]
      // Nothing was opened: the refusals of the blocks come first.
      if (!meanings.length && tables.length)
        refuse(
          `labels[${index}]`,
          "DASHBOARD_LABEL_UNKNOWN",
          `в таблицах этой страницы нет колонки «${item.column}», есть: ${[...new Set(tables.flatMap((table) => table.columns.map(label)))].map((name) => `«${name}»`).join(", ")}`,
        )
      if (meanings.length > 1)
        refuse(
          `labels[${index}]`,
          "DASHBOARD_LABEL_AMBIGUOUS",
          `колонка «${item.column}» значит в таблицах страницы разное. Назови её в column подписью: ${meanings.map((name) => `«${name}»`).join(" или ")}`,
        )
    })
  }

  if (!input.kpis?.length && !input.charts?.length && !wanted)
    refuse("kpis, charts, table", "DASHBOARD_EMPTY", "нечего показать: опиши хотя бы одно число, график или таблицу")
  if (problems.length)
    throw new DashboardPageError(
      [
        "DASHBOARD_PAGE_REJECTED: страница не записана. Исправь названные поля и вызови dashboard_page снова.",
        ...problems,
        ...(named.size
          ? ["Операции с таблицами в этом разговоре:", ...[...named].map((source) => `- ${describe(source)}`)]
          : []),
        ...(sources.length
          ? []
          : ["Таблиц в разговоре ещё нет. Сначала прочитай строки узла через loginom_dock_node_read."]),
      ].join("\n"),
    )

  const { page: _, ...description } = input
  const data = {
    version: 1,
    description,
    sources: [...used.values()].map((source) => ({ id: source.id, node: source.node })),
    shown: facts,
    ...(opened &&
      rows && {
        table: {
          source: opened.source.id,
          columns: rows.map((index) => opened.table.columns[index].name),
          rows: opened.table.rows.map((row) => rows.map((index) => row[index].raw)),
        },
      }),
  }
  const json = `{\n${Object.entries(data)
    .map(
      ([name, value]) =>
        `${JSON.stringify(name)}:${name === "description" ? lines(description) : JSON.stringify(value)}`,
    )
    .join(",\n")}\n}`
  const columns = kpis.length > 5 ? 3 : kpis.length
  const body = [
    `<header><h1>${esc(input.title)}</h1>${input.subtitle?.trim() ? `<p class="sub">${esc(input.subtitle)}</p>` : ""}${
      conclusions.length ? `<ul class="lead">${conclusions.map((text) => `<li>${esc(text.replace(reference, (_, name) => kpis.find((kpi) => kpi.label.trim() === name.trim())?.shown ?? ""))}</li>`).join("")}</ul>` : ""
    }</header>`,
    kpis.length &&
      `<dl class="kpis" style="--n:${columns};--c:${Math.max(...kpis.map((kpi) => fitted(kpi.big)))}">${kpis
        .map(
          (kpi) =>
            `<div><dt>${esc(kpi.label)}</dt><dd><b>${esc(kpi.big)}</b>${kpi.small
              .map((text) => `<small>${esc(text)}</small>`)
              .join("")}</dd></div>`,
        )
        .join("")}</dl>`,
    charts.length && `<div class="charts">${charts.map((chart) => chart.html).join("")}</div>`,
    opened && rows && tableCard(wanted.title?.trim() || "Таблица", opened.table, rows),
    ...(input.notes ?? []).filter((note) => note.trim()).map((note) => `<p class="hint">${esc(note)}</p>`),
    rounding && `<p class="hint">Суммы округлены до целых, поэтому итог может отличаться от сложения строк.</p>`,
    `<p class="hint">${esc(origin([...used.values()]))}</p>`,
  ]
  const html =
    `<!doctype html>\n<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `${generator}${owner(conversation)}<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">` +
    `<title>${esc(input.title)}</title><style>${dashboardPageCss}</style></head><body><main>${body.filter(Boolean).join("\n")}</main>` +
    `<template id="${dashboardPageData}">${plain(json)}</template></body></html>\n`
  return {
    html: html + seal(html),
    partial,
    kpis: kpis.map(({ label, shown, note }) => ({ label, shown, ...(note && { note }) })),
    charts: charts.map(({ html: _, ...chart }) => chart),
    sources: [...used.values()],
  }
}

const empty = (table: Table, index: number) => table.rows.filter((row) => row[index].raw === null).length
const without = (rows: number) => `без ${plural(rows, "строки", "строк", "строк")}, где значения нет`

/** The column that places the rows in time: dates, or whole years. */
const timeOf = (table: Table) => {
  const dates = table.columns.findIndex((column) => column.type === "datetime")
  if (dates >= 0) return dates
  const year = table.columns.findIndex((_, at) => years(table, at))
  // The number of a month says nothing without its year.
  const months = table.columns.findIndex(
    (column, at) => (column.type === "string" || (column.type === "integer" && year < 0)) && periodOf(table, at) === "month",
  )
  return months >= 0 ? months : year
}

/**
 * The row of «first» and «last»: by its dates or years when the table has them, as the chart beside it is drawn, else by
 * its place. `name` says which row it is, `same` how many rows share the date.
 */
function edgeOf(table: Table, take: "first" | "last", index: number) {
  const time = timeOf(table)
  const key = (row: Cell[]) => (time < 0 ? "" : row[time].raw!.padStart(4, "0"))
  const rows = table.rows.map((row, at) => ({ row, at })).filter(({ row }) => time < 0 || row[time].raw !== null)
  // Dates are ISO texts and years have four digits, so both compare as texts.
  if (time >= 0) rows.sort((a, b) => (key(a.row) < key(b.row) ? -1 : key(a.row) > key(b.row) ? 1 : 0))
  const found = (take === "first" ? rows[0] : rows[rows.length - 1]) ?? { row: table.rows[0], at: 0 }
  const others = table.columns.map((_, at) => at).filter((at) => at !== index)
  const text = others.find((at) => table.columns[at].type === "string" && found.row[at].raw?.trim())
  const code = others.find((at) => table.columns[at].type === "integer" && found.row[at].raw !== null)
  const name =
    time >= 0
      ? shown(found.row[time], {
          ...shape(table, time),
          plain: true,
          ...(table.columns[time].type !== "datetime" && { period: periodOf(table, time) }),
        })
      : text !== undefined
        ? shown(found.row[text])
        : code !== undefined
          ? `${drawn(table.columns[code])}: ${shown(found.row[code], { plain: true })}`
          : `строка ${found.at + 1} из ${table.rows.length}`
  return { row: found.at, name, same: time < 0 ? 1 : rows.filter(({ row }) => key(row) === key(found.row)).length }
}

/** The sum over a whole table; integers stay exact. */
function total(table: Table, index: number): Cell {
  const cells = table.rows.map((row) => row[index]).filter((cell) => num(cell) !== undefined)
  if (!cells.length) return { type: table.columns[index].type, raw: null }
  return table.columns[index].type === "integer"
    ? { type: "integer", raw: String(cells.reduce((sum, cell) => sum + BigInt(cell.raw!), 0n)) }
    : { type: "real", raw: String(cells.reduce((sum, cell) => sum + num(cell)!, 0)) }
}

function origin(sources: Source[]) {
  const times = sources.map((source) => source.at)
  const span = new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "shortOffset",
  }).formatRange(Math.min(...times), Math.max(...times))
  return `Данные Loginom: ${[...new Set(sources.map((source) => `«${source.node}»`))].join(", ")} · получены ${span}`
}

function rowsTable(columns: { label: string; type: Type }[], rows: string[][]) {
  const kind = (index: number) =>
    isNumber(columns[index].type) ? ` class="n"` : columns[index].type === "string" ? ` class="t"` : ""
  return (
    `<table><thead><tr>${columns.map((column, index) => `<th scope="col"${kind(index)}>${esc(column.label)}</th>`).join("")}</tr></thead>` +
    `<tbody>${rows.map((row) => `<tr>${row.map((text, index) => `<td${kind(index)}>${esc(text)}</td>`).join("")}</tr>`).join("")}</tbody></table>`
  )
}
const scroll = (label: string, html: string) =>
  `<div class="scroll" tabindex="0" role="region" aria-label="${esc(label)}">${html}</div>`
const none = `<p class="none">Нет данных</p>`
const label = (column: Column) => column.label.trim() || column.name
const drawn = (column: Column) => column.own ?? label(column)
/** The labels of columns shown together; equal ones get the names of their columns. */
const labelsOf = (table: Table, indexes: number[]) => {
  const labels = indexes.map((index) => drawn(table.columns[index]))
  return labels.map((text, at) =>
    labels.indexOf(text) === labels.lastIndexOf(text) ? text : `${text} (${table.columns[indexes[at]].name})`,
  )
}

/** Rows by one column; values that are missing or hidden stay last either way. */
function inOrder(rows: Cell[][], by: number, ascending: boolean) {
  const empty = (cell: Cell) => cell.raw === null || !!cell.hidden || (isNumber(cell.type) && num(cell) === undefined)
  return rows.toSorted((a, b) => {
    const [left, right] = [a[by], b[by]]
    if (empty(left) || empty(right)) return Number(empty(left)) - Number(empty(right))
    const [x, y] = [num(left), num(right)]
    const less = x !== undefined && y !== undefined ? x - y : left.raw!.localeCompare(right.raw!, "ru")
    return ascending ? less : -less
  })
}

function tableCard(title: string, table: Table, columns: number[]) {
  const like = columns.map((index) => shape(table, index))
  const labels = labelsOf(table, columns)
  const part = table.complete
    ? ""
    : `<p class="part">Показаны не все строки: ${integer(table.rows.length)} из ${integer(table.total)}</p>`
  const body = table.rows.length
    ? scroll(
        title,
        rowsTable(
          columns.map((index, at) => ({ label: labels[at], type: table.columns[index].type })),
          table.rows.map((row) => columns.map((index, at) => shown(row[index], like[at]))),
        ),
      )
    : none
  return `<section class="card long"><h2>${esc(title)}</h2>${part}${body}</section>`
}

/** `axis` is the short name of a point under a chart, `name` the exact one everywhere else. */
type Point = { name: string; axis: string; at: Cell; cells: Cell[] }

function chartCard(chart: Chart, table: Table, category: number, values: number[]) {
  const names = shape(table, category)
  const shapes = values.map((index) => shape(table, index))
  // Series of one chart are read side by side: the same digits in all.
  const digits = Math.max(...shapes.map((item) => item.digits))
  const like = shapes.map((item) => ({ ...item, digits, fixed: shapes.every((other) => other.fixed) }))
  const text = (cell: Cell, at: number) => amount(cell, like[at], chart.unit)
  const points = ordered(
    chart,
    table.columns[category].type,
    table.rows.map((row): Point => {
      const { raw } = row[category]
      const nothing = raw === null ? "(нет значения)" : raw.trim() ? undefined : "(пустой текст)"
      const name = (like: Partial<Shape>) => nothing ?? shown(row[category], { ...like, plain: true })
      return {
        name: name(names),
        axis: name({ ...names, period: periodOf(table, category) }),
        at: row[category],
        cells: values.map((index) => row[index]),
      }
    }),
  )
  const series = labelsOf(table, values)
  const filled = points.filter((point) => point.cells.some((cell) => num(cell) !== undefined))
  const legend =
    series.length > 1 && filled.length > 1
      ? `<ul class="legend">${series.map((name, at) => `<li><i class="c${at + 1}"></i>${esc(name)}</li>`).join("")}</ul>`
      : ""
  const gaps = chart.kind === "share" ? empty(table, values[0]) : 0
  const card = (html: string) => ({
    title: chart.title,
    series: series.length > 1 ? series : [],
    html: `<section class="card"><h2>${esc(chart.title)}</h2>${legend}${html}</section>`,
    points: summary(chart, filled).map((point) => ({ name: point.name, shown: point.cells.map(text).join(" / ") })),
    ...(gaps && { note: without(gaps) }),
  })
  if (!filled.length) return card(none)
  // One value is a number, not a chart.
  if (points.length === 1)
    return card(
      `<div class="one">${points[0].cells
        .map(
          (cell, at) =>
            `<p><b>${esc(text(cell, at))}</b><small>${esc(series.length > 1 ? `${series[at]}, ${points[0].name}` : points[0].name)}</small></p>`,
        )
        .join("")}</div>`,
    )
  const sum = filled.reduce((all, point) => all + (num(point.cells[0]) ?? 0), 0)
  const share = (value: number) => {
    const part = (value / sum) * 100
    return part > 0 && part < 0.1 ? "< 0,1 %" : `${format({ maximumFractionDigits: 1 }).format(part)} %`
  }
  const shares = chart.kind === "share" && sum > 0
  const top =
    chart.kind === "line" ? points.length : (chart.top ?? (byValue(chart, table.columns[category].type) ? 12 : 31))
  // By size without the sign: the largest losses matter as much as the largest gains.
  const size = (point: Point) => Math.max(...point.cells.map((cell) => Math.abs(num(cell) ?? -1)))
  const largest = new Set(
    (byValue(chart, table.columns[category].type) ? points.toSorted((a, b) => size(b) - size(a)) : points).slice(
      0,
      top,
    ),
  )
  // A tail of one is shown as itself.
  const cut = points.length > top + 1 ? points.filter((point) => largest.has(point)) : points
  const rest = points.filter((point) => !cut.includes(point))
  const numbers =
    `<details class="${rest.length ? "more" : "same"}"><summary>Числа</summary>` +
    scroll(
      `Числа: ${chart.title}`,
      rowsTable(
        [
          {
            label: drawn(table.columns[category]),
            type: table.columns[category].type === "string" ? "string" : "datetime",
          },
          ...series.map((name) => ({
            label: chart.unit?.trim() ? `${name}, ${chart.unit.trim()}` : name,
            type: "real" as const,
          })),
          ...(shares ? [{ label: "Доля", type: "real" as const }] : []),
        ],
        points.map((point) => [
          point.name,
          ...point.cells.map((cell, at) => shown(cell, like[at])),
          ...(shares ? [num(point.cells[0]) === undefined ? "—" : share(num(point.cells[0])!)] : []),
        ]),
      ),
    ) +
    `</details>`
  if (chart.kind === "line")
    return card(line(points, series, text, table.columns[category].type === "datetime", scaled(chart.unit)) + numbers)
  if (!shares) {
    const more = rest.length
      ? `<p class="hint">Ещё ${integer(rest.length)} не ${rest.length === 1 ? "показано" : "показаны"} на графике, они есть в «Числах».</p>`
      : ""
    return card(bars(cut, text, chart.unit) + more + numbers)
  }
  const left = rest.reduce((all, point) => all + (num(point.cells[0]) ?? 0), 0)
  const parts = [
    ...cut.map((point) => ({
      name: point.axis,
      value: num(point.cells[0]),
      title: text(point.cells[0], 0),
      color: "c1",
    })),
    ...(rest.length
      ? [{ name: `Ещё ${integer(rest.length)}`, value: left, title: withUnit(number(left), chart.unit), color: "rest" }]
      : []),
  ]
  const width = Math.max(...parts.map((part) => (part.value === undefined ? 1 : share(part.value).length)))
  return card(
    `<dl class="bars" style="--v:${width + 1}ch">${parts
      .map(
        (part) =>
          `<div title="${esc(`${part.name}: ${part.title}`)}"><dt>${esc(part.name)}</dt><dd><span class="whole">${part.value ? `<i class="${part.color}" style="left:0;width:${percent(part.value / sum)}%"></i>` : ""}</span><b>${part.value === undefined ? "—" : esc(share(part.value))}</b></dd></div>`,
      )
      .join("")}</dl>${gaps ? `<p class="hint">Доли посчитаны ${without(gaps)}.</p>` : ""}${numbers}`,
  )
}

const percent = (part: number) => Number((part * 100).toFixed(3))
const byValue = (chart: Chart, type: Type) =>
  chart.kind !== "line" && (chart.order ? chart.order === "value" : type === "string" || type === "boolean")

function ordered(chart: Chart, type: Type, points: Point[]) {
  if (byValue(chart, type))
    return points.toSorted((a, b) => (num(b.cells[0]) ?? -Infinity) - (num(a.cells[0]) ?? -Infinity) || 0)
  if (chart.order === "source" || type === "boolean" || (type === "string" && !points.every(({ at }) => at.raw === null || textMonth.test(at.raw))))
    return points
  // Dates and numbers have one natural order, whatever the order of the rows. A row without one is in «Числа» only.
  const key = (point: Point) =>
    point.at.raw === null
      ? Infinity
      : type === "datetime"
        ? Date.parse(`${point.at.raw}Z`)
        : Number(type === "string" ? point.at.raw.replace("-", "") : point.at.raw)
  return points.toSorted((a, b) => key(a) - key(b) || 0)
}

/** What the answer may say about a chart: the largest values and losses, or the ends and the peak of a line. */
function summary(chart: Chart, points: Point[]) {
  if (chart.kind !== "line") {
    const losses = points.filter((point) => (num(point.cells[0]) ?? 0) < 0)
    return points.length > 3 && losses.length ? [...points.slice(0, 2), losses[losses.length - 1]] : points.slice(0, 3)
  }
  const peak = points.toSorted((a, b) => (num(b.cells[0]) ?? -Infinity) - (num(a.cells[0]) ?? -Infinity))[0]
  return points.filter((point, index) => index === 0 || index === points.length - 1 || point === peak)
}

function bars(points: Point[], text: (cell: Cell, at: number) => string, unit?: string | null) {
  const all = points.flatMap((point) => point.cells.map((cell) => num(cell) ?? 0))
  const low = Math.min(0, ...all)
  const span = Math.max(0, ...all) - low || 1
  const many = points[0].cells.length > 1
  const width = Math.max(...points.flatMap((point) => point.cells.map((cell, at) => text(cell, at).length)))
  const bar = (cell: Cell, at: number) => {
    const value = num(cell)
    const color = many ? `c${at + 1}${value && value < 0 ? " left" : ""}` : value && value < 0 ? "neg" : "c1"
    return (
      `<span class="${[many && "many", low < 0 && "zero"].filter(Boolean).join(" ")}">` +
      (value
        ? `<i class="${color}" style="left:${percent((Math.min(0, value) - low) / span)}%;width:${percent(Math.abs(value) / span)}%"></i>`
        : "") +
      `</span><b>${esc(text(cell, at))}</b>`
    )
  }
  // Letters of a unit are wider than digits.
  const room = width + Math.ceil((unit?.trim().length ?? 0) * 0.4)
  return `<dl class="bars" style="--v:${room}ch;--z:${percent(-low / span)}%">${points
    .map((point) => `<div><dt>${esc(point.axis)}</dt><dd>${point.cells.map(bar).join("")}</dd></div>`)
    .join("")}</dl>`
}

function ticks(values: number[]) {
  const low = Math.min(...values)
  const high = Math.max(...values)
  // A line that moves by less than a fifth of its height would look flat from zero.
  const near = low > 0 && high - low < high * 0.2 && high > low
  const from = near ? low : Math.min(0, low)
  const to = Math.max(from === 0 || near ? high : 0, high)
  const span = to - from || Math.abs(to) || 1
  const power = 10 ** Math.floor(Math.log10(span / 4))
  const fit = [1, 2, 2.5, 5, 10].map((step) => step * power).find((step) => span / step <= 5) ?? span
  const step = values.every(Number.isInteger) ? Math.max(1, Math.ceil(fit)) : fit
  const first = Math.floor(from / step)
  const count = Math.max(1, Math.ceil(to / step - 1e-9) - first)
  return {
    near,
    marks: Array.from({ length: count + 1 }, (_, index) => Number(((first + index) * step).toPrecision(12))),
  }
}

/** Which points are named under a line: all that fit a wide plot, fewer in a narrower one, at equal steps if they can. */
function marksOf(x: number[], longest: number) {
  // The narrowest plots, in px, at which the labels of each class are visible (see the container queries).
  const kinds = [
    [" wide", 640],
    [" mid", 390],
    ["", 220],
  ] as const
  const gaps = x.slice(1).map((at, index) => at - x[index])
  if (Math.max(...gaps) > Math.min(...gaps) * 1.2) {
    const taken = new Map<number, string>()
    for (const [kind, width] of kinds.toReversed())
      x.forEach((at, index) => {
        if (![...taken.keys()].some((other) => Math.abs(x[other] - at) * width < longest * 100)) taken.set(index, kind)
      })
    return [...taken]
  }
  let step = 1
  const marked = new Map<number, string>()
  for (const [kind, width] of kinds) {
    const base = step
    while (step < x.length && Math.min(...gaps) * step * width < longest * 100) step += base
    x.forEach((_, index) => index % step === 0 && (kind === " wide" || marked.has(index)) && marked.set(index, kind))
  }
  return [...marked]
}

function line(
  points: Point[],
  series: string[],
  text: (cell: Cell, at: number) => string,
  dated: boolean,
  full: boolean,
) {
  const placed = points.filter((point) => point.at.raw !== null)
  const values = placed.flatMap((point) => point.cells.flatMap((cell) => num(cell) ?? []))
  if (!values.length) return none
  const { near, marks } = ticks(values)
  const low = marks[0]
  const span = marks[marks.length - 1] - low
  const size = Math.max(...marks.map(Math.abs))
  const [scale, name] =
    full || size >= 1e15 ? [1, ""] : (scales.find(([scale]) => size >= (scale === 1e3 ? 1e4 : scale)) ?? [1, ""])
  const mark = (value: number) => (value === 0 ? "0" : scale === 1 ? number(value) : `${number(value / scale)} ${name}`)
  const moments = placed.map((point) => Date.parse(`${point.at.raw}Z`))
  const time = dated && moments.every(Number.isFinite) && moments[moments.length - 1] > moments[0]
  const x = placed.map((_, index) =>
    percent(
      time
        ? (moments[index] - moments[0]) / (moments[moments.length - 1] - moments[0])
        : placed.length === 1
          ? 0.5
          : index / (placed.length - 1),
    ),
  )
  const y = (value: number) => percent(1 - (value - low) / span)

  const paths = series.map((_, at) => {
    let pen = "M"
    const path = placed
      .map((point, index) => {
        const value = num(point.cells[at])
        const step = value === undefined ? "" : `${pen}${x[index]} ${y(value)}`
        pen = value === undefined ? "M" : "L"
        return step
      })
      .join("")
    return `<path class="c${at + 1}" d="${path}"/>`
  })
  // Every point has its dot while they are few; later only one a line cannot show, between two gaps.
  const dots = series.flatMap((_, at) =>
    placed.flatMap((point, index) => {
      const value = num(point.cells[at])
      const near = (step: number) => placed[index + step] && num(placed[index + step].cells[at]) !== undefined
      if (value === undefined || (placed.length > 31 && (near(-1) || near(1)))) return []
      return [`<i class="dot c${at + 1}" style="left:${x[index]}%;top:${y(value)}%"></i>`]
    }),
  )
  const short = placed.map((point) =>
    point.axis.length > 16 ? `${[...point.axis].slice(0, 15).join("")}…` : point.axis,
  )
  const longest = Math.max(...short.map((name) => name.length)) * 6.4 + 12
  const marked = marksOf(x, longest)
  const bands = placed.map((point, index) => {
    const from = index ? (x[index - 1] + x[index]) / 2 : 0
    const to = index < x.length - 1 ? (x[index] + x[index + 1]) / 2 : 100
    const rows = point.cells
      .map(
        (cell, at) =>
          `<br><i class="c${at + 1}"></i><b>${esc(text(cell, at))}</b>${series.length > 1 ? ` ${esc(series[at])}` : ""}`,
      )
      .join("")
    return `<div class="band" style="left:${from}%;width:${percent((to - from) / 100)}%;--at:${percent((x[index] - from) / (to - from || 1))}%"><div class="tip${x[index] > 50 ? " back" : ""}">${esc(point.name)}${rows}</div></div>`
  })
  const gutter = Math.ceil(Math.max(...marks.map((value) => mark(value).length)) * 7 + 10)
  const lost = points.length - placed.length
  return (
    `<div class="plot" aria-hidden="true" style="--g:${gutter}px">` +
    marks
      .map(
        (value) =>
          `<div class="tick${value === 0 ? " base" : ""}" style="top:${y(value)}%"><span>${esc(mark(value))}</span></div>`,
      )
      .join("") +
    `<svg viewBox="0 0 100 100" preserveAspectRatio="none">${paths.join("")}</svg>${dots.join("")}` +
    marked
      .map(([index, kind]) => `<span class="x${kind}" style="left:${x[index]}%">${esc(short[index])}</span>`)
      .join("") +
    `${bands.join("")}</div>` +
    (near ? `<p class="hint">Шкала начинается не с нуля.</p>` : "") +
    (lost
      ? `<p class="hint">Без даты или номера, на графике нет: ${plural(lost, "строка", "строки", "строк")}.</p>`
      : "")
  )
}
