import { afterEach, expect, spyOn, test } from "bun:test"
import * as fs from "node:fs/promises"
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, truncate, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
import { projectDocuments } from "../src/project-documents"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function project() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "loginom-project-documents-")))
  roots.push(root)
  const directory = join(root, "project")
  const documents = join(directory, "Документы")
  const texts = join(documents, "Текст для агента")
  await mkdir(documents, { recursive: true })
  const store = projectDocuments(join(root, "scratch"))

  return {
    directory,
    documents,
    texts,
    store,
    add: (name: string, content: string | Uint8Array) => writeFile(join(documents, name), content),
    text: (name: string) => readFile(join(texts, `${name}.md`), "utf8"),
    // Waits until no copy is being prepared.
    async ready() {
      while (true) {
        const list = await store.list(directory)
        if (list.every((document) => document.text.status !== "preparing")) return list
        await delay(10)
      }
    },
  }
}

const status = async (list: Promise<{ name: string; text: { status: string; reason?: string } }[]>) =>
  Object.fromEntries((await list).map((document) => [document.name, document.text.reason ?? document.text.status]))

async function zip(parts: Record<string, string>) {
  const writer = new ZipWriter(new Uint8ArrayWriter())
  for (const [name, content] of Object.entries(parts)) await writer.add(name, new TextReader(content))

  return writer.close()
}

const word = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
const paragraph = (text: string, style?: string) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t>${text}</w:t></w:r></w:p>`
const cell = (text: string) => `<w:tc>${paragraph(text)}</w:tc>`

const docx = () =>
  zip({
    "word/styles.xml": `<w:styles ${word}><w:style w:styleId="1"><w:name w:val="heading 1"/></w:style><w:style w:styleId="2"><w:name w:val="heading 2"/></w:style></w:styles>`,
    "word/document.xml": `<?xml version="1.0"?><w:document ${word}><w:body>${paragraph("API склада «Ромашка»", "1")}${paragraph("Базовый адрес: https://api.sklad.internal/v2")}${paragraph("Заказы", "2")}<w:tbl><w:tr>${cell("Поле")}${cell("Значение")}</w:tr><w:tr>${cell("order_id")}${cell("Номер | заказа")}</w:tr></w:tbl></w:body></w:document>`,
  })

const sheet = (rows: string[][]) =>
  `<worksheet><sheetData>${rows
    .map(
      (row, r) =>
        `<row r="${r + 1}">${row.map((value, c) => `<c r="${"ABC"[c]}${r + 1}" t="inlineStr"><is><t>${value}</t></is></c>`).join("")}</row>`,
    )
    .join("")}</sheetData><mergeCells><mergeCell ref="A1:B1"/></mergeCells></worksheet>`

const xlsx = (rows: string[][]) =>
  zip({
    "_rels/.rels":
      '<Relationships><Relationship Id="w" Type="x/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="a" Type="x/worksheet" Target="worksheets/a.xml"/></Relationships>',
    "xl/workbook.xml": '<workbook xmlns:r="x"><sheets><sheet name="Остатки" r:id="a"/></sheets></workbook>',
    "xl/worksheets/a.xml": sheet(rows),
  })

// A one-page PDF that is protected by a password nobody knows.
const locked = () => {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>",
    `<< /Filter /Standard /V 1 /R 2 /O <${"11".repeat(32)}> /U <${"22".repeat(32)}> /P -4 >>`,
  ]
  const offsets: number[] = []
  let text = "%PDF-1.4\n"
  objects.forEach((object, index) => {
    offsets.push(text.length)
    text += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  const table = offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")

  return `${text}xref\n0 5\n0000000000 65535 f \n${table}trailer\n<< /Size 5 /Root 1 0 R /Encrypt 4 0 R /ID [<00><00>] >>\nstartxref\n${text.length}\n%%EOF`
}

const fixture = (name: string) => readFile(join(import.meta.dir, "fixture", name))

test("the text of each kind of document keeps its names, addresses and Cyrillic", async () => {
  const { add, text, ready } = await project()
  await add("api.docx", await docx())
  await add("api.pdf", await fixture("table.pdf"))
  await add(
    "api.html",
    '<html><head><title>x</title><style>p{}</style></head><body><h1>Магазин</h1><p>Адрес <b>https://shop.internal/api</b></p><ul><li>метод GET</li></ul><p>Описание: <a href="https://shop.internal/swagger">открыть</a>, <a href="#top">вверх</a>, <a href="https://shop.internal/">https://shop.internal/</a></p><script>var no = 1</script><table><tr><th>Поле</th></tr><tr><td>sku_code</td></tr></table></body></html>',
  )
  await add("api.json", '{"url":"https://json.internal","поле":"client_id","номер":12345678901234567890,"цена":1.10}')
  await add("broken.json", '{"url": ')
  // windows-1251: "Поле;client_name" and a Russian sentence.
  await add(
    "old.csv",
    Buffer.from([0xcf, 0xee, 0xeb, 0xe5, 0x3b, 0x63, 0x0a, 0xcd, 0xe0, 0xe7, 0xe2, 0xe0, 0xed, 0xe8, 0xe5]),
  )
  await add("notes.yaml", "адрес: https://yaml.internal\n")
  await add("data.xlsx", await xlsx([["sku", "остаток"], ...Array.from({ length: 250 }, (_, i) => [`item_${i}`, "1"])]))
  await add("long.txt", `${"слово ".repeat(600)}конец_строки`)

  const list = await ready()
  expect(list.map((document) => document.name)).toEqual(list.map((document) => document.name).toSorted())
  expect(list.filter((document) => document.text.status !== "ready")).toEqual([])

  const word = await text("api.docx")
  expect(word).toContain("# API склада «Ромашка»")
  expect(word).toContain("## Заказы")
  expect(word).toContain("https://api.sklad.internal/v2")
  expect(word).toContain("| Поле | Значение |\n| --- | --- |\n| order_id | Номер \\| заказа |")

  const pdf = await text("api.pdf")
  for (const expected of ["REST API магазина «Ромашка»", "https://api.romashka-shop.internal/v2", "GET /orders/export"])
    expect(pdf).toContain(expected)
  expect(pdf).toMatch(/field_name_0 \| строка/)
  expect(pdf).toContain("field_name_59")

  const html = await text("api.html")
  expect(html).toContain("# Магазин")
  expect(html).toContain("Адрес https://shop.internal/api")
  expect(html).toContain("- метод GET")
  expect(html).toContain("Описание: открыть (https://shop.internal/swagger), вверх, https://shop.internal/")
  expect(html).toContain("| Поле |\n| --- |\n| sku_code |")
  expect(html).not.toContain("var no")

  expect(await text("api.json")).toContain('{\n  "url": "https://json.internal",\n  "поле": "client_id",\n  "номер": 12345678901234567890,\n  "цена": 1.10\n}')
  expect(await text("broken.json")).toContain('{"url": ')
  expect(await text("old.csv")).toContain("Поле;c\nНазвание")
  expect(await text("notes.yaml")).toContain("адрес: https://yaml.internal")

  const table = await text("data.xlsx")
  expect(table).toContain("## Остатки")
  expect(table).toContain("| sku | остаток |\n| --- | --- |\n| item_0 | 1 |")
  expect(table).toContain("Не показано строк: 50. Весь лист — в файле")

  const long = await text("long.txt")
  expect(long).toContain("конец_строки")
  expect(Math.max(...long.split("\n").map((line) => line.length))).toBeLessThanOrEqual(1500)
})

test("a document without text says why, and is not tried again", async () => {
  const { add, documents, ready, store, directory, text } = await project()
  await add("scan.pdf", await fixture("scan.pdf"))
  await add("broken.docx", "not a zip")
  await add("broken.pdf", "%PDF-1.7\nnothing")
  await add("locked.pdf", locked())
  await add("locked.xlsx", Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))
  await add("huge.txt", "")
  await truncate(join(documents, "huge.txt"), 51 * 1024 * 1024)
  await add("long.csv", "a;b\n".repeat(1_400_000))
  await add("picture.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]))

  await ready()
  const reasons = {
    "broken.docx": "damaged",
    "broken.pdf": "damaged",
    "huge.txt": "tooLarge",
    "locked.pdf": "encrypted",
    "locked.xlsx": "encrypted",
    "long.csv": "tooLarge",
    "picture.png": "unsupported",
    "scan.pdf": "scan",
  }
  expect(await status(store.list(directory))).toEqual(reasons)
  expect((await text("scan.pdf")).trim().split("\n")).toHaveLength(1)
})

test("a changed document gets a new copy, and a removed one loses its copy", async () => {
  const { add, documents, texts, ready, text } = await project()
  await add("a.txt", "first")
  await add("b.txt", "kept")
  await ready()
  await add("a.txt", "other")
  // The same size: only the time tells the two apart.
  await utimes(join(documents, "a.txt"), new Date(), new Date(Date.now() + 60_000))
  await ready()
  expect(await text("a.txt")).toContain("other")

  await writeFile(join(texts, "mine.md"), "a note a person wrote")
  await rm(join(documents, "a.txt"))
  await ready()
  expect((await readdir(texts)).sort()).toEqual(["b.txt.md", "mine.md"])
})

test("calls at once make one copy, and a list does not wait for it", async () => {
  const { add, store, directory, ready } = await project()
  await add("a.docx", await docx())
  const rename = spyOn(fs, "rename")

  const [first, second] = await Promise.all([store.list(directory), store.list(directory)])
  expect(first[0].text).toEqual({ status: "preparing" })
  expect(second[0].text).toEqual({ status: "preparing" })
  await ready()
  await store.list(directory)
  expect(rename).toHaveBeenCalledTimes(1)
  rename.mockRestore()
})

test("a list names each copy and what the document is about", async () => {
  const { add, documents, texts, ready, directory } = await project()
  await add("api.docx", await docx())
  const [document] = await ready()

  expect(document).toEqual({
    name: "api.docx",
    size: (await stat(join(documents, "api.docx"))).size,
    text: { status: "ready" },
    path: join(directory, "Документы", "api.docx"),
    copy: join(texts, "api.docx.md"),
    about: "API склада «Ромашка»",
  })
})

test("only documents are listed, and a project without them gets no folders", async () => {
  const { add, documents, directory, store, ready } = await project()
  for (const name of [".env", "AGENTS.md", "Thumbs.db", "desktop.ini", "~$api.docx"]) await add(name, "no")
  await mkdir(join(documents, "folder"))
  expect(await ready()).toEqual([])
  expect((await readdir(documents)).toSorted()).toEqual([".env", "AGENTS.md", "Thumbs.db", "desktop.ini", "folder", "~$api.docx"].toSorted())

  await rm(documents, { recursive: true })
  expect(await store.list(directory)).toEqual([])
  expect(await readdir(directory)).toEqual([])
})

test("a chat without a project has no documents, whatever folders it holds", async () => {
  const { directory, store } = await project()
  const chat = join(directory, "Loginom AI Agent", "Без проекта", "2026-12-01 Сводка")
  await mkdir(join(chat, "Документы"), { recursive: true })
  await writeFile(join(chat, "Документы", "a.txt"), "a")

  expect(await store.list(chat)).toEqual([])
})

test.skipIf(process.platform === "win32")("links are not followed", async () => {
  const own = await project()
  const outside = join(own.directory, "outside")
  await mkdir(outside)
  await writeFile(join(outside, "secret.txt"), "secret")
  await symlink(join(outside, "secret.txt"), join(own.documents, "link.txt"))
  await own.add("a.txt", "a")
  await symlink(outside, own.texts)
  expect((await own.store.list(own.directory)).map((document) => document.name)).toEqual(["a.txt"])

  const other = await project()
  await rm(other.documents, { recursive: true })
  await symlink(outside, other.documents)
  expect(await other.store.list(other.directory)).toEqual([])
  await delay(100)
  expect(await readdir(outside)).toEqual(["secret.txt"])
})
