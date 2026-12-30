import { expect, test } from "bun:test"
import { mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { ZipWriter, Uint8ArrayWriter, TextReader } from "@zip.js/zip.js"
import { profileFile } from "../src/file-profile-core"
import { summarizeFile } from "../src/file-summary"

async function fixture(name: string, bytes: Buffer | Uint8Array | string, run: (path: string, dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "file-summary-test-"))
  try {
    const path = join(dir, name)
    await writeFile(path, bytes)
    await run(path, join(dir, "scratch"))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test("the shipped sales example is read whole", async () => {
  const sample = resolve(import.meta.dir, "../../gui-plugins/src/loginom-gui/sales-demo.csv")
  const dir = await mkdtemp(join(tmpdir(), "file-summary-test-"))
  try {
    expect(await summarizeFile(sample, dir)).toEqual({
      status: "table",
      rows: 355,
      columns: [
        { name: "date", kind: "date" },
        { name: "shop", kind: "text" },
        { name: "product", kind: "text" },
        { name: "quantity", kind: "number" },
        { name: "amount", kind: "number" },
        { name: "returns", kind: "number" },
      ],
      period: { from: "2026-06-01", to: "2026-11-30" },
    })
    expect(await readdir(dir)).toEqual([])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("day-first dates with an ambiguous day still give the period", async () => {
  await fixture("sales.csv", "Дата;Сумма\n05.06.2026;1,5\n20.07.2026;2,25\n01.08.2026;3\n", async (path, dir) => {
    expect(await summarizeFile(path, dir)).toEqual({
      status: "table",
      rows: 3,
      columns: [
        { name: "Дата", kind: "date" },
        { name: "Сумма", kind: "number" },
      ],
      period: { from: "2026-06-05", to: "2026-08-01" },
    })
  })
})

test("a file too large to read at once has neither a row count nor a period", async () => {
  const row = `2026-01-01,${"x".repeat(100)},1\n`
  await fixture("large.csv", "date,note,amount\n" + row.repeat(60000), async (path, dir) => {
    const summary = await summarizeFile(path, dir)

    expect(summary.status).toBe("table")
    expect(summary).not.toHaveProperty("rows")
    expect(summary).not.toHaveProperty("period")
  })
})

test("a broken or non-table file is unreadable", async () => {
  for (const [name, bytes] of [
    ["broken.xlsx", Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])],
    ["document.csv", '{"a":1}'],
    ["prose.txt", "Просто письмо без таблицы, одна строка текста."],
  ] as const)
    await fixture(name, bytes, async (path, dir) => {
      expect(await summarizeFile(path, dir)).toEqual({ status: "unreadable" })
    })
  expect(await summarizeFile("/no/such/file.csv", join(tmpdir(), "file-summary-none"))).toEqual({ status: "unreadable" })
})

test("XLSX date cells give the period", async () => {
  const text = (ref: string, value: string) => `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`
  const zip = new ZipWriter(new Uint8ArrayWriter())
  const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
  for (const [name, value] of Object.entries({
    "_rels/.rels": '<Relationships><Relationship Id="w" Type="x/officeDocument" Target="book/main.xml"/></Relationships>',
    "book/main.xml": '<workbook xmlns:r="r"><sheets><sheet name="Sales" r:id="s"/></sheets></workbook>',
    "book/_rels/main.xml.rels":
      '<Relationships><Relationship Id="s" Type="x/worksheet" Target="data.xml"/><Relationship Id="f" Type="x/styles" Target="styles.xml"/></Relationships>',
    "book/data.xml": `<worksheet xmlns="${ns}"><sheetData><row r="1">${text("A1", "day")}${text("B1", "amount")}</row><row r="2"><c r="A2" s="1"><v>46174</v></c><c r="B2"><v>5</v></c></row><row r="3"><c r="A3" s="1"><v>46356</v></c><c r="B3"><v>7</v></c></row></sheetData></worksheet>`,
    "book/styles.xml":
      '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd.mm.yyyy"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>',
  }))
    await zip.add(name, new TextReader(value), { useWebWorkers: false })

  await fixture("sales.xlsx", await zip.close(), async (path, dir) => {
    expect(await summarizeFile(path, dir)).toEqual({
      status: "table",
      rows: 2,
      columns: [
        { name: "day", kind: "date" },
        { name: "amount", kind: "number" },
      ],
      period: { from: "2026-06-01", to: "2026-11-30" },
    })
    expect(JSON.stringify(await profileFile(path, dir))).not.toContain('"days"')
  })
})

test("a title merged over the table gives no columns to show", async () => {
  const text = (ref: string, value: string) => `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`
  const zip = new ZipWriter(new Uint8ArrayWriter())
  for (const [name, value] of Object.entries({
    "_rels/.rels": '<Relationships><Relationship Id="w" Type="x/officeDocument" Target="book/main.xml"/></Relationships>',
    "book/main.xml": '<workbook xmlns:r="r"><sheets><sheet name="Sales" r:id="s"/></sheets></workbook>',
    "book/_rels/main.xml.rels": '<Relationships><Relationship Id="s" Type="x/worksheet" Target="data.xml"/></Relationships>',
    "book/data.xml": `<worksheet><sheetData><row r="1">${text("A1", "Остатки")}</row><row r="2">${text("A2", "Склад")}${text("B2", "Кол")}</row><row r="3">${text("A3", "Центр")}<c r="B3"><v>5</v></c></row></sheetData><mergeCells><mergeCell ref="A1:B1"/></mergeCells></worksheet>`,
  }))
    await zip.add(name, new TextReader(value), { useWebWorkers: false })
  await fixture("stock.xlsx", await zip.close(), async (path, dir) => {
    expect(await summarizeFile(path, dir)).toEqual({ status: "unreadable" })
  })
})

test("the date range stays out of the reply the model reads", async () => {
  await fixture("sales.csv", "date,amount\n2026-06-01,1\n", async (path, dir) => {
    expect(JSON.stringify(await profileFile(path, dir))).not.toContain('"days"')
  })
})

test("only table files are read, on both ends of a link", async () => {
  await fixture("secrets.env", "name,value\ntoken,1\n", async (path, dir) => {
    const link = join(dir, "..", "table.csv")
    await symlink(path, link)

    expect(await summarizeFile(path, dir)).toEqual({ status: "unreadable" })
    expect(await summarizeFile(link, dir)).toEqual({ status: "unreadable" })
  })
})
