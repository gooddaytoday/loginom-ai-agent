// The odd things in the files of a conversation that change a result when nobody speaks of them: an empty price, a number
// given twice, a doubled row. The file tools count them while they read a file and keep the counts next to their result,
// not in it: the model reads a profile as before and gets the few that matter when it reports its decisions.
import { createHash } from "node:crypto"
import { basename, dirname, extname } from "node:path"
import type { SessionMessage } from "@opencode/schema/session-message"
import { Option, Schema } from "effect"
import { integer, plural } from "./dashboard-page"
import type { DataFact } from "./decisions-contract"

const Oddity = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("rows"), rows: Schema.Int, of: Schema.Int, least: Schema.optionalKey(Schema.Literal(true)) }),
  Schema.Struct({
    kind: Schema.Literal("repeated"),
    column: Schema.String,
    values: Schema.Int,
    rows: Schema.Int,
    /** Rows that do not repeat another one. */
    of: Schema.Int,
    least: Schema.optionalKey(Schema.Literal(true)),
  }),
  Schema.Struct({
    kind: Schema.Literal("empty"),
    column: Schema.String,
    rows: Schema.Int,
    of: Schema.Int,
    holds: Schema.Literals(["date", "number", "text"]),
    /** Columns that are empty in the same rows. */
    with: Schema.Array(Schema.String),
    /** The column that goes with this one: `of` counts the rows where it is filled. */
    beside: Schema.optionalKey(Schema.String),
  }),
])
export type Oddity = typeof Oddity.Type
/** A table of a wholly read file; `name`: its sheet, or its place in a JSON document, when the file has several. */
const DataTable = Schema.Struct({ name: Schema.optionalKey(Schema.String), rows: Schema.Int, odd: Schema.Array(Oddity) })
export type DataTable = typeof DataTable.Type

const marker = "loginomDataTables"
const decode = Schema.decodeUnknownOption(Schema.Struct({ path: Schema.String, tables: Schema.Array(DataTable) }))
const mostFacts = 8

/** A file without a word about it is kept too: it may replace one that had some. */
export const dataRecord = (path: string, tables: readonly DataTable[]) => ({
  [marker]: { path, tables: tables.map((table) => ({ ...table, odd: weightiest(table.odd) })) },
})

/**
 * At most eight facts, the weightiest first, about the last reading of each table. The messages are those the session
 * keeps for good, its answers from the first one on: the context of the model loses the readings to a compaction, and a
 * turn has only its own.
 */
export function dataFacts(messages: readonly SessionMessage.MediaInfo[]): DataFact[] {
  const read = readings(messages)
  const last = read.filter(
    (one, i) =>
      !read.slice(i + 1).some((next) => next.path === one.path && next.table.name === one.table.name) &&
      !read.some((copy) => copy.since > one.since && plainName(copy.path) === plainName(one.path)),
  )
  return weightiest(
    last.flatMap(({ path, table }) => {
      const name = title(path)
      // Of two files with one name the first keeps it when the second comes.
      const first = read.find((one) => title(one.path) === name && last.some((other) => other.path === one.path))
      const file = first?.path === path ? name : `${basename(dirname(path))}/${basename(path)}`.normalize("NFC")
      const place = table.name ? `${file}/${table.name}` : file
      return table.odd.map((odd) => ({
        ...odd,
        id: [own(place, 30), ...("column" in odd ? [own(odd.column, 40)] : []), odd.kind].join(":"),
        text: phrase(odd, table.rows),
      }))
    }),
  ).map(({ id, text }) => ({ id, text }))
}

/** Every table the file tools read to its end, with the turn its file came in. */
function readings(messages: readonly SessionMessage.MediaInfo[]) {
  const answers = messages.flatMap((message) => (message.type === "assistant" ? [message] : []))
  // An answer without a call ends a turn.
  const ends = answers.flatMap((message, i) => (message.content.some((part) => part.type === "tool") ? [] : [i]))
  const came = new Map<string, number>()
  return answers.flatMap((message, i) =>
    message.content.flatMap((part) => {
      if (part.type !== "tool" || part.state.status !== "completed") return []
      const record = Option.getOrUndefined(decode(part.state.metadata?.[marker]))
      // The application's own sample is a part of a file it has read.
      if (!record || /^sample-[\da-f-]{36}-[\da-f-]{36}\./.test(basename(record.path))) return []
      const since = came.get(record.path) ?? ends.filter((end) => end < i).length
      came.set(record.path, since)
      return record.tables.map((table) => ({ path: record.path, since, table }))
    }),
  )
}

const title = (path: string) => basename(path, extname(path)).normalize("NFC")

const copyMark =
  /^(копия|copy|испр|исправ\S*|нов(ый|ая|ое|ые)|new|fixed|corrected|полн(ый|ая|ое|ые)|full|финал\S*|final|верси\S*|v\d+)$/
/** The name without what people add to a corrected or a full copy: «Акты (1)», «акты_исправленные». */
function plainName(path: string) {
  const words = title(path).toLowerCase().replace(/\(\d+\)/g, " ").split(/[\s_.\-–—()]+/).filter(Boolean)
  const rest = words.filter((word) => !copyMark.test(word))
  return (rest.length ? rest : words).join(" ")
}

// The model gets an id between backquotes and gives it back as it is.
const line = (text: string) => text.replace(/[\s`]+/g, " ").trim()
function cut(text: string, most: number, middle = "…") {
  const signs = [...text]
  const side = (most - middle.length) / 2
  return signs.length > most ? signs.slice(0, Math.ceil(side)).join("") + middle + signs.slice(-Math.floor(side)).join("") : text
}
/** A part of an id. Long names often differ only in the middle, so a cut one has a mark of its whole text there. */
function own(name: string, most: number) {
  return cut(line(name), most, `…${createHash("sha256").update(line(name)).digest("hex").slice(0, 4)}…`)
}

function weightiest<T extends Oddity>(odd: readonly T[]) {
  return odd.toSorted((a, b) => weight(b) - weight(a) || b.rows / b.of - a.rows / a.of).slice(0, mostFacts)
}

/** What a result seldom depends on. */
const idle = /телефон|факс|почт|коммент|примеч|заметк|описан|адрес|ссылк|phone|fax|mail|comment|note|descr|address|url/i

/** Records counted twice move every total; a missing number or date, or half of a pair, falls out of one; a text seldom. */
function weight(odd: Oddity) {
  if (odd.kind !== "empty") return 3
  if ([odd.column, ...odd.with].every((name) => idle.test(name))) return 0
  return odd.holds === "text" && !odd.beside ? 1 : 2
}

/** Only the counts and the columns, so that the same data gives the same phrase; at most 120 characters. */
function phrase(odd: Oddity, total: number) {
  const inRows = `в ${plural(odd.rows, "строке", "строках", "строках")} из ${integer(odd.of)}`
  if (odd.kind === "empty") {
    const [other] = odd.with
    const more = odd.with.length > 1 ? ` и ещё ${odd.with.length - 1}` : ""
    return `Пусто ${inRows}${odd.beside ? `, где заполнено «${cut(line(odd.beside), 18)}»` : ""}${other ? `, там же пусто «${cut(line(other), 18)}»${more}` : ""}`
  }
  const least = odd.least ? "; счёт неполный" : ""
  if (odd.kind === "rows")
    return `${plural(odd.rows, "строка повторяет", "строки повторяют", "строк повторяют")} другую строку целиком, всего строк ${integer(odd.of)}${least}`
  const values = plural(odd.values, "значение встречается", "значения встречаются", "значений встречаются")
  return `${values} не один раз, ${inRows}${odd.of < total ? " (без полных повторов строк)" : ""}${least}`
}
