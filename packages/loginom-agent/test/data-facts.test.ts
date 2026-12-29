// What the application says about the data of a conversation, through the file tools the agent calls. The tables are
// invented; their oddities are those that changed the answers of the big tasks.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
import { dataFacts } from "../src/data-facts"
import { fileTools } from "../src/file-profile"

let dir: string
beforeAll(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "data-facts-test-")))
})
afterAll(() => rm(dir, { recursive: true, force: true }))

type Messages = Parameters<typeof dataFacts>[0]
const call = { sessionID: "ses_facts", signal: new AbortController().signal } as unknown as ToolContext
const run = async (name: string, input: Record<string, unknown>) => {
  const files: Parameters<typeof fileTools>[0] = {
    ask: async () => {},
    authorize: async (path) => ({ sourcePath: path, canonicalPath: path, verifyAttachment: async () => [], attached: false }),
  }
  const tool = fileTools(files, join(dir, "profiles")).find((tool) => tool.name === name)!
  const result = await tool.execute(input, call)
  const content = String(result.content)
  return { content, shown: JSON.parse(content), part: { type: "tool", name, state: { status: "completed", input, content: [], metadata: result.metadata } } }
}
const file = async (name: string, content: string | Uint8Array) => {
  const path = join(dir, name)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
  return path
}
const profile = async (path: string, input = {}) => run("loginom_file_profile", { path, ...input })
const says = (...calls: Awaited<ReturnType<typeof run>>[]) => ({ type: "assistant", content: calls.map(({ part }) => part) })
const answer = { type: "assistant", content: [{ type: "text", text: "Готово" }] }
const facts = (...messages: unknown[]) => dataFacts(messages as Messages)
/** `count` rows of a table, the header first; `odd` replaces the rows it names, counted from 0. */
const csv = (header: string, count: number, row: (i: number) => string, odd: Record<number, string> = {}) =>
  [header, ...Array.from({ length: count }, (_, i) => odd[i] ?? row(i))].join("\n") + "\n"

test("prices that are missing, a number given twice and a doubled row are named, the weightiest first", async () => {
  const path = await file(
    "acts.csv",
    csv("№ акта;Цех;Количество;Телефон;Комментарий", 40, (i) => `А-${100 + i};Сварка;${i % 7};8 900 000-00-${10 + i};`, {
      3: "А-103;Литьё;;8 900 000-00-13;",
      4: "А-104;Литьё;;;срочно",
      5: "А-105;;5;8 900 000-00-15;",
      20: "А-110;Литьё;9;8 900 000-00-20;",
      39: "А-138;Сварка;3;8 900 000-00-48;",
    }),
  )
  expect(facts(says(await profile(path)))).toEqual([
    { id: "acts:№ акта:repeated", text: "1 значение встречается не один раз, в 2 строках из 39 (без полных повторов строк)" },
    { id: "acts:rows", text: "1 строка повторяет другую строку целиком, всего строк 40" },
    { id: "acts:Количество:empty", text: "Пусто в 2 строках из 40" },
    { id: "acts:Цех:empty", text: "Пусто в 1 строке из 40" },
    { id: "acts:Телефон:empty", text: "Пусто в 1 строке из 40" },
  ])
})

test("the model reads the same profile as before, without the facts", async () => {
  const path = await file("same.csv", csv("Номер;Цена", 30, (i) => `${1000 + i};${i},5`, { 2: "1001;", 3: "1003;" }))
  const read = await profile(path)
  expect(facts(says(read)).map(({ id }) => id)).toEqual(["same:Номер:repeated", "same:Цена:empty"])
  const scan = await run("loginom_file_scan", { profile_id: read.shown.profile_id })
  expect(facts(says(scan)).map(({ id }) => id)).toEqual(["same:Номер:repeated", "same:Цена:empty"])
  const page = await run("loginom_file_profile", { profile_id: read.shown.profile_id })
  for (const { content } of [read, scan, page]) expect(content).not.toMatch(/"(?:tables|odd|repeated)"/)
})

test("a mostly empty column is judged beside the one it goes with", async () => {
  // Of 60 people 20 left; three of them have no reason. A note belongs to nobody in particular.
  const path = await file(
    "staff.csv",
    csv("Сотрудник;Уволен;Причина;Примечание", 60, (i) =>
      i % 3 ? `Имя ${i};;;${i === 4 ? "отпуск" : ""}` : `Имя ${i};2026-03-${10 + i / 3};${[9, 30, 51].includes(i) ? "" : "Сам"};`,
    ),
  )
  expect(facts(says(await profile(path)))).toEqual([
    { id: "staff:Причина:empty", text: "Пусто в 3 строках из 20, где заполнено «Уволен»" },
  ])
})

test("columns that are empty in the same rows make one fact, as in a row of totals", async () => {
  const path = await file(
    "sales.csv",
    csv("Дата;Магазин;Артикул;Скидка;Сумма", 30, (i) => `2026-03-${10 + (i % 20)};Север;Т-${i % 5};${i % 3};${i},5`, {
      7: "2026-03-17;Север;Т-2;;7,5",
      29: "Итого;;;;435,5",
    }),
  )
  expect(facts(says(await profile(path)))).toEqual([
    { id: "sales:Скидка:empty", text: "Пусто в 2 строках из 30" },
    { id: "sales:Магазин:empty", text: "Пусто в 1 строке из 30, там же пусто «Артикул»" },
  ])
})

const xlsx = async (sheets: { name: string; rows: (string | number)[][]; merged?: string[] }[]) => {
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
  const cell = (value: string | number, at: string) =>
    typeof value === "number" ? `<c r="${at}"><v>${value}</v></c>` : `<c r="${at}" t="inlineStr"><is><t>${value}</t></is></c>`
  const zip = new ZipWriter(new Uint8ArrayWriter())
  const parts = {
    "_rels/.rels": '<Relationships><Relationship Id="w" Type="x/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    "xl/workbook.xml": `<workbook xmlns:r="r"><sheets>${sheets.map(({ name }, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="s${i}"/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships>${sheets.map((_, i) => `<Relationship Id="s${i}" Type="x/worksheet" Target="sheet${i}.xml"/>`).join("")}</Relationships>`,
    ...Object.fromEntries(
      sheets.map(({ rows, merged = [] }, i) => [
        `xl/sheet${i}.xml`,
        `<worksheet xmlns="${main}"><sheetData>${rows
          .map((row, r) => `<row r="${r + 1}">${row.map((value, c) => (value === "" ? "" : cell(value, `${String.fromCharCode(65 + c)}${r + 1}`))).join("")}</row>`)
          .join("")}</sheetData><mergeCells>${merged.map((ref) => `<mergeCell ref="${ref}"/>`).join("")}</mergeCells></worksheet>`,
      ]),
    ),
  }
  for (const [name, text] of Object.entries(parts)) await zip.add(name, new TextReader(text), { useWebWorkers: false })
  return zip.close()
}

test("a sheet with a header of two rows names the column as the profile does; blank rows are not empty values", async () => {
  const rows = Array.from({ length: 30 }, (_, i) => [i === 12 ? 505 : 500 + i, 5 + (i % 4), "П1", i % 10 === 3 ? "" : i % 5, i % 5 ? "П2" : ""])
  const path = await file(
    "scrap.xlsx",
    await xlsx([
      {
        name: "Акты",
        rows: [["№ акта", "Контролёр", "", "Комиссия", ""], ["", "Штук", "Причина", "Штук", "Причина"], ...rows.slice(0, 20), [], [], ...rows.slice(20)],
        merged: ["A1:A2", "B1:C1", "D1:E1"],
      },
      { name: "Нормы", rows: [["Цех", "Норма"], ["Литьё", 2], ["Сварка", ""], ["Сборка", 3]] },
    ]),
  )
  const read = await profile(path, { header_rows: 2 })
  const expected = [
    { id: "scrap/Акты:№ акта:repeated", text: "1 значение встречается не один раз, в 2 строках из 30" },
    { id: "scrap/Акты:Комиссия|Штук:empty", text: "Пусто в 3 строках из 30" },
    { id: "scrap/Акты:Комиссия|Причина:empty", text: "Пусто в 6 строках из 30" },
  ]
  expect(facts(says(read))).toEqual(expected)
  // The first look took one header row; the last one counts, and each sheet has its own.
  const norms = await profile(path, { sheet_name: "Нормы" })
  expect(facts(says(await profile(path)), says(read, norms))).toEqual([
    expected[0]!,
    { id: "scrap/Нормы:Норма:empty", text: "Пусто в 1 строке из 3" },
    ...expected.slice(1),
  ])
  expect(facts(says(await run("loginom_file_scan", { profile_id: read.shown.profile_id })))).toEqual(expected)
})

test("the lists inside a JSON document are tables, one inside another", async () => {
  const orders = Array.from({ length: 24 }, (_, i) => ({
    Номер: `ЗК-${i === 9 ? 104 : 100 + i}`,
    Магазин: { Город: i % 2 ? "Казань" : "Омск", ...(i === 6 ? {} : { Срок: "2026-10-05T10:00:00+03:00" }) },
    // Equal positions of different orders are no repeats.
    Позиции: i === 7 ? [] : [{ Артикул: "Т-1", Штук: 2, Цена: i === 5 ? null : 10.5 }, { Артикул: "Т-2", Штук: 2, ...(i === 8 ? {} : { Цена: 7 }) }],
  }))
  const read = await profile(await file("orders.json", JSON.stringify({ Выгрузка: "Заказы", Заказы: orders })))
  expect(facts(says(read))).toEqual([
    { id: "orders/Заказы:Номер:repeated", text: "1 значение встречается не один раз, в 2 строках из 24" },
    { id: "orders/Заказы.Позиции:Цена:empty", text: "Пусто в 2 строках из 46" },
    { id: "orders/Заказы:Магазин.Срок:empty", text: "Пусто в 1 строке из 24" },
    { id: "orders/Заказы:Позиции:empty", text: "Пусто в 1 строке из 24" },
  ])
  expect(read.shown).toMatchObject({ format: "json", status: "format_detected" })
  expect(read.content).not.toContain("tables")
  const large = await profile(await file("large.json", JSON.stringify({ Заказы: orders, Архив: "x".repeat(8 * 1024 * 1024) })))
  expect(large.shown.format).toBe("json")
  expect(facts(says(large))).toEqual([])
})

test("a file too large for the quick profile is told of after its scan, and its sample is not another file", async () => {
  // Every subscriber once a month: at first all numbers differ, and still they are no numbers of a record.
  const months = 5
  const path = await file(
    "usage.csv",
    csv("Обращение;Абонент;Минуты;Тариф", 30000 * months, (i) => `${600000 + (i === 149000 ? 7 : i)};${79430000000 + (i % 30000)};${i % 40 ? i % 700 : ""};Базовый тариф`),
  )
  const read = await profile(path)
  expect(read.shown.status).toBe("partial")
  expect(facts(says(read))).toEqual([])
  const input = { profile_id: read.shown.profile_id }
  const scan = await run("loginom_file_scan", input)
  const expected = [
    { id: "usage:Обращение:repeated", text: "1 значение встречается не один раз, в 2 строках из 150\u00a0000" },
    { id: "usage:Минуты:empty", text: "Пусто в 3\u00a0750 строках из 150\u00a0000" },
  ]
  expect(facts(says(read, scan))).toEqual(expected)
  const sample = await run("loginom_file_sample", { ...input, max_records: 100 })
  const again = await profile(path)
  expect(facts(says(read, scan), says(sample), says(await profile(sample.shown.path)), says(again))).toEqual(expected)
})

test("a corrected copy the person sends later takes the place of the file", async () => {
  const wrong = csv("Счёт;Сумма", 20, (i) => `С-${i + 1};${i},5`, { 4: "С-5;", 9: "С-1;9,5" })
  const first = await profile(await file("mail/Счета.csv", wrong))
  const before = [says(first), answer]
  expect(facts(...before)).toHaveLength(2)
  const right = csv("Счёт;Сумма", 20, (i) => `С-${i + 1};${i},5`)
  for (const name of ["mail2/Счета.csv", "mail/Счета (1).csv", "mail/Счета_исправленные.csv", "mail/счета новые.csv"])
    expect(facts(...before, says(await profile(await file(name, right))))).toEqual([])
  expect(facts(...before, says(await profile(await file("mail/Счета 2025.csv", right))))).toHaveLength(2)
})

test("files of one name that came together both count; the second does not rename the first", async () => {
  const month = (gap: number) => csv("Артикул;Продано", 20, (i) => `Т-${i};${i === gap ? "" : i}`)
  const october = await profile(await file("Октябрь/Продажи.csv", month(3)))
  const november = await profile(await file("Ноябрь/Продажи.csv", month(5)))
  const ids = (...messages: unknown[]) => facts(...messages).map(({ id }) => id)
  expect(ids(says(october))).toEqual(["Продажи:Продано:empty"])
  const both = ["Ноябрь/Продажи.csv:Продано:empty", "Продажи:Продано:empty"]
  expect(ids(says(october, november), answer).toSorted()).toEqual(both)
  // Reading the first one again, also in a later turn, is no new copy of the second.
  expect(ids(says(october, november, october), answer).toSorted()).toEqual(both)
  expect(ids(says(october, november), answer, says(october)).toSorted()).toEqual(both)
})

test("columns of one name are told apart by their place", async () => {
  // Of a long sheet Loginom, and so the profile, does not give the merged cells of the header to the names.
  const path = await file(
    "names.csv",
    csv("Номер;Штук;Причина;Штук;Причина", 30, (i) => `${500 + i};${i % 4};П1;${i % 5};${i % 5 ? "П2" : ""}`),
  )
  expect(facts(says(await profile(path)))).toEqual([
    { id: "names:Причина (столбец 5):empty", text: "Пусто в 6 строках из 30" },
  ])
})

test("no more than eight facts, a missing half of a pair before a missing text and a phone after everything", async () => {
  const numbers = Array.from({ length: 6 }, (_, i) => `Показатель ${i}`)
  const path = await file(
    "wide.csv",
    csv(["Телефон", "Статус", ...numbers, "Закрыт", "Итог"].join(";"), 60, (i) =>
      [
        i < 9 ? "" : 79000000000 + i,
        i > 50 ? "" : "Открыт",
        ...numbers.map((_, at) => (i === at || i === at + 11 ? "" : at * i)),
        ...(i % 3 ? ["", ""] : ["2026-01-15", i === 30 ? "" : "Успех"]),
      ].join(";"),
    ),
  )
  const found = facts(says(await profile(path)))
  expect(found.map(({ id }) => id)).toEqual([
    "wide:Итог:empty",
    ...numbers.map((name) => `wide:${name}:empty`),
    "wide:Статус:empty",
  ])
  expect(found[0]!.text).toBe("Пусто в 1 строке из 20, где заполнено «Закрыт»")
})

test("the count of a table with too many different numbers says that it is not complete", async () => {
  const path = await file("many.csv", csv("Номер;Штук", 600_000, (i) => `${1_000_000 + (i === 5 ? 1 : i === 590_000 ? 2 : i)};${i % 9}`))
  const { profile_id } = (await profile(path)).shown
  expect(facts(says(await run("loginom_file_scan", { profile_id })))).toEqual([
    {
      id: "many:Номер:repeated",
      text: "1 значение встречается не один раз, в 2 строках из 600\u00a0000; счёт неполный",
    },
  ])
})

test("long names are cut in the middle, stay apart and are the same at every call", async () => {
  const month = (name: string) => `Оборот по договорам с покупателями, ${name} 2026 года, тысяч рублей без налога`
  const columns = [...["январь", "февраль", "март"].map(month), "Дата закрытия договора с покупателем", "Причина закрытия договора покупателем"]
  const write = (name: string, last: number) =>
    file(
      name,
      csv(["Клиент", ...columns].join(";"), 90, (i) =>
        ["Клиент", i === 1 ? "" : i, i === 2 ? "" : i, i === 3 || i === 5 ? "" : i, ...(i % 3 ? ["", ""] : ["2026-01-15", i < last ? "" : "Сам"])].join(";"),
      ),
    )
  const name = "Обороты и закрытые договоры розничных покупателей по всем филиалам.csv"
  const first = says(await profile(await write(name, 9)))
  const found = facts(first)
  expect(new Set(found.map(({ id }) => id)).size).toBe(4)
  for (const { id, text } of found) {
    expect(id.length).toBeLessThanOrEqual(80)
    expect(text.length).toBeLessThanOrEqual(120)
  }
  expect(found[0]!.id).toMatch(/^Обороты.+филиалам:Причина.+покупателем:empty$/)
  expect(facts(first, answer, says(await profile(join(dir, name))))).toEqual(found)
  // Another number of empty reasons is another fact to answer.
  expect(facts(first, answer, says(await profile(await write(name, 12))))[0]).toEqual({
    id: found[0]!.id,
    text: found[0]!.text.replace("в 3 строках", "в 4 строках"),
  })
})

test("the longest phrase of every kind fits a reply", () => {
  const long = "Очень длинное название столбца, которое придумал бухгалтер"
  const tables = [
    {
      rows: 9_999_999,
      odd: [
        { kind: "rows", rows: 4_999_999, of: 9_999_999, least: true },
        { kind: "repeated", column: long, values: 499_999, rows: 1_999_999, of: 8_999_999, least: true },
        { kind: "empty", column: long, holds: "text", rows: 4_999_999, of: 9_999_999, beside: long, with: Array(199).fill(long) },
      ],
    },
  ]
  const part = { type: "tool", name: "loginom_file_scan", state: { status: "completed", metadata: { loginomDataTables: { path: `/${long}/${long}.csv`, tables } } } }
  const found = facts({ type: "assistant", content: [part] })
  expect(found).toHaveLength(3)
  for (const { id, text } of found) {
    expect(id.length).toBeLessThanOrEqual(80)
    expect(text.length).toBeLessThanOrEqual(120)
  }
})

test("equal sums, phones and dates are no news, equal numbers of payments are", async () => {
  const path = await file(
    "payments.csv",
    csv("Номер платежа;Сумма платежа;Телефон;Дата;Время;Доля", 30, (i) => {
      const at = i === 20 ? 3 : i
      return `${7000 + at};${1200 + at};${79000000000 + at};${10 + (at % 20)}.${10 + (at % 3)}.2026;${10 + (at % 14)}:${10 + at};0,${100 + at}`
    }, { 20: "7003;1203;79000000003;13.10.2026;14:13;0,555" }),
  )
  expect(facts(says(await profile(path))).map(({ id }) => id)).toEqual(["payments:Номер платежа:repeated"])
})

test("long numbers of a JSON document that differ in the last digits are not called equal", async () => {
  const text = `[${Array.from({ length: 30 }, (_, i) => `{"Заказ": 12345678901234567${100 + i}, "Счёт": ${i === 9 ? 500 : 500 + i}}`).join(",")}]`
  expect(facts(says(await profile(await file("market.json", text)))).map(({ id }) => id)).toEqual(["market:Счёт:repeated"])
})

test("a few gaps are counted whole although another column has nearly the same", async () => {
  const path = await file(
    "goods.csv",
    csv("Товар;Цена;Сумма", 200, (i) => `Ведро;${i < 10 ? "" : `${i},5`};${i < 9 ? "" : `${i * 2},5`}`),
  )
  expect(facts(says(await profile(path)))).toEqual([
    { id: "goods:rows", text: "8 строк повторяют другую строку целиком, всего строк 200" },
    { id: "goods:Цена:empty", text: "Пусто в 10 строках из 200" },
    { id: "goods:Сумма:empty", text: "Пусто в 9 строках из 200" },
  ])
})
