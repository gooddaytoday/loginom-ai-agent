// The plain Markdown text of one of a project's documents, read by the agent in place of the file.
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises"
import { extname, join } from "node:path"
import { setImmediate as yieldTurn } from "node:timers/promises"
import { Parser } from "htmlparser2"
import { Uint8ArrayReader, ZipReader, type Entry } from "@zip.js/zip.js"
import { decodeText } from "./file-profile-core"
import { readXlsxTables, xml } from "./file-xlsx"

const MiB = 1024 * 1024
export const sourceLimit = 50 * MiB
export const textLimit = 5 * MiB
// Text is copied almost as it is, so a much larger source cannot fit; UTF-16 takes two bytes a letter.
const plainLimit = 2 * textLimit
// The agent's `read` cuts a line at 2000 characters.
const lineLimit = 1500
const sheetRows = 200

// Numbers stay as written: a long order number does not fit a JavaScript number.
// SAFETY: Bun implements source text access of `JSON.parse`; TypeScript's library does not describe it yet.
const exact = JSON as unknown as {
  parse(text: string, reviver: (key: string, value: unknown, context: { source: string }) => unknown): unknown
  rawJSON(source: string): unknown
}

export type Reason = "scan" | "unsupported" | "damaged" | "encrypted" | "tooLarge"

/** The document has no text, for a reason that lasts until the file changes. */
export class NoText extends Error {
  constructor(readonly reason: Reason) {
    super(reason)
  }
}

// Collects the lines and stops as soon as they cannot fit the copy.
function lines() {
  const all: string[] = []
  let size = 0

  const push = (line: string) => {
    size += Buffer.byteLength(line) + 1
    if (size > textLimit) throw new NoText("tooLarge")
    all.push(line)
  }

  return {
    push,
    block(text: string) {
      if (!text) return
      push(text)
      push("")
    },
    table(rows: string[][]) {
      const width = rows.reduce((max, row) => Math.max(max, row.length), 0)

      if (!width) return

      const line = (row: string[]) =>
        `| ${Array.from({ length: width }, (_, i) => (row[i] ?? "").replace(/\s+/g, " ").trim().replaceAll("|", "\\|")).join(" | ")} |`

      push(line(rows[0]))
      push(line(Array.from({ length: width }, () => "---")))
      for (const row of rows.slice(1)) push(line(row))
      push("")
    },
    text: () => all.join("\n"),
  }
}

// Nested tables are flattened into the cell that holds them.
function tables(out: ReturnType<typeof lines>) {
  const open: { rows: string[][]; cell: string }[] = []

  return {
    inside: () => open.length > 0,
    start: () => open.push({ rows: [], cell: "" }),
    row: () => open.at(-1)?.rows.push([]),
    add(text: string) {
      const table = open.at(-1)

      if (table) table.cell += text
    },
    cell() {
      const table = open.at(-1)

      if (!table) return
      table.rows.at(-1)?.push(table.cell)
      table.cell = ""
    },
    end() {
      const table = open.pop()

      if (!table) return
      const outer = open.at(-1)

      if (outer) outer.cell += ` ${table.rows.map((row) => row.join(" ")).join(" ")} `
      else out.table(table.rows)
    },
  }
}

function wrap(line: string) {
  const parts: string[] = []
  let rest = line

  while (rest.length > lineLimit) {
    const space = rest.lastIndexOf(" ", lineLimit)
    // A word longer than the limit is cut, but never between the halves of one character.
    const cut = space > 0 ? space : /[\uD800-\uDBFF]/.test(rest[lineLimit - 1]) ? lineLimit - 1 : lineLimit
    parts.push(rest.slice(0, cut))
    rest = rest.slice(space > 0 ? cut + 1 : cut)
  }

  return [...parts, rest]
}

function plain(bytes: Buffer) {
  const wide = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)

  // Windows-1251 decodes almost any bytes, so a binary file is told apart by its control bytes first.
  if (!wide) {
    let controls = 0

    for (const byte of bytes) {
      if (byte === 0) throw new NoText("unsupported")
      if (byte < 32 && ![9, 10, 12, 13, 26, 27].includes(byte)) controls++
    }

    if (controls > bytes.length / 100) throw new NoText("unsupported")
  }

  try {
    return decodeText(bytes)
  } catch {
    throw new NoText("unsupported")
  }
}

async function html(source: string, signal: AbortSignal) {
  const out = lines()
  const table = tables(out)
  let current = ""
  let skipped = 0
  let preformatted = 0
  let prefix = ""
  let link: { address: string; text: string } | undefined

  const flush = () => {
    const text = preformatted ? current : current.replace(/\s+/g, " ").trim()
    current = ""

    if (text.trim()) out.block(prefix + text)
    prefix = ""
  }

  const blocks = /^(p|div|section|article|header|footer|main|nav|aside|ul|ol|dl|dt|dd|blockquote|h[1-6]|li|br|hr|pre)$/
  const hidden = /^(script|style|template|noscript|title)$/

  const add = (text: string) => {
    if (table.inside()) table.add(text)
    else current += text
    if (current.length > textLimit) throw new NoText("tooLarge")
  }

  const parser = new Parser({
    onopentag(name, attrs) {
      if (hidden.test(name)) skipped++
      if (name === "a") link = /^https?:/i.test(attrs.href ?? "") ? { address: attrs.href, text: "" } : undefined
      if (name === "table") {
        if (!table.inside()) flush()
        table.start()
      }
      if (name === "tr") table.row()
      if (table.inside()) {
        if (blocks.test(name)) table.add(" ")
        return
      }
      if (blocks.test(name)) flush()
      if (/^h[1-6]$/.test(name)) prefix = `${"#".repeat(Number(name[1]))} `
      if (name === "li") prefix = "- "
      if (name === "pre") preformatted++
    },
    ontext(text) {
      if (skipped) return
      if (link) link.text += text
      add(text)
    },
    onclosetag(name) {
      // The address of a link is part of the documentation, unless its text says it already.
      if (name === "a" && link) {
        if (!link.text.includes(link.address)) add(` (${link.address})`)
        link = undefined
      }
      if (hidden.test(name)) skipped--
      if (name === "td" || name === "th") table.cell()
      if (name === "table") table.end()
      if (table.inside() || !blocks.test(name)) return
      flush()
      if (name === "pre") preformatted--
    },
  })

  for (let offset = 0; offset < source.length; offset += 65536) {
    signal.throwIfAborted()
    parser.write(source.slice(offset, offset + 65536))
    await yieldTurn()
  }

  parser.end()
  flush()

  return out.text()
}

async function docx(bytes: Buffer, signal: AbortSignal) {
  const zip = new ZipReader(new Uint8ArrayReader(new Uint8Array(bytes)), { useWebWorkers: false })
  const entries = new Map<string, Entry>()

  for (const entry of await zip.getEntries()) {
    if (entry.encrypted) throw new NoText("encrypted")
    if (
      entry.uncompressedSize > 100 * MiB ||
      (entry.uncompressedSize > 8 * MiB && entry.uncompressedSize / Math.max(1, entry.compressedSize) > 200)
    )
      throw new NoText("tooLarge")
    entries.set(entry.filename, entry)
  }

  // A heading is known by its style's name: a Russian Word gives the styles ids such as `1`.
  const levels = new Map<string, number>()
  let style = ""

  if (entries.has("word/styles.xml"))
    await xml(
      entries.get("word/styles.xml"),
      {
        open(tag, attrs) {
          if (tag === "style") style = attrs["w:styleId"]
          if (tag !== "name") return
          const heading = /^(?:heading ([1-6])|title)$/i.exec(attrs["w:val"] ?? "")

          if (heading) levels.set(style, Number(heading[1] ?? 1))
        },
      },
      { bytes: 0 },
      signal,
    )

  const out = lines()
  const table = tables(out)
  let paragraph = ""
  let prefix = ""
  let inside = false
  let fallback = 0

  await xml(
    entries.get("word/document.xml"),
    {
      open(tag, attrs) {
        // The fallback repeats the content of a drawing for old programs.
        if (tag === "Fallback") fallback++
        if (tag === "tbl") table.start()
        if (tag === "tr") table.row()
        if (tag === "t") inside = true
        if (tag === "tab") paragraph += " "
        if (tag === "br") paragraph += " "
        if (tag === "numPr") prefix ||= "- "
        if (tag === "pStyle") {
          const level = levels.get(attrs["w:val"])

          if (level) prefix = `${"#".repeat(level)} `
        }
      },
      text(text) {
        if (!inside || fallback) return
        paragraph += text
        if (paragraph.length > textLimit) throw new NoText("tooLarge")
      },
      close(tag) {
        if (tag === "Fallback") fallback--
        if (tag === "t") inside = false
        if (tag === "tc") table.cell()
        if (tag === "tbl") table.end()
        if (tag !== "p") return
        if (table.inside()) table.add(`${paragraph} `)
        else if (paragraph.trim()) out.block(prefix + paragraph.trim())
        paragraph = ""
        prefix = ""
      },
    },
    { bytes: 0 },
    signal,
  )

  return out.text()
}

async function pdf(bytes: Buffer, signal: AbortSignal) {
  const { getDocumentProxy } = await import("unpdf")
  // pdf.js takes the array over, and refuses a `Buffer`.
  const document = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 }).catch((error) => {
    throw new NoText(error instanceof Error && error.name === "PasswordException" ? "encrypted" : "damaged")
  })
  const out = lines()
  let empty = true

  try {
    for (let number = 1; number <= document.numPages; number++) {
      signal.throwIfAborted()
      const content = await (await document.getPage(number)).getTextContent()

      if (number > 1) out.block("---")
      let line = ""
      let top = 0
      let end = 0
      let column = false

      const flush = () => {
        if (line.trim()) {
          out.push(line.trim())
          empty = false
        }

        line = ""
        column = false
      }

      for (const item of content.items) {
        if (!("str" in item)) continue

        if (!item.str.trim()) {
          // The gap between the columns of a table comes as one wide space.
          if (item.width > 8) column = true
          if (item.hasEOL) flush()
          continue
        }

        const [, , , , x, y] = item.transform as number[]

        if (line && Math.abs(y - top) > 3) flush()

        if (line && (column || x - end > 1.5 * item.height)) line += " | "
        else if (line && x - end > 0.2 * item.height && !line.endsWith(" ")) line += " "

        line += item.str
        column = false
        top = y
        end = x + item.width
        if (item.hasEOL) flush()
      }

      flush()
    }
  } finally {
    await document.loadingTask.destroy()
  }

  if (empty) throw new NoText("scan")

  return out.text()
}

async function xlsx(file: string, scratch: string, signal: AbortSignal) {
  await mkdir(scratch, { recursive: true, mode: 0o700 })
  const directory = await mkdtemp(join(scratch, "document-"))

  try {
    const out = lines()

    for (const sheet of await readXlsxTables(file, directory, sheetRows, signal)) {
      out.block(`## ${sheet.name}`)
      out.table(sheet.rows)
      if (sheet.left) out.block(`Не показано строк: ${sheet.left}. Весь лист — в файле ${file}`)
    }

    return out.text()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function convert(file: string, size: number, scratch: string, signal: AbortSignal) {
  const extension = extname(file).toLowerCase()

  if (size > sourceLimit) throw new NoText("tooLarge")

  if (![".docx", ".pdf", ".xlsx", ".html", ".htm"].includes(extension) && size > plainLimit)
    throw new NoText("tooLarge")

  const bytes = await readFile(file, { signal })

  // Office protects a document with a password by wrapping it in an old compound file.
  if ([".docx", ".xlsx"].includes(extension) && bytes.subarray(0, 4).toString("hex") === "d0cf11e0")
    throw new NoText("encrypted")
  if (extension === ".docx") return docx(bytes, signal)
  if (extension === ".pdf") return pdf(bytes, signal)
  if (extension === ".xlsx") return xlsx(file, scratch, signal)

  const text = plain(bytes)

  if (extension === ".html" || extension === ".htm") return html(text, signal)
  if (extension !== ".json") return text

  try {
    return JSON.stringify(
      exact.parse(text, (_, value, context) => (typeof value === "number" ? exact.rawJSON(context.source) : value)),
      null,
      2,
    )
  } catch {
    return text
  }
}

/**
 * The text of a document. Throws `NoText` when the file itself has none; any other error means that the file could not
 * be read now, and it can be tried again.
 */
export async function documentText(file: string, size: number, scratch: string, signal: AbortSignal) {
  const deadline = AbortSignal.timeout(30_000)

  try {
    const text = await convert(file, size, scratch, AbortSignal.any([signal, deadline]))
    const wrapped = text.split(/\r\n|\r|\n/).flatMap(wrap).join("\n")

    if (Buffer.byteLength(wrapped) > textLimit) throw new NoText("tooLarge")

    return wrapped
  } catch (error) {
    signal.throwIfAborted()
    if (deadline.aborted) throw new NoText("tooLarge")
    if (error instanceof NoText) throw error
    // The system's errors have a code, such as a file that another program holds.
    if (error instanceof Error && "code" in error) throw error
    if (error instanceof Error && error.message.startsWith("LOGINOM_FILE_CHANGED")) throw error
    throw new NoText(error instanceof Error && /LIMIT|TOO_LARGE/.test(error.message) ? "tooLarge" : "damaged")
  }
}
