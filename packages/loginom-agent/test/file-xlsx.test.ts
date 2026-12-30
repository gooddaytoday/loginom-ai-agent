// XLSX profiles of the file tools (B2.5b2), ported from 0.4
// `a080f7725c:packages/opencode/test/tool/loginom-file-xlsx.test.ts` unchanged except three relative paths. The last
// two tests are new: they cover two guards that the 0.4 cases leave to other limits.
import { expect, spyOn, test } from "bun:test"
import type { BigIntStats, Stats } from "node:fs"
import * as fs from "node:fs/promises"
import { mkdtemp, readFile, rm, writeFile, appendFile, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { ZipWriter, Uint8ArrayWriter, TextReader, ZipReader, Uint8ArrayReader, TextWriter } from "@zip.js/zip.js"
import {
  profileFile,
  scanFile,
  sampleFile,
  profilePage,
  exactFileDigest,
  exactScanReceipt,
  loadProfile,
} from "../src/file-profile-core"
import { inspectReferenceFile } from "../../loginom-runtime/client/lib/file-reference.mjs"
import { validateExcelParameters } from "../../loginom-runtime/client/lib/imports-excel-parameters.mjs"

const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
const text = (col: string, row: number, value: string) =>
  `<c r="${col}${row}" t="inlineStr"><is><t>${value}</t></is></c>`
const num = (col: string, row: number, value: string, style = 0) =>
  `<c r="${col}${row}" s="${style}"><v>${value}</v></c>`
const header = `<row r="1">${text("A", 1, "region")}${text("B", 1, "amount")}</row>`
async function fixture(
  sheet: string,
  run: (path: string, dir: string) => Promise<void>,
  options: { epoch?: boolean; sst?: string; extra?: Record<string, string>; hidden?: boolean; merged?: string[] } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "xlsx-profile-test-"))
  try {
    const zip = new ZipWriter(new Uint8ArrayWriter())
    const parts = {
      "_rels/.rels":
        '<Relationships><Relationship Id="w" Type="x/officeDocument" Target="book/main.xml"/></Relationships>',
      "book/main.xml": `<workbook xmlns:r="r"><workbookPr date1904="${options.epoch ? 1 : 0}"/><sheets><sheet name="Sales" state="${options.hidden ? "hidden" : "visible"}" r:id="s"/></sheets></workbook>`,
      "book/_rels/main.xml.rels":
        '<Relationships><Relationship Id="s" Type="x/worksheet" Target="sheets/data.xml"/><Relationship Id="t" Type="x/sharedStrings" Target="strings.xml"/><Relationship Id="f" Type="x/styles" Target="styles.xml"/><Relationship Id="ext" Type="x/externalLink" TargetMode="External" Target="https://invalid.example/never-fetch"/></Relationships>',
      "book/sheets/data.xml": `<worksheet xmlns="${ns}"><dimension ref="A1:Z1048576"/><sheetData>${sheet}</sheetData>${options.merged ? `<mergeCells>${options.merged.map((ref) => `<mergeCell ref="${ref}"/>`).join("")}</mergeCells>` : ""}</worksheet>`,
      "book/strings.xml": `<sst><si><t>North</t></si>${options.sst ?? ""}</sst>`,
      "book/styles.xml":
        '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd.mm.yyyy"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="4"/></cellXfs></styleSheet>',
      ...options.extra,
    }
    for (const [name, value] of Object.entries(parts))
      await zip.add(name, new TextReader(value), { useWebWorkers: false })
    const path = join(dir, "disguised.bin") // detection must not use extension or xl/workbook.xml
    await writeFile(path, await zip.close())
    await run(path, join(dir, "session"))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
async function profile(path: string, dir: string, options = {}) {
  const p = await profileFile(path, dir, options)
  if (p.format !== "xlsx") throw Error("expected XLSX")
  return p
}
async function contents(path: string) {
  const zip = new ZipReader(new Uint8ArrayReader(new Uint8Array(await readFile(path))), { useWebWorkers: false })
  try {
    const result: Record<string, string> = {}
    for (const e of await zip.getEntries()) result[e.filename] = await e.getData!(new TextWriter())
    return result
  } finally {
    await zip.close()
  }
}

test("an exact XLSX scan and an attachment agree on an inode above 2^53", async () => {
  await fixture(header + `<row r="2">${text("A", 2, "North")}${num("B", 2, "25")}</row>`, async (path, dir) => {
    const mtime = 1_700_000_000
    await fs.utimes(path, mtime, mtime)
    const { stat, lstat } = fs
    const original = await stat(path, { bigint: true })
    const file = await fs.open(path, "r")
    const prototype = Object.getPrototypeOf(file) as fs.FileHandle
    const fstat = prototype.stat
    await file.close()

    const first = 2n ** 53n + 3n
    const second = first + 1n
    expect(Number(first)).toBe(Number(second))
    let inode = first
    const withInode = (info: Stats | BigIntStats | undefined) => {
      if (info && typeof info.ino === "bigint" && info.ino === original.ino && info.dev === original.dev)
        info.ino = inode
      if (info && typeof info.ino === "number" && info.ino === Number(original.ino) && info.dev === Number(original.dev))
        info.ino = Number(inode)
      return info
    }
    const withPathStat = (read: typeof stat) =>
      (async (...args: Parameters<typeof stat>) => withInode(await read(...args))) as typeof stat
    const pathStat = spyOn(fs, "stat").mockImplementation(withPathStat(stat))
    const linkStat = spyOn(fs, "lstat").mockImplementation(withPathStat(lstat))
    const handleStat = spyOn(prototype, "stat").mockImplementation(
      (async function (this: fs.FileHandle, ...args: Parameters<fs.FileHandle["stat"]>) {
        return withInode(await fstat.apply(this, args))
      }) as fs.FileHandle["stat"],
    )
    try {
      const attachment = await inspectReferenceFile(path)
      const p = await profile(path, dir)
      const scan = await scanFile(p.profile_id, dir)
      const stored = await loadProfile(p.profile_id, dir)
      expect(attachment.file_id).toBe(`${original.dev}:${first}`)
      expect(stored.identity.file_id).toBe(attachment.file_id)
      expect(await exactFileDigest(attachment, dir, "xlsx")).toBe(scan.sha256!)
      await delay(30)
      await fs.utimes(path, mtime + 1, mtime)
      expect((await exactScanReceipt(p.profile_id, dir))?.sha256).toBe(scan.sha256!)

      inode = second
      await expect(exactScanReceipt(p.profile_id, dir)).rejects.toThrow("LOGINOM_FILE_CHANGED")
      const rounded = { ...attachment, file_id: `${original.dev}:${Number(first)}` }
      expect(await exactFileDigest(rounded, dir, "xlsx")).toBeUndefined()

      // A legacy rounded ID could name a different real inode with identical bytes.
      delete stored.file_id_exact
      stored.identity.file_id = rounded.file_id
      await writeFile(join(dir, p.profile_id + ".json"), JSON.stringify(stored))
      expect(await exactFileDigest(rounded, dir, "xlsx")).toBeUndefined()
      await expect(exactScanReceipt(p.profile_id, dir)).rejects.toThrow("LOGINOM_FILE_CHANGED")
    } finally {
      handleStat.mockRestore()
      linkStat.mockRestore()
      pathStat.mockRestore()
    }
  })
})

test("Boolean XLSX settings preserve false, true and NULL for the Excel runtime", async () => {
  await fixture(
    `<row r="1">${text("A", 1, "Id")}${text("B", 1, "Active")}</row>` +
      `<row r="2">${num("A", 2, "1")}<c r="B2" t="b"><v>0</v></c></row>` +
      `<row r="3">${num("A", 3, "2")}<c r="B3" t="b"><v>1</v></c></row>` +
      `<row r="4">${num("A", 4, "3")}</row>`,
    async (path, dir) => {
      const p = await profile(path, dir)
      expect(p.settings_complete).toBe(true)
      expect(p.settings.excel.columns.map((c) => c.type)).toEqual(["integer", "boolean"])
      validateExcelParameters({ source: { artifact_id: "a", upload_operation_id: "u" },
        excel: { ...p.settings.excel, source_path: "/boolean.xlsx" } }, "xlsx",
        { inputs: [], mappings: [], finish: "done", read: { ports: [] } })
      expect((await scanFile(p.profile_id, dir)).records).toBe(3)
      const sample = await sampleFile(p.profile_id, dir)
      const xml = (await contents(sample.path))["xl/worksheets/sheet1.xml"]
      expect(xml).toContain('<c r="B2" s="0" t="b"><v>0</v></c>')
      expect(xml).toContain('<c r="B3" s="0" t="b"><v>1</v></c>')
      expect(xml).not.toContain('r="B4"')
      const again = await profile(sample.path, join(dir, "roundtrip"))
      expect(again.settings_complete).toBe(true)
      expect(again.settings.excel.columns).toEqual(p.settings.excel.columns)
    },
  )
})

test("container relationships, SST/inline, hidden sheet, settings and small XLSX sample", async () => {
  await fixture(
    header +
      '<row r="2"><c r="A2" t="s"><v>0</v></c>' +
      num("B", 2, "12.50", 2) +
      "</row>" +
      `<row r="4">${text("A", 4, "South")}${num("B", 4, "3.25", 2)}</row>`,
    async (path, dir) => {
      const p = await profile(path, dir)
      expect(p.sheets).toEqual([{ name: "Sales", visibility: "hidden" }])
      expect(p.declared_dimension).toBe("A1:Z1048576")
      expect(p.observed_dimension).toBe("A1:B4")
      expect(p.settings_complete).toBe(true)
      expect(p.settings.excel.columns.map((c) => c.type)).toEqual(["string", "real"])
      validateExcelParameters(
        {
          source: { artifact_id: "a", upload_operation_id: "u" },
          excel: { ...p.settings.excel, source_path: "/sample.xlsx" },
        },
        "xlsx",
        { inputs: [], mappings: [], finish: "done", read: { ports: [] } },
      )
      expect((await scanFile(p.profile_id, dir)).records).toBe(3) // missing row 3 is imported
      const sample = await sampleFile(p.profile_id, dir)
      expect(sample.path.endsWith(".xlsx")).toBe(true)
      expect(sample.manifest.bytes).toBeLessThanOrEqual(8388608)
      const xml = await contents(sample.path)
      expect(xml["xl/worksheets/sheet1.xml"]).toContain('t="inlineStr"')
      expect(xml["xl/worksheets/sheet1.xml"]).toContain('<row r="3"></row>')
      expect(xml["xl/styles.xml"]).toContain('formatCode="dd.mm.yyyy"')
      expect(xml["xl/styles.xml"]).toContain('numFmtId="4"')
      const again = await profile(sample.path, join(dir, "sample-profile"))
      expect(again.settings.excel.columns).toEqual(p.settings.excel.columns)
      expect((await scanFile(again.profile_id, join(dir, "sample-profile"))).records).toBe(3)
      expect((await readdir(dir)).some((p) => p.startsWith(".xlsx-"))).toBe(false)
    },
    { hidden: true },
  )
})

test.each([false, true])("1900/1904 dates and cached formula values (%s)", async (epoch) => {
  await fixture(
    header + `<row r="2">${num("A", 2, "45000", 1)}<c r="B2"><f>1+1</f><v>2</v></c></row>`,
    async (path, dir) => {
      const p = await profile(path, dir)
      expect(p.date_system).toBe(epoch ? "1904" : "1900")
      expect(p.settings.excel.columns[0].type).toBe("datetime")
      expect(p.formulas).toBe(1)
      const s = await sampleFile(p.profile_id, dir)
      expect("formulas_as_cached_values" in s.manifest && s.manifest.formulas_as_cached_values).toBe(1)
      const xml = await contents(s.path)
      expect(xml["xl/workbook.xml"]).toContain(`date1904="${epoch ? 1 : 0}"`)
      expect(xml["xl/worksheets/sheet1.xml"]).not.toContain("<f>")
      expect(xml["xl/worksheets/sheet1.xml"]).toContain('<c r="A2" s="1" t="n"><v>45000</v>')
    },
    { epoch },
  )
})

test("formula without cache is explicit incompleteness and sample refusal", async () => {
  await fixture(header + `<row r="2">${text("A", 2, "North")}<c r="B2"><f>1+1</f></c></row>`, async (path, dir) => {
    const p = await profile(path, dir)
    expect(p.settings_complete).toBe(false)
    expect(p.missing_cached_values).toBe(1)
    const scan = await scanFile(p.profile_id, dir)
    expect(scan.first_violation).toMatchObject({ sheet: "Sales", row: 2, column: 2, expected_type: "cached value" })
    await expect(sampleFile(p.profile_id, dir)).rejects.toThrow("formula without cached value: Sales!B2")
    // Its value is unknown, so this scan proves nothing about the full file.
    expect(await exactScanReceipt(p.profile_id, dir)).toBeUndefined()
  })
})

test("twelve-column worksheet returns complete import settings", async () => {
  await fixture(
    '<row r="1">' +
      Array.from({ length: 12 }, (_, i) => text(String.fromCharCode(65 + i), 1, `Field${i}`)).join("") +
      '</row><row r="2">' +
      Array.from({ length: 12 }, (_, i) => num(String.fromCharCode(65 + i), 2, String(i))).join("") +
      "</row>",
    async (path, dir) => {
      const p = await profile(path, dir)
      expect(p.settings_complete).toBe(true)
      expect(p.settings.excel.columns).toHaveLength(12)
      validateExcelParameters(
        {
          source: { artifact_id: "a", upload_operation_id: "u" },
          excel: { ...p.settings.excel, source_path: "/wide.xlsx" },
        },
        "xlsx",
        { inputs: [], mappings: [], finish: "done", read: { ports: [] } },
      )
    },
  )
})

test("wide worksheet profiles within 8 KiB but is not importable", async () => {
  await fixture(
    '<row r="1">' +
      Array.from({ length: 120 }, (_, i) =>
        text(
          String.fromCharCode(65 + Math.floor(i / 26) - 1).replace("@", "") + String.fromCharCode(65 + (i % 26)),
          1,
          `field${i}`,
        ),
      ).join("") +
      "</row>",
    async (path, dir) => {
      const p = await profile(path, dir)
      expect(p.columns_total).toBe(120)
      expect(p.settings_complete).toBe(false)
      expect(p.settings_incomplete_reason).toContain("1–64")
      expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThanOrEqual(8192)
      expect(p.continuation).not.toBeNull()
      const next = await profilePage(p.profile_id, dir, p.continuation!)
      expect(Buffer.byteLength(JSON.stringify(next))).toBeLessThanOrEqual(8192)
    },
  )
})

test("generated technical names cannot collide with existing ASCII headers", async () => {
  await fixture(
    `<row r="1">${text("A", 1, "Column2")}${text("B", 1, "Сумма")}</row><row r="2">${text("A", 2, "North")}${num("B", 2, "1.25")}</row>`,
    async (path, dir) => {
      const p = await profile(path, dir)
      expect(new Set(p.settings.excel.columns.map((c) => c.name)).size).toBe(2)
      validateExcelParameters(
        {
          source: { artifact_id: "a", upload_operation_id: "u" },
          excel: { ...p.settings.excel, source_path: "/sample.xlsx" },
        },
        "xlsx",
        { inputs: [], mappings: [], finish: "done", read: { ports: [] } },
      )
    },
  )
})

test("blank row policy, header policy and first type mismatch", async () => {
  const rows =
    header +
    `<row r="2">${text("A", 2, "North")}${num("B", 2, "1.25")}</row><row r="3"/>` +
    `<row r="5">${text("A", 5, "South")}${text("B", 5, "bad")}</row>`
  await fixture(rows, async (path, dir) => {
    const p = await profile(path, dir)
    const scan = await scanFile(p.profile_id, dir)
    expect(scan.records).toBe(4)
    expect(scan.first_violation).toMatchObject({
      sheet: "Sales",
      row: 5,
      column: 2,
      logical_record: 4,
      expected_type: "real",
      example: "bad",
    })
    const skip = await profile(path, dir, { blank_rows: "skip" })
    expect(skip.settings_complete).toBe(false)
    expect((await scanFile(skip.profile_id, dir)).records).toBe(2)
    const noHeader = await profile(path, dir, { header_rows: 0 })
    expect(noHeader.settings_complete).toBe(false)
    expect((await scanFile(noHeader.profile_id, dir)).records).toBe(5)
  })
})

test("late mismatch outside quick prefix and deterministic reservoir", async () => {
  let rows = header
  for (let r = 2; r <= 100002; r++)
    rows += `<row r="${r}">${text("A", r, "North")}${r === 100002 ? text("B", r, "late") : num("B", r, "1.25")}</row>`
  await fixture(rows, async (path, dir) => {
    const p = await profile(path, dir)
    expect(p.status).toBe("partial")
    // Repeated rows are counted over the whole sheet only.
    expect(p.notes).toBeUndefined()
    const scan = await scanFile(p.profile_id, dir)
    expect(scan.notes?.join()).toContain("in every column: 99999 (row 3 repeats row 2, row 4 repeats row 2, …)")
    expect(scan.records).toBe(100001)
    expect(scan.first_violation).toMatchObject({ row: 100002, column: 2, logical_record: 100001 })
    const a = await sampleFile(p.profile_id, dir, { seed: 42, max_records: 40, max_bytes: 10000 })
    const b = await sampleFile(p.profile_id, dir, { seed: 42, max_records: 40, max_bytes: 10000 })
    expect(a.manifest.sha256).toBe(b.manifest.sha256)
    expect(a.manifest.bytes).toBeLessThanOrEqual(10000)
    expect(a.manifest.full_file_validated).toBe(false)
  })
}, 30000)

test("changed source invalidates profile pages, scans and samples", async () => {
  await fixture(header, async (path, dir) => {
    const p = await profile(path, dir)
    await appendFile(path, "changed")
    await expect(profilePage(p.profile_id, dir)).rejects.toThrow("LOGINOM_FILE_CHANGED")
    await expect(scanFile(p.profile_id, dir)).rejects.toThrow("LOGINOM_FILE_CHANGED")
    await expect(sampleFile(p.profile_id, dir)).rejects.toThrow("LOGINOM_FILE_CHANGED")
  })
})

test("exact scan finding a late missing formula cache makes settings incomplete", async () => {
  const rows =
    header +
    Array.from({ length: 100000 }, (_, i) => {
      const r = i + 2
      return `<row r="${r}">${text("A", r, "North")}${i === 99999 ? `<c r="B${r}"><f>1+1</f></c>` : num("B", r, "1.25")}</row>`
    }).join("")
  await fixture(rows, async (path, dir) => {
    const p = await profile(path, dir)
    expect(p.coverage.eof).toBe(false)
    expect(p.settings_complete).toBe(true)
    await scanFile(p.profile_id, dir)
    const full = await profilePage(p.profile_id, dir)
    expect(full.settings_complete).toBe(false)
    expect("missing_cached_values" in full && full.missing_cached_values).toBe(1)
  })
}, 30000)

test("ZIP expansion, XML depth, cell size and DTD limits", async () => {
  for (const sheet of [
    "<a>".repeat(70) + "</a>".repeat(70),
    header + `<row r="2">${text("A", 2, "x".repeat(1048577))}</row>`,
    "<!DOCTYPE a [<!ENTITY x 'y'>]><a>&x;</a>",
    "x".repeat(9 * 1048576),
    "<a><b></a>",
    "<a>",
  ]) {
    await fixture(sheet, async (path, dir) => {
      await expect(profileFile(path, dir)).rejects.toThrow(/LOGINOM_FILE_XLSX_(LIMIT|UNSUPPORTED)/)
      expect((await readdir(dir)).some((p) => p.startsWith(".xlsx-"))).toBe(false)
    })
  }
})

test("large SST has a bounded quick prefix and exact scan resolves its disk index", async () => {
  const sst = Array.from(
    { length: 75000 },
    (_, i) => `<si><t>${i}-abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789</t></si>`,
  ).join("")
  await fixture(
    header +
      [75000, 74999]
        .map((text, i) => `<row r="${i + 2}"><c r="A${i + 2}" t="s"><v>${text}</v></c>${num("B", i + 2, "1.25")}</row>`)
        .join(""),
    async (path, dir) => {
      const p = await profile(path, dir)
      expect(p.settings_complete).toBe(false)
      expect(p.settings_incomplete_reason).toContain("Shared strings")
      // Both texts are still unread: the rows only look alike.
      expect(p.notes).toBeUndefined()
      expect(p.coverage.bytes_read).toBeLessThanOrEqual(8388608)
      const scan = await scanFile(p.profile_id, dir)
      expect(scan.records).toBe(2)
      expect(scan.notes).toBeUndefined()
      const full = await profilePage(p.profile_id, dir)
      expect(full.settings_complete).toBe(true)
      const sample = await sampleFile(p.profile_id, dir)
      const xml = await contents(sample.path)
      expect(xml["xl/worksheets/sheet1.xml"]).toContain("74999-abcdefghijklmnopqrstuvwxyz")
      expect((await readdir(dir)).some((p) => p.startsWith(".xlsx-"))).toBe(false)
    },
    { sst },
  )
}, 30000)

test("cancelled scan stays partial without an exact count", async () => {
  await fixture(header + `<row r="2">${text("A", 2, "N")}${num("B", 2, "1")}</row>`, async (path, dir) => {
    const p = await profile(path, dir),
      controller = new AbortController()
    controller.abort()
    const scan = await scanFile(p.profile_id, dir, { signal: controller.signal })
    expect(scan.status).toBe("partial")
    expect(scan.records).toBeUndefined()
  })
})

test("XLSX exact receipt retains selected worksheet and count policies", async () => {
  await fixture(header + `<row r="2">${text("A", 2, "North")}${num("B", 2, "1")}</row>`, async (path, dir) => {
    const p = await profile(path, dir, { sheet_name: "Sales", header_rows: 1, blank_rows: "import" })
    expect(await exactScanReceipt(p.profile_id, dir)).toBeUndefined()
    await scanFile(p.profile_id, dir)
    const receipt = await exactScanReceipt(p.profile_id, dir)
    expect(receipt?.records).toBe(1)
    expect(receipt?.xlsx).toEqual({ sheet_name: "Sales", sheet_index: 1, header_rows: 1, blank_rows: "import" })
  })
})

test("C1 profiles sixteen fields and eleven compound header rows for native Excel", async () => {
  const source = new URL(
    "../../../docs/node-development/nodes/imports-excel/acceptance/capabilities/fixtures/",
    import.meta.url,
  )
  for (const [file, header_rows, width] of [
    ["wide16.xlsx", 1, 16],
    ["headers11.xlsx", 11, 2],
  ] as const) {
    const dir = await mkdtemp(join(tmpdir(), "xlsx-c1-"))
    try {
      const p = await profile(new URL(file, source).pathname, dir, { header_rows })
      expect(p.settings_complete).toBe(true)
      expect(p.columns_total).toBe(width)
      expect(p.settings.excel.header_rows).toBe(header_rows)
      if (header_rows === 11)
        // D38: Loginom's label joins the header band with "|"; the field name stays the "_" join.
        expect(p.settings.excel.columns.map((c) => [c.source_name, c.name])).toEqual([
          [Array(11).fill("Id").join("|"), Array(11).fill("Id").join("_")],
          [Array(11).fill("Amount").join("|"), Array(11).fill("Amount").join("_")],
        ])
      validateExcelParameters(
        {
          source: { artifact_id: "a", upload_operation_id: "u" },
          excel: { ...p.settings.excel, source_path: "/source.xlsx" },
        },
        "xlsx",
        { inputs: [], mappings: [], finish: "done", read: { ports: [] } },
      )
      expect((await scanFile(p.profile_id, dir)).records).toBe(2)
      if (header_rows === 11) {
        const sampled = await sampleFile(p.profile_id, dir)
        const again = await profile(sampled.path, join(dir, "sample"), { header_rows })
        expect(again.settings.excel.columns).toEqual(p.settings.excel.columns)
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
})
test("C1 bounds: profile 64/65 fields and 1000/1001 header rows without relaxing pagination", async () => {
  const column = (n: number) =>
    n < 26
      ? String.fromCharCode(65 + n)
      : String.fromCharCode(64 + Math.floor(n / 26)) + String.fromCharCode(65 + (n % 26))
  for (const width of [64, 65])
    await fixture(
      `<row r="1">${Array.from({ length: width }, (_, i) => text(column(i), 1, "C" + i)).join("")}</row><row r="2">${Array.from({ length: width }, (_, i) => num(column(i), 2, String(i))).join("")}</row>`,
      async (path, dir) => {
        const p = await profile(path, dir)
        expect(p.columns_total).toBe(width)
        expect(p.settings_incomplete_reason.includes("1–64")).toBe(width === 65)
        const columns = [...p.columns]
        for (let next = p.continuation; next; ) {
          const page = await profilePage(p.profile_id, dir, next)
          columns.push(...page.columns)
          next = page.continuation
        }
        expect(columns.length).toBe(width)
      },
    )
  await fixture(
    `<row r="1">${text("A", 1, "Id")}</row><row r="1001">${num("A", 1001, "7")}</row>`,
    async (path, dir) => {
      const p = await profile(path, dir, { header_rows: 1000 })
      expect(p.settings_complete).toBe(true)
      expect((await scanFile(p.profile_id, dir)).records).toBe(1)
      await expect(profile(path, join(dir, "too-many"), { header_rows: 1001 })).rejects.toThrow("0..1000")
    },
  )
})

// New: a sample before the exact scan refuses a workbook whose shared strings exceed the quick budget.
test("a sample before the exact scan refuses an incomplete shared string index", async () => {
  const sst = Array.from(
    { length: 75000 },
    (_, i) => `<si><t>${i}-abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789</t></si>`,
  ).join("")
  await fixture(
    header + '<row r="2"><c r="A2" t="s"><v>75000</v></c>' + num("B", 2, "1.25") + "</row>",
    async (path, dir) => {
      const p = await profile(path, dir)
      await expect(sampleFile(p.profile_id, dir)).rejects.toThrow("shared string index incomplete")
    },
    { sst },
  )
}, 30000)

// New: a worksheet member over 8 MiB with a compression ratio over 200 is refused before it is inflated, even when its
// XML is well-formed.
test("a highly compressed worksheet over 8 MiB is refused as ZIP expansion", async () => {
  await fixture(header + "<b/>".repeat(2.5 * 1048576), async (path, dir) => {
    await expect(profileFile(path, dir)).rejects.toThrow("LOGINOM_FILE_XLSX_LIMIT: ZIP expansion")
  })
}, 30000)

// D35 live P08 №2/№3 (Beta 2): a report title above the table led the agent to rows_to_skip:3. The refusal said
// «select a tabular sheet», and in №3 the agent gave up. Excel has no row skip: rows above the table are header rows.
test("D35 rows_to_skip on an Excel sheet is refused with the header_rows that covers the rows above the table", async () => {
  await fixture(
    `<row r="1">${text("A", 1, "Report")}</row><row r="4">${text("A", 4, "region")}${text("B", 4, "amount")}</row>` +
      `<row r="5">${text("A", 5, "north")}${num("B", 5, "7")}</row>`,
    async (path, dir) => {
      for (const [options, rows] of [[{ rows_to_skip: 3 }, 4], [{ rows_to_skip: 3, header_rows: 2 }, 5]] as const)
        await expect(profile(path, join(dir, "skip-" + rows), options)).rejects.toThrow(
          `LOGINOM_FILE_XLSX_UNSUPPORTED: Excel import has no rows_to_skip; the rows above the table are header rows. Repeat loginom_file_profile on the same sheet without rows_to_skip and with header_rows:${rows}`,
        )
      const p = await profile(path, join(dir, "header"), { header_rows: 4 })
      expect(p.settings_complete).toBe(true)
    },
  )
})

// D37 live P08 №4 (Beta 2): rows 2–3 between the report title and the table header are absent from the sheet XML.
// The sample renumbered rows densely, so header_rows:4 of the sample joined two data rows into the names
// (…item_code_IT_0001_IT_0002) and Loginom read 248 of 250 rows.
test("D37 an XLSX sample keeps empty rows inside the header band", async () => {
  await fixture(
    `<row r="1">${text("A", 1, "Report")}</row><row r="4">${text("A", 4, "region")}${text("B", 4, "amount")}</row>` +
      `<row r="5">${text("A", 5, "north")}${num("B", 5, "7")}</row><row r="6">${text("A", 6, "south")}${num("B", 6, "9")}</row>`,
    async (path, dir) => {
      const p = await profile(path, dir, { header_rows: 4 })
      expect((await scanFile(p.profile_id, dir)).records).toBe(2)
      const sample = await sampleFile(p.profile_id, dir)
      const xml = (await contents(sample.path))["xl/worksheets/sheet1.xml"]
      expect(xml).toContain('<row r="2"></row><row r="3"></row><row r="4">')
      expect(xml).toContain('<c r="A5" s="0" t="inlineStr"><is><t xml:space="preserve">north</t></is></c>')
      const again = await profile(sample.path, join(dir, "roundtrip"), { header_rows: 4 })
      expect(again.settings.excel.columns.map((c) => c.name)).toEqual(p.settings.excel.columns.map((c) => c.name))
      expect((await scanFile(again.profile_id, join(dir, "roundtrip"))).records).toBe(2)
    },
  )
})

// D35b live P08 №5 (Beta 2, a69bb60f75): the first profile call still used rows_to_skip on the XLSX and was refused.
// The tool input must say before the call that XLSX has no row skip and that title rows count as header rows.
test("D35b the profile tool input routes rows above an XLSX table to header_rows", async () => {
  const { fileTools } = await import("../src/file-profile")
  const tool = fileTools({ ask: async () => {}, authorize: async () => ({}) } as never, tmpdir()).find((t) => t.name === "loginom_file_profile")!
  const props = (tool.input as { properties: Record<string, { description?: string }> }).properties
  expect(props.rows_to_skip.description).toBe("CSV/TXT only. XLSX has no row skip: count rows above the table (a report title) in header_rows.")
  expect(props.header_rows.description).toContain("including title rows above the table")
})

// D38 live P08 №5 (Beta 2, ses_d81d5c4fdffdptPs1K711om771, calls 10–12): header_rows 4 gave source_name
// «Остатки на 01.12.2026_item_code», while Loginom labels the field «Остатки на 01.12.2026|item_code» and names it
// «Ostatki_na_01_12_2026_item_code»; the procedure matched neither and the import FAILED. lab-3 probe: the label is
// the band's nonempty cell texts verbatim, joined by "|" (empty rows and cells skipped, spaces, №, commas, dots kept).
test("D38 a multi-row Excel header gives Loginom's own label as source_name", async () => {
  await fixture(
    `<row r="1">${text("A", 1, "Отчёт по складу")}</row>` +
      `<row r="3">${text("A", 3, "Остатки на 01.12.2026")}${text("B", 3, "Склад №1, г. Москва")}${text("C", 3, "Цена, руб.")}${num("D", 3, "2026")}</row>` +
      `<row r="4">${text("A", 4, "item code")}${text("B", 4, "warehouse")}${text("D", 4, "Итог  двойной   пробел")}</row>` +
      `<row r="5">${text("A", 5, "SKU-001")}${text("B", 5, "Москва")}${num("C", 5, "101")}${num("D", 5, "0.5")}</row>`,
    async (path, dir) => {
      const p = await profile(path, dir, { header_rows: 4 })
      expect(p.settings.excel.columns.map((c) => c.source_name)).toEqual([
        "Отчёт по складу|Остатки на 01.12.2026|item code",
        "Склад №1, г. Москва|warehouse",
        "Цена, руб.",
        "2026|Итог  двойной   пробел",
      ])
      expect(p.settings.excel.columns.map((c) => c.label)).toEqual(p.settings.excel.columns.map((c) => c.source_name))
      expect(p.settings.excel.columns.map((c) => c.name)).toEqual(["Column1", "Column2", "Column3", "Column4"])
    },
  )
})

// Merged cells (run 02a): an ordinary export with a report title merged over the table was refused as a whole. The
// expected names, widths and row counts below are what Loginom gave for the same sheets in a live import.
const table = (row: number) =>
  `<row r="${row}">${text("A", row, "Склад")}${text("B", row, "Товар")}${text("C", row, "Кол")}${text("D", row, "Дата")}</row>` +
  [["Центр", "Чай"], ["Центр", "Мыло"], ["Юг", "Сок"]]
    .map(([a, b], i) => {
      const r = row + 1 + i
      return `<row r="${r}">${text("A", r, a)}${text("B", r, b)}${num("C", r, String(i + 1))}${num("D", r, String(46000 + i), 1)}</row>`
    })
    .join("")
const sources = (p: Awaited<ReturnType<typeof profile>>) => p.settings.excel.columns.map((c) => c.source_name)
const accepted = (p: Awaited<ReturnType<typeof profile>>) =>
  validateExcelParameters(
    { source: { artifact_id: "a", upload_operation_id: "u" }, excel: { ...p.settings.excel, source_path: "/book.xlsx" } },
    "xlsx",
    { inputs: [], mappings: [], finish: "done", read: { ports: [] } },
  )
// The sample imports into the same columns as the full file.
async function sampled(p: Awaited<ReturnType<typeof profile>>, dir: string) {
  const sample = await sampleFile(p.profile_id, dir)
  const again = await profile(sample.path, join(dir, "again"), { header_rows: p.header_rows })
  expect(again.settings.excel.columns).toEqual(p.settings.excel.columns)
  return (await contents(sample.path))["xl/worksheets/sheet1.xml"]
}

test("a title merged above the table leaves the sheet importable and is part of the names it covers", async () => {
  await fixture(
    `<row r="1">${text("A", 1, "Остатки")}</row><row r="2">${text("A", 2, "Период: 2026")}</row>` + table(4),
    async (path, dir) => {
      const p = await profile(path, dir, { header_rows: 4 })
      expect(p.settings_complete).toBe(true)
      expect(sources(p)).toEqual(["Остатки|Период: 2026|Склад", "Остатки|Товар", "Остатки|Кол", "Остатки|Дата"])
      expect(p.settings.excel.columns.map((c) => c.type)).toEqual(["string", "string", "integer", "datetime"])
      expect(p.notes?.join(" ")).toContain("A1:D1")
      expect(p.notes?.join(" ")).toContain("copy settings.excel.columns")
      accepted(p)
      expect(p.record_estimate.value).toBe(3)
      expect((await scanFile(p.profile_id, dir)).records).toBe(3)
      await sampled(p, dir)
    },
    { merged: ["A1:D1"] },
  )
})

test("the first profile of a sheet with a merged title shows the rows and asks for header_rows, not for another file", async () => {
  await fixture(
    `<row r="1">${text("A", 1, "Остатки")}</row>` + table(4),
    async (path, dir) => {
      const p = await profile(path, dir)
      expect(p.settings_complete).toBe(false)
      expect(p.settings_incomplete_reason).toContain("A1:D1")
      expect(p.settings_incomplete_reason).toContain("header_rows")
      expect(p.first_rows.find((r) => r.row === 4)?.values).toEqual(["Склад", "Товар", "Кол", "Дата"])
    },
    { merged: ["A1:D1"] },
  )
})

test("merged cells in the data are named in the profile: only the first cell holds the value", async () => {
  await fixture(
    `<row r="1">${text("A", 1, "Склад")}${text("B", 1, "Товар")}${text("C", 1, "Кол")}</row>` +
      `<row r="2">${text("A", 2, "Центр")}${text("B", 2, "Чай")}${num("C", 2, "1")}</row>` +
      `<row r="3">${text("A", 3, "тень")}${text("B", 3, "Мыло")}${num("C", 3, "2")}</row>` +
      `<row r="4">${text("A", 4, "Юг")}${text("B", 4, "Итого по югу")}</row>` +
      `<row r="5"><c r="A5"/>${text("B", 5, "Сок")}${num("C", 5, "4")}</row>` +
      `<row r="6">${text("A", 6, "Север")}${text("B", 6, "Соль")}${num("C", 6, "5")}</row>` +
      `<row r="7">${text("B", 7, "Мука")}${num("C", 7, "6")}</row>`,
    async (path, dir) => {
      const p = await profile(path, dir)
      expect(p.settings_complete).toBe(true)
      expect(sources(p)).toEqual(["Склад", "Товар", "Кол"])
      expect(p.notes).toHaveLength(1)
      expect(p.notes![0]).toContain("Merged ranges in the data: 4 (A2:A3, B4:C4, A4:A5, …)")
      expect(p.notes![0]).toContain("A «Склад», C «Кол»")
      expect(p.notes![0]).not.toContain("A6:A7")
      expect((await scanFile(p.profile_id, dir)).records).toBe(6)
      const xml = await sampled(p, dir)
      // Loginom drops the value that the file keeps under a merged range, so the sample must not bring it back.
      expect(xml).not.toContain("тень")
      expect(xml).toContain("Центр")
    },
    { merged: ["A2:A3", "B4:C4", "A4:A5", "A6:A7"] },
  )
})

// Run 12d (27.12), the same for a sheet. A note, not an anomaly: an anomaly makes the settings incomplete.
test("a sheet names its rows that repeat another row completely, in the profile and in the scan", async () => {
  const shared = (col: string, row: number) => `<c r="${col}${row}" t="s"><v>0</v></c>`
  const rows =
    header +
    `<row r="2">${text("A", 2, "North")}${num("B", 2, "10")}</row>` +
    `<row r="3">${text("A", 3, "South")}${num("B", 3, "10")}</row><row r="4"/><row r="5"/>` +
    `<row r="7">${shared("A", 7)}${num("B", 7, "10")}</row>` +
    `<row r="8">${text("A", 8, "South")}</row><row r="9">${text("B", 9, "South")}</row>` +
    `<row r="10">${text("A", 10, "")}${text("B", 10, " ")}</row><row r="11">${text("A", 11, "")}${text("B", 11, " ")}</row>`
  const note = expect.stringContaining("Rows that repeat another row in every column: 1 (row 7 repeats row 2).")
  await fixture(rows, async (path, dir) => {
    const p = await profile(path, dir)
    expect(p.status).toBe("sampled")
    expect(p.notes).toEqual([note])
    expect(p.anomalies).toEqual([])
    expect(p.settings_complete).toBe(true)
    expect((await scanFile(p.profile_id, dir)).notes).toEqual([note])
  })
  // A formula without a cached value leaves the row unknown.
  const formula = (row: number) => `<row r="${row}">${text("A", row, "North")}<c r="B${row}"><f>1+${row}</f></c></row>`
  await fixture(header + formula(2) + formula(3), async (path, dir) => {
    const p = await profile(path, dir)
    expect(p.notes).toBeUndefined()
    expect((await scanFile(p.profile_id, dir)).notes).toBeUndefined()
  })
})

// A cell merged down over several rows keeps its value in the first one: the others look alike and are not.
test("rows under cells merged down are not called repeats, a merged totals row changes nothing", async () => {
  const rows =
    header +
    ["North", "", "South", ""]
      .map((region, i) => `<row r="${i + 2}">${region && text("A", i + 2, region)}${num("B", i + 2, "10")}</row>`)
      .join("")
  for (const [merged, repeated] of [[["A2:A3", "A4:A5"], false], [["A5:B5"], true]] as const)
    await fixture(
      rows,
      async (path, dir) => {
        const p = await profile(path, dir)
        const scan = await scanFile(p.profile_id, dir)
        expect(p.notes?.some((note) => note.includes("row 5 repeats row 3"))).toBe(repeated)
        expect(scan.notes?.length ?? 0).toBe(repeated ? 1 : 0)
      },
      { merged: [...merged] },
    )
})

test("merged header cells give the names that Loginom gives", async () => {
  const cell = (ref: string, value: string) => text(ref.slice(0, 1), Number(ref.slice(1)), value)
  for (const [rows, merged, header_rows, names] of [
    // a group over two columns, names down two rows
    [
      `<row r="1">${cell("A1", "Склад")}${cell("B1", "Остаток")}${cell("D1", "Дата")}</row><row r="2">${cell("B2", "Кол")}${cell("C2", "Сумма")}</row>` +
        `<row r="3">${cell("A3", "Центр")}${num("B", 3, "1")}${num("C", 3, "10")}${num("D", 3, "46000", 1)}</row>`,
      ["A1:A2", "B1:C1", "D1:D2"],
      2,
      ["Склад", "Остаток|Кол", "Остаток|Сумма", "Дата"],
    ],
    // a block of two rows with values that Excel does not show
    [
      `<row r="1">${cell("A1", "Остатки")}${cell("D1", "тень")}</row><row r="3">${cell("A3", "Фирма")}${cell("B3", "тень")}${cell("C3", "Период")}</row>` + table(4),
      ["A1:D2", "A3:B3", "C3:D3"],
      4,
      ["Остатки|Фирма|Склад", "Остатки|Фирма|Товар", "Остатки|Период|Кол", "Остатки|Период|Дата"],
    ],
    // a title wider than the table: Loginom reads the columns under it as well
    [
      `<row r="1">${cell("A1", "Остатки")}</row>` + table(3),
      ["A1:F1"],
      3,
      ["Остатки|Склад", "Остатки|Товар", "Остатки|Кол", "Остатки|Дата", "Остатки", "Остатки"],
    ],
    // one name over two columns, as accounting programs lay out a report
    [
      `<row r="1">${cell("A1", "Отчёт")}</row><row r="2">${cell("A2", "Товар")}${cell("C2", "Сумма")}</row>` +
        `<row r="3">${cell("A3", "Чай")}${num("C", 3, "10")}</row><row r="4">${cell("A4", "Сок")}${num("C", 4, "20")}</row>`,
      ["A1:D1", "A2:B2", "C2:D2", "A3:B3", "C3:D3", "A4:B4", "C4:D4"],
      2,
      ["Отчёт|Товар", "Отчёт|Товар", "Отчёт|Сумма", "Отчёт|Сумма"],
    ],
    // a range from the header into the data
    [
      `<row r="1">${cell("A1", "Склад")}${cell("B1", "Товар")}</row><row r="2">${cell("B2", "Чай")}</row><row r="3">${cell("A3", "Юг")}${cell("B3", "Сок")}</row>`,
      ["A1:A2"],
      1,
      ["Склад", "Товар"],
    ],
  ] as const)
    await fixture(
      rows,
      async (path, dir) => {
        const p = await profile(path, dir, { header_rows })
        expect(sources(p)).toEqual([...names])
        expect(p.settings_incomplete_reason).toBe("")
        expect(new Set(p.settings.excel.columns.map((c) => c.name)).size).toBe(names.length)
        accepted(p)
        await sampled(p, dir)
      },
      { merged: [...merged] },
    )
})

test("a long merged title keeps the exact source names and gives short labels", async () => {
  const title = "Оборотно-сальдовая ведомость по счёту 41.01 ".repeat(4).trim()
  await fixture(
    `<row r="1">${text("A", 1, title)}</row>` + table(2),
    async (path, dir) => {
      const p = await profile(path, dir, { header_rows: 2 })
      expect(p.settings_complete).toBe(true)
      expect(sources(p)[1]).toBe(title + "|Товар")
      expect(p.settings.excel.columns.map((c) => c.label)).toEqual(["Склад", "Товар", "Кол", "Дата"])
      accepted(p)
    },
    { merged: ["A1:D1"] },
  )
  await fixture(
    `<row r="1">${text("A", 1, title.repeat(4))}</row>` + table(2),
    async (path, dir) => {
      const p = await profile(path, dir, { header_rows: 2 })
      expect(p.settings_complete).toBe(false)
      expect(p.settings_incomplete_reason).toContain("A1:D1")
      expect(p.settings_incomplete_reason).toContain("The rest of the file is fine")
    },
    { merged: ["A1:D1"] },
  )
  await fixture(
    `<row r="1">${text("A", 1, "Остатки")}</row><row r="2">${text("A", 2, "Склад")}${text("B", 2, "Кол-во,\nшт")}</row><row r="3">${text("A", 3, "Центр")}${num("B", 3, "1")}</row>`,
    async (path, dir) => {
      const p = await profile(path, dir, { header_rows: 2 })
      expect(p.settings_incomplete_reason).toContain("without controls. The rest of the file is fine")
    },
    { merged: ["A1:B1"] },
  )
})

test("a merged range below the last row counts the rows that Loginom reads", async () => {
  await fixture(
    table(1),
    async (path, dir) => {
      const p = await profile(path, dir)
      expect(p.record_estimate.value).toBe(5)
      expect(p.observed_dimension).toBe("A1:D6")
      expect((await scanFile(p.profile_id, dir)).records).toBe(5)
    },
    { merged: ["A4:A6"] },
  )
})

// Loginom's wizard reads up to the 1000th row of a sheet, and the merged ranges stand after the last one.
test("a sheet of 1000 rows and more is named without its merged cells, and so is its sample", async () => {
  const long = (data: number) =>
    `<row r="1">${text("A", 1, "Остатки")}</row><row r="2">${text("A", 2, "Склад")}${text("B", 2, "Кол")}</row>` +
    Array.from({ length: data }, (_, i) => `<row r="${i + 3}">${text("A", i + 3, "Центр")}${num("B", i + 3, "1.25")}</row>`).join("")
  for (const [data, names] of [
    [997, ["Остатки|Склад", "Остатки|Кол", "Остатки"]],
    [998, ["Остатки|Склад", "Кол"]],
  ] as const)
    await fixture(
      long(data),
      async (path, dir) => {
        const p = await profile(path, dir, { header_rows: 2 })
        expect(sources(p)).toEqual([...names])
        expect(p.settings_complete).toBe(true)
        expect((await scanFile(p.profile_id, dir)).records).toBe(data)
        await sampled(p, dir)
      },
      { merged: ["A1:C1"] },
    )
  // The quick pass ends before the ranges of this one; they cannot change the names.
  await fixture(
    long(100000),
    async (path, dir) => {
      const p = await profile(path, dir, { header_rows: 2 })
      expect(p.coverage.eof).toBe(false)
      expect(p.settings_complete).toBe(true)
      expect(sources(p)).toEqual(["Остатки|Склад", "Кол"])
      await sampled(p, dir)
      const scan = await scanFile(p.profile_id, dir)
      expect("next_step" in scan && scan.next_step).toContain("loginom_file_profile")
      const full = await profilePage(p.profile_id, dir)
      if (full.format !== "xlsx") throw Error("expected XLSX")
      expect(full.settings.excel.columns).toEqual(p.settings.excel.columns)
      expect(full.notes?.join(" ")).toContain("Merged ranges in the data: 1 (A5:A9)")
    },
    { merged: ["A1:C1", "A5:A9"] },
  )
}, 60000)

test("a short sheet that the quick pass does not finish gets its names from the exact scan, and the sample waits for it", async () => {
  let seed = 1
  const noise = () => Array.from({ length: 1500 }, () => (seed = (seed * 48271) % 2147483647).toString(36)).join("")
  let rows = `<row r="1">${text("A", 1, "Остатки")}</row><row r="2">${text("A", 2, "region")}${text("B", 2, "amount")}</row>`
  for (let r = 3; r <= 990; r++) rows += `<row r="${r}">${text("A", r, noise())}${num("B", r, "1.25")}</row>`
  await fixture(
    rows,
    async (path, dir) => {
      const p = await profile(path, dir, { header_rows: 2 })
      expect(p.coverage.eof).toBe(false)
      expect(p.settings_complete).toBe(false)
      expect(p.settings_incomplete_reason).toContain("loginom_file_scan")
      await expect(sampleFile(p.profile_id, dir)).rejects.toThrow("run exact scan before sampling")
      expect((await scanFile(p.profile_id, dir)).records).toBe(988)
      const full = await profilePage(p.profile_id, dir)
      if (full.format !== "xlsx") throw Error("expected XLSX")
      expect(full.settings_complete).toBe(true)
      expect(sources(full)).toEqual(["Остатки|region", "Остатки|amount"])
      await sampled(full, dir)
    },
    { merged: ["A1:B1"] },
  )
}, 60000)

test("a column without a header text has the name that Loginom gives it", async () => {
  await fixture(
    `<row r="1">${text("A", 1, "Сумма")}${text("B", 1, "Сумма")}${text("D", 1, "Дата")}</row>` +
      `<row r="2">${num("A", 2, "1")}${num("B", 2, "2")}${text("C", 2, "х")}${num("D", 2, "46000", 1)}</row>`,
    async (path, dir) => {
      const p = await profile(path, dir)
      expect(sources(p)).toEqual(["Сумма", "Сумма", "COL3", "Дата"])
      expect(p.settings_complete).toBe(true)
      accepted(p)
    },
  )
})

// Hunt 02b (27.12.2026): the totals under the table of an ordinary export stopped the whole job. A live import shows that
// Loginom takes every row and leaves NULL in the cell it cannot convert, so such rows change neither the count nor the way.
test("rows that do not fit the types are counted, sampled and explained, and the scan still proves the row count", async () => {
  let rows = `<row r="1">${text("A", 1, "Дата")}${text("B", 1, "Склад")}${text("C", 1, "Сумма")}</row>`
  const row = (r: number, a: string, c: string) => `<row r="${r}">${a}${text("B", r, "Центр")}${c}</row>`
  for (let r = 2; r <= 3000; r++)
    rows +=
      r === 1500
        ? `<row r="${r}">${text("A", r, "Дата")}${text("B", r, "Склад")}${text("C", r, "Сумма")}</row>`
        : row(r, num("A", r, String(46000 + (r % 300)), 1), r === 2000 ? text("C", r, "н/д") : num("C", r, "1.25"))
  rows += [3001, 3002, 3003].map((r) => row(r, text("A", r, r === 3003 ? "Всего" : "Итого"), num("C", r, "9.5"))).join("")
  await fixture(rows, async (path, dir) => {
    const p = await profile(path, dir)
    const scan = await scanFile(p.profile_id, dir)
    expect(scan.records).toBe(3002)
    expect(scan.first_violation).toMatchObject({ row: 1500, column: 1, example: "Дата" })
    expect(scan.violations).toEqual({
      rows: 5,
      columns: [
        {
          column: 1,
          expected_type: "datetime",
          got: "string",
          rows: 4,
          first_rows: [1500, 3001, 3002, 3003],
          examples: ["Дата", "Итого", "Всего"],
        },
        { column: 3, expected_type: "real", got: "string", rows: 1, first_rows: [2000], examples: ["н/д"] },
      ],
    })
    // The way out stands in the answer itself, not only in a reference.
    for (const part of ["NULL", "transform.filter_data", "source_switch", "another file"]) expect(scan.next_step).toContain(part)
    expect(scan.next_step).not.toContain("declare column")

    const receipt = await exactScanReceipt(p.profile_id, dir)
    expect(receipt?.records).toBe(3002)
    expect(receipt?.sha256).toBe(scan.sha256!)

    for (const max_records of [40, 1000]) {
      const sample = await sampleFile(p.profile_id, dir, { max_records })
      expect(sample.manifest.records).toBe(max_records)
      expect(sample.manifest.full_file_validated).toBe(false)
      const lines = sample.manifest.offsets.map((offset) => offset.start)
      expect(lines).toEqual([...new Set(lines)].sort((a, b) => a - b))
      expect(lines).toEqual(expect.arrayContaining([1500, 2000, 3001, 3002, 3003]))
      const xml = (await contents(sample.path))["xl/worksheets/sheet1.xml"]
      for (const part of ["Итого", "Всего", "н/д"]) expect(xml).toContain(part)
    }
    const page = await profilePage(p.profile_id, dir)
    expect(page.scan).toMatchObject({ first_violation: { row: 1500 } })
    expect(page.settings_complete).toBe(true)
  })
}, 30000)

test("rows that do not fit stay in a sample that has to be cut to its size", async () => {
  let rows = header
  for (let r = 2; r <= 900; r++) rows += `<row r="${r}">${text("A", r, "&amp;".repeat(60))}${num("B", r, "1.25")}</row>`
  rows += `<row r="901">${text("A", 901, "Итого")}${text("B", 901, "—")}</row>`
  await fixture(rows, async (path, dir) => {
    const p = await profile(path, dir)
    await scanFile(p.profile_id, dir)
    const sample = await sampleFile(p.profile_id, dir, { max_bytes: 40000 })
    expect(sample.manifest.bytes).toBeLessThanOrEqual(40000)
    expect(sample.manifest.records).toBeLessThan(900)
    expect(sample.manifest.offsets.at(-1)?.start).toBe(901)
  })
})
