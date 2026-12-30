// The profile core of the file tools (B2.5b1), ported from 0.4
// `a080f7725c:packages/opencode/test/tool/loginom-file-profile.test.ts` unchanged except the import path. The last test
// is new.
import { expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile, appendFile, symlink, unlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  profileFile,
  scanFile,
  sampleFile,
  profilePage,
  exactFileDigest,
  exactScanReceipt,
} from "../src/file-profile-core"
import { inspectReferenceFile } from "@loginom-ai-agent/loginom-host/file-reference"

async function csvProfile(...args: Parameters<typeof profileFile>) {
  const p = await profileFile(...args)
  if (p.format !== "csv") throw Error("expected CSV")
  return p
}
async function csvPage(...args: Parameters<typeof profilePage>) {
  const p = await profilePage(...args)
  if (p.format !== "csv") throw Error("expected CSV")
  return p
}

async function fixture(bytes: Buffer | string, run: (path: string, dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "file-profile-test-"))
  try {
    const path = join(dir, "input.csv")
    await writeFile(path, bytes)
    await run(path, join(dir, "session"))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test.each([
  ["sqlite", "imports.database", Buffer.from("SQLite format 3\x00")],
  ["lgd", "imports.lgd", Buffer.from("BGDATA\x03\x00\x02\x01")],
])("recognizes %s by its binary signature before CSV inference", async (format, node, signature) => {
  await fixture(Buffer.concat([signature, Buffer.alloc(32)]), async (path, dir) => {
    const result = await profileFile(path, dir)
    expect(result).toMatchObject({ format, import_node_type: node, status: "format_detected" })
    expect(result).not.toHaveProperty("profile_id")
    expect(await exactFileDigest(result.identity, dir)).toBeUndefined()
  })
})

// Live i1969: a REST simulation response.json was profiled as CSV and its sample got a .csv name, so Loginom's
// simulation saw application/octet-stream and refused it. A whole JSON document is not a table.
test.each([
  ["object", '{"items":[{"depot":"A","units":2}]}\n'],
  ["array with BOM and indentation", "\ufeff  [\n  {\"a\": 1},\n  {\"a\": 2}\n]\n"],
])("recognizes a whole JSON document (%s) before CSV inference", async (_label, text) => {
  await fixture(text, async (path, dir) => {
    const result = await profileFile(path, dir)
    expect(result).toMatchObject({ format: "json", status: "format_detected" })
    expect(result).not.toHaveProperty("profile_id")
    expect(String((result as { next_step?: string }).next_step)).toContain("original path")
    expect(String((result as { next_step?: string }).next_step)).toContain("no sample")
    expect(String((result as { next_step?: string }).next_step)).toContain("does not apply")
  })
})

test.each([
  ["NDJSON lines", '{"a":1}\n{"a":2}\n'],
  ["bracketed text that is not JSON", "[x];amount\nNorth;25\n"],
])("%s keep the text path and are never a JSON document", async (_label, text) => {
  await fixture(text, async (path, dir) => {
    // NDJSON without a delimiter stays ambiguous as before; bracketed text stays CSV.
    const outcome = await profileFile(path, dir).then((r) => r.format as string, (e: Error) => e.message)
    expect(outcome).not.toBe("json")
    expect(outcome === "csv" || outcome.startsWith("LOGINOM_FILE_FORMAT_AMBIGUOUS")).toBe(true)
  })
})

test("requires the SQLite signature terminator", async () => {
  await fixture("SQLite format 3", async (path, dir) => {
    await expect(profileFile(path, dir)).rejects.toThrow("LOGINOM_FILE_FORMAT_AMBIGUOUS")
  })
})

test("a CSV column named BGDATA is still profiled as text", async () => {
  await fixture("BGDATA;amount\nNorth;25\nSouth;50\n", async (path, dir) => {
    const profile = await csvProfile(path, dir, { first_line_as_title: true })
    expect(profile.settings.columns[0]?.name).toBe("BGDATA")
  })
})

test("staging digest comes only from an exact scan of the same identity, not a quick or partial profile", async () => {
  await fixture("region;amount\nNorth;25\nSouth;50\n", async (path, dir) => {
    const profile = await csvProfile(path, dir, { first_line_as_title: true })
    const identity = await inspectReferenceFile(path)
    expect(await exactFileDigest(identity, dir)).toBeUndefined()
    const scan = await scanFile(profile.profile_id, dir)
    expect(await exactFileDigest(identity, dir)).toBe(scan.sha256)
    expect(await exactFileDigest({ ...identity, file_id: "0:0" }, dir)).toBeUndefined()
    // Two contradictory exact receipts for the same identity fail closed.
    const stored = JSON.parse(await readFile(join(dir, profile.profile_id + ".json"), "utf8"))
    stored.profile_id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
    stored.scan.sha256 = "0".repeat(64)
    await writeFile(join(dir, stored.profile_id + ".json"), JSON.stringify(stored))
    await expect(exactFileDigest(identity, dir)).rejects.toThrow("LOGINOM_FILE_CHANGED")
  })
})

test("quoted records across blocks, CRLF, decimal comma, skip and exact count", async () => {
  const input = 'preamble\r\nregion;amount;note\r\nNorth;12,50;"one\r\ntwo ""quoted"""\r\nSouth;3,25;NULL\r\n'
  await fixture(input, async (path, dir) => {
    const p = await csvProfile(path, dir, { rows_to_skip: 1, first_line_as_title: true })
    expect(p.settings.format.delimiter).toBe(";")
    expect(p.settings.format.decimal_separator).toBe(",")
    expect(p.settings.columns[1].type).toBe("real")
    expect((await scanFile(p.profile_id, dir, { chunk_bytes: 7 })).records).toBe(2)
    const s = await sampleFile(p.profile_id, dir, { seed: 12, max_records: 2 })
    expect((await readFile(s.path)).equals(Buffer.from(input))).toBe(true)
    expect(s.manifest.records).toBe(2)
  })
})

test.each(["\r", "\r\n", "\n"])("headerless %j counts terminator once and retains internal blank", async (eol) => {
  await fixture(`1\t2${eol}${eol}3\t4${eol}`, async (path, dir) => {
    const p = await csvProfile(path, dir, { first_line_as_title: false, delimiter: "\t" })
    const scan = await scanFile(p.profile_id, dir, { chunk_bytes: 2 })
    expect(scan.records).toBe(3)
    expect(scan.first_violation?.logical_record).toBe(2)
  })
})

// Loginom names the fields of a header-less text import COL1, COL2… (Beta chat ses_d9ae15, sp1 13.12): the profile
// must offer the same names, or the first import request names a field Loginom does not have.
test("header-less columns carry the names Loginom gives them", async () => {
  await fixture("9909000011;A\n9909000029;B\n", async (path, dir) => {
    const p = await csvProfile(path, dir, { first_line_as_title: false, delimiter: ";" })
    expect(p.settings.columns.map((c) => c.name)).toEqual(["COL1", "COL2"])
  })
})

// Live sp1 #9 (15.12): a header-less list of INNs, one per line, has no delimiter at all, and the profile refused it as
// ambiguous, so the agent had to guess one. A file whose every record is one number or word has one column whatever
// the delimiter.
test("a single column of numbers or words profiles without a delimiter", async () => {
  const inns = Array.from({ length: 20 }, (_, i) => `${9909000011 + i}\n`).join("")
  await fixture(inns, async (path, dir) => {
    for (const options of [{}, { first_line_as_title: false }]) {
      const p = await csvProfile(path, dir, options)
      expect(p.settings.format.delimiter).toBe(";")
      expect(p.settings.source.first_line_as_title).toBe(false)
      expect(p.settings.columns.map((c) => c.name)).toEqual(["COL1"])
      const scan = await scanFile(p.profile_id, dir)
      expect(scan.records).toBe(20)
      expect(scan.first_violation).toBeUndefined()
    }
  })
  await fixture("inn\n" + inns, async (path, dir) => {
    const p = await csvProfile(path, dir)
    expect(p.settings.source.first_line_as_title).toBe(true)
    expect(p.settings.columns.map((c) => c.name)).toEqual(["inn"])
  })
})

test.each([
  ["words with spaces", "a b\nc d\n"],
  ["colon-separated values", "a:1\nb:2\n"],
  ["an empty file", ""],
  ["blank lines only", "\n\n"],
])("a single column that could hide a delimiter (%s) still needs one", async (_label, text) => {
  await fixture(text, async (path, dir) => {
    await expect(profileFile(path, dir)).rejects.toThrow("LOGINOM_FILE_FORMAT_AMBIGUOUS: specify delimiter")
  })
})

test.each(["utf-16le", "utf-16be"])("%s BOM and split code units", async (encoding) => {
  const bytes = Buffer.from("\ufeffregion;amount\nNorth;1,25\nSouth;2,50\n", "utf16le")
  if (encoding === "utf-16be") bytes.swap16()
  await fixture(bytes, async (path, dir) => {
    const p = await csvProfile(path, dir)
    expect(p.encoding.name).toBe(encoding)
    expect((await scanFile(p.profile_id, dir, { chunk_bytes: 3 })).records).toBe(2)
    const s = await sampleFile(p.profile_id, dir, { max_records: 2 })
    expect((await readFile(s.path)).equals(bytes)).toBe(true)
  })
})

test("cp1251, cp1252, ASCII ambiguity and UTF8 BOM", async () => {
  for (const [bytes, encoding] of [
    [Buffer.from("726567696f6e3b616d6f756e740acee1ebe0f1f2fc3b312c32350a", "hex"), "windows-1251"],
    [Buffer.from("name,amount\nCaf\xe9,1.25\n", "latin1"), "windows-1252"],
    [Buffer.from("\ufeffregion;amount\nNorth;1,25\n"), "utf-8"],
  ] as const) {
    await fixture(bytes, async (path, dir) => {
      const p = await csvProfile(path, dir)
      expect(p.encoding.name).toBe(encoding)
      expect((await scanFile(p.profile_id, dir)).records).toBe(1)
    })
  }
  await fixture("name,amount\nNorth,1.25\n", async (path, dir) => {
    const p = await csvProfile(path, dir)
    expect(p.encoding.ambiguity).toContain("ASCII")
  })
})

test("late type violation outside confirmed windows carries exact coordinates", async () => {
  const head = "region;amount\n" + "North;1,25\n".repeat(450000)
  await fixture(head + "South;wrong\n", async (path, dir) => {
    const p = await csvProfile(path, dir)
    expect(p.status).toBe("partial")
    const scan = await scanFile(p.profile_id, dir)
    expect(scan.records).toBe(450001)
    expect(scan.first_violation).toMatchObject({
      logical_record: 450001,
      physical_line: 450002,
      byte_offset: Buffer.byteLength(head),
      column: 2,
      expected_type: "real",
      example: "wrong",
    })
    expect(scan.sha256).toHaveLength(64)
  })
})

// The first date (13.12) tells the order of day and month, so 02.12 in the same column is a date too. The scan called it
// a type violation, which took the receipt from every large file with such dates.
test("a date with an ambiguous day fits a column whose order of day and month is known", async () => {
  await fixture("date;amount\n13.12.2025;1\n02.12.2025;2\n12/13/2025;3\n31.02.2025;4\n", async (path, dir) => {
    const p = await csvProfile(path, dir)
    expect(p.columns[0]).toMatchObject({ type: "datetime", date_format: "dd/mm/yyyy" })
    const scan = await scanFile(p.profile_id, dir)
    expect(scan.violations).toEqual({
      rows: 2,
      columns: [
        {
          column: 1,
          expected_type: "datetime",
          got: "datetime",
          rows: 1,
          first_rows: [4],
          examples: ["12/13/2025"],
        },
        {
          column: 1,
          expected_type: "datetime",
          got: "string",
          rows: 1,
          first_rows: [5],
          examples: ["31.02.2025"],
        },
      ],
    })
  })
})

// Hunt 02b (27.12.2026): the runtime refused the switch to the full file, because one totals row took the receipt away.
test("rows that do not fit the types are counted, sampled and explained, and the scan still proves the row count", async () => {
  const head = "date;pieces;amount\n" + "2026-10-25;7;1,25\n".repeat(250000)
  const tail = "2026-10-25;1,5;1,25\nИтого;1750001,5;312501,25\nВсего\n"
  await fixture(head + tail, async (path, dir) => {
    const p = await csvProfile(path, dir)
    expect(p.status).toBe("partial")
    const scan = await scanFile(p.profile_id, dir)
    expect(scan.records).toBe(250003)
    expect(scan.violations).toEqual({
      rows: 3,
      columns: [
        { column: 2, expected_type: "integer", got: "real", rows: 1, first_rows: [250002], examples: ["1,5"] },
        { column: 1, expected_type: "datetime", got: "string", rows: 1, first_rows: [250003], examples: ["Итого"] },
        { column: 2, expected_type: "3 fields", rows: 1, first_rows: [250004], examples: ["1 fields"] },
      ],
    })
    // Here the type is wrong, not the row: a live import turns 2.5 into 2 from XLSX and into NULL from CSV.
    expect(scan.next_step).toContain("declare column 2 real")
    for (const part of ["NULL", "transform.filter_data", "source_switch", "another file"])
      expect(scan.next_step).toContain(part)
    expect((await exactScanReceipt(p.profile_id, dir))?.records).toBe(250003)
    const sample = await sampleFile(p.profile_id, dir, { max_records: 20 })
    expect(sample.manifest.records).toBe(20)
    expect((await readFile(sample.path, "utf8")).endsWith(";7;1,25\n" + tail)).toBe(true)
  })
})

test("deterministic sample copies original byte slices and respects byte cap", async () => {
  await fixture(
    "\ufeffregion;amount\r\n" + Array.from({ length: 200 }, (_, i) => `N${i};${i},25\r\n`).join(""),
    async (path, dir) => {
      const p = await csvProfile(path, dir)
      await scanFile(p.profile_id, dir)
      const a = await sampleFile(p.profile_id, dir, { seed: 42, max_records: 20, max_bytes: 200 })
      const b = await sampleFile(p.profile_id, dir, { seed: 42, max_records: 20, max_bytes: 200 })
      expect(a.manifest.sha256).toBe(b.manifest.sha256)
      const original = await readFile(path)
      expect(
        (await readFile(a.path)).equals(
          Buffer.concat(a.manifest.offsets.map((r) => original.subarray(r.start, r.end))),
        ),
      ).toBe(true)
      expect(a.manifest.bytes).toBeLessThanOrEqual(200)
      expect(a.manifest.method).toBe("head+reservoir")
    },
  )
})

test("changed source invalidates scan, pagination and sample", async () => {
  await fixture("name;amount\na;1\n", async (path, dir) => {
    const p = await csvProfile(path, dir)
    await appendFile(path, "b;2\n")
    await expect(scanFile(p.profile_id, dir)).rejects.toThrow("LOGINOM_FILE_CHANGED")
    await expect(sampleFile(p.profile_id, dir)).rejects.toThrow("LOGINOM_FILE_CHANGED")
    await expect(profilePage(p.profile_id, dir)).rejects.toThrow("LOGINOM_FILE_CHANGED")
  })
})

test("cancellation stays partial; oversized and malformed records fail explicitly", async () => {
  await fixture("x;y\n1;2\n", async (path, dir) => {
    const p = await csvProfile(path, dir)
    const abort = new AbortController()
    abort.abort()
    expect((await scanFile(p.profile_id, dir, { signal: abort.signal })).status).toBe("partial")
  })
  await fixture('x;y\n"unterminated', async (path, dir) => {
    await expect(profileFile(path, dir)).rejects.toThrow("LOGINOM_FILE_INVALID_RECORD")
  })
  await fixture('x;y\n"' + "x".repeat(8 * 1024 * 1024) + '";1\n', async (path, dir) => {
    const p = await csvProfile(path, dir, { delimiter: ";", first_line_as_title: true })
    await expect(scanFile(p.profile_id, dir)).rejects.toThrow("LOGINOM_FILE_INVALID_RECORD")
  })
})

test("wide profile paginates under 8 KiB without claiming complete settings", async () => {
  await fixture(
    Array.from({ length: 300 }, (_, i) => `column${i}`).join(";") + "\n" + Array(300).fill("1").join(";") + "\n",
    async (path, dir) => {
      let p = await csvProfile(path, dir)
      let count = p.settings.columns.length
      expect(p.settings_complete).toBe(false)
      while (p.continuation) {
        expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThanOrEqual(8192)
        p = await csvPage(p.profile_id, dir, p.continuation)
        count += p.settings.columns.length
      }
      expect(count).toBe(300)
    },
  )
})

test("BOMless UTF16, final unterminated record and a quote pair at a buffer boundary", async () => {
  for (const big of [false, true]) {
    const input =
      'name;amount;note\nNorth;1,25;"' + (big ? "a".repeat(256 * 1024 - 28) : "") + '""quoted""\nnext"\nSouth;2,50;end'
    await fixture(input, async (path, dir) => {
      const p = await csvProfile(path, dir, { first_line_as_title: true })
      expect((await scanFile(p.profile_id, dir)).records).toBe(2)
    })
  }
  await fixture(Buffer.from("name\tamount\nNorth\t2.50", "utf16le"), async (path, dir) => {
    const p = await csvProfile(path, dir)
    expect(p.encoding.name).toBe("utf-16le")
    expect((await scanFile(p.profile_id, dir)).records).toBe(1)
  })
})

test("invalid UTF8 is never silently replaced, and redirected source symlink invalidates profile", async () => {
  await fixture(Buffer.from([110, 59, 120, 10, 255, 59, 49, 10]), async (path, dir) => {
    await expect(profileFile(path, dir, { encoding: "UTF-8" })).rejects.toThrow("LOGINOM_FILE_FORMAT_AMBIGUOUS")
  })
  await fixture("name;amount\na;1\n", async (path, dir) => {
    const alias = path + ".link"
    await symlink(path, alias)
    const p = await csvProfile(alias, dir)
    await writeFile(path + ".new", "name;amount\nb;2\n")
    await unlink(alias)
    await symlink(path + ".new", alias)
    await expect(scanFile(p.profile_id, dir)).rejects.toThrow("LOGINOM_FILE_CHANGED")
    await expect(sampleFile(p.profile_id, dir)).rejects.toThrow("LOGINOM_FILE_CHANGED")
  })
})

test("NULL after the first hundred records is inferred before exact type validation", async () => {
  await fixture("region;amount\n" + "North;1,25\n".repeat(100) + "South;NULL\n", async (path, dir) => {
    const p = await csvProfile(path, dir)
    expect(p.settings.format.null_marker).toBe("NULL")
    expect((await scanFile(p.profile_id, dir)).first_violation).toBeUndefined()
  })
})

test("single quote dialect and explicit unambiguous date format", async () => {
  await fixture(
    "region;amount;note;date\nNorth;1,25;'a;''b''';25/10/2026\nSouth;2,50;'next';26/10/2026\n",
    async (path, dir) => {
      const p = await csvProfile(path, dir)
      expect(p.settings.format.text_qualifier).toBe("'")
      expect(p.settings.format.date_format).toBe("dd/mm/yyyy")
      expect(p.settings.columns[3].type).toBe("datetime")
      expect((await scanFile(p.profile_id, dir)).records).toBe(2)
    },
  )
})

test("private scan receipt requires exact current source identity", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scan-receipt-"))
  try {
    const source = join(dir, "full.csv")
    await writeFile(source, "A;B\n1;x\n2;y\n")
    const p = await csvProfile(source, dir)
    expect(await exactScanReceipt(p.profile_id, dir)).toBeUndefined()
    const scan = await scanFile(p.profile_id, dir)
    const receipt = await exactScanReceipt(p.profile_id, dir)
    expect(receipt?.records).toBe(2)
    expect(receipt?.sha256).toBe(scan.sha256)
    expect(receipt?.identity.canonical_path).toBe(source)
    await appendFile(source, "3;z\n")
    await expect(exactScanReceipt(p.profile_id, dir)).rejects.toThrow("LOGINOM_FILE_CHANGED")
  } finally { await rm(dir, { recursive: true, force: true }) }
})

// New: a legacy OLE workbook is refused, not profiled as text. A ZIP workbook goes to the XLSX module
// (`file-xlsx.test.ts`).
test("a legacy OLE workbook is refused", async () => {
  const bytes = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.from("region;amount\nNorth;25\n")])
  await fixture(bytes, async (path, dir) => {
    await expect(profileFile(path, dir)).rejects.toThrow("LOGINOM_FILE_XLSX_UNSUPPORTED")
  })
})

// D28 live B13 №2: revenue.csv (4318 bytes, 240 records) was read whole, yet the profile reported the heuristic interval
// [240, 360] next to status "sampled"; the agent then ran the large-file sample → full cycle for a 4 KB file.
test("D28 a profile that confirmed the whole file reports its exact record count", async () => {
  const rows = Array.from({ length: 240 }, (_, i) => `D-${String(i + 1).padStart(4, "0")};USD;${905836 + i}`).join("\n")
  await fixture(`contract_id;currency;revenue\n${rows}\n`, async (path, dir) => {
    const p = await csvProfile(path, dir)
    expect(p.coverage.confirmed_bytes).toBe(p.identity.size)
    expect(p.record_estimate.value).toBe(240)
    expect(p.record_estimate.interval).toEqual([240, 240])
  })
})

// D28 option (model-visible text): the whole small file needs no scan and no sample; say so like the JSON document case.
test("D28 option: a whole small CSV profile says the sample cycle does not apply", async () => {
  await fixture("contract_id;currency;revenue\nD-0001;USD;905836\n", async (path, dir) => {
    expect((await csvProfile(path, dir)).next_step).toContain("Whole file read; exact record count 1. The large-file sample→full cycle does not apply")
  })
  await fixture("region;amount\n" + "North;1,25\n".repeat(450000), async (path, dir) => {
    const p = await csvProfile(path, dir)
    expect(p.status).toBe("partial")
    expect("next_step" in p).toBe(false)
  })
})

// Run 12d (27.12): an export doubled 43 invoices of 3215, the profile read them all and said nothing, and the debt came
// out 4.15 million too high. Not in `anomalies`: the text import card takes the profile's settings only when it is empty.
test("a wholly read CSV names the rows that repeat another row completely", async () => {
  const input =
    'report\nnumber;client;amount\nA-1;North;10\nA-2;"South";20\n\nA-1;North;10\nA-1;East;10\nA-2;South;20\n;;\n;;\n\nA-1;North;10'
  await fixture(input, async (path, dir) => {
    const p = await csvProfile(path, dir, { rows_to_skip: 1, first_line_as_title: true })
    expect(p.notes).toEqual([
      expect.stringContaining("Rows that repeat another row in every column: 3 (line 6 repeats line 3, line 8 repeats line 4, …)"),
    ])
    expect(p.notes![0]).toContain("do not drop them silently")
    expect(p.anomalies.join()).not.toContain("repeat")
    expect((await csvPage(p.profile_id, dir)).notes).toEqual(p.notes)
  })
})

test("the scan counts the repeated rows of a CSV that the profile read in part", async () => {
  const rows = Array.from({ length: 300000 }, (_, i) => `A-${i};North;1,25\n`).join("")
  await fixture(`number;client;amount\n${rows}A-7;North;1,25\nA-299999;North;1,25\n`, async (path, dir) => {
    const p = await csvProfile(path, dir)
    expect(p.status).toBe("partial")
    expect(p.notes).toBeUndefined()
    const scan = await scanFile(p.profile_id, dir)
    expect(scan.records).toBe(300002)
    expect(scan.notes).toEqual([
      expect.stringContaining("Rows that repeat another row in every column: 2 (line 300002 repeats line 9, line 300003 repeats line 300001)."),
    ])
    expect((await csvPage(p.profile_id, dir)).scan?.notes).toEqual(scan.notes)
    const stop = new AbortController()
    stop.abort()
    expect((await scanFile(p.profile_id, dir, { signal: stop.signal })).notes).toBeUndefined()
  })
})

test("a CSV without repeated rows says nothing about them", async () => {
  await fixture("number;client;amount\nA-1;North;10\nA-1;North;11\nA-11;North;0\n1;1;\n;1;1\n\n\n", async (path, dir) => {
    const p = await csvProfile(path, dir)
    expect(p.notes).toBeUndefined()
    expect((await scanFile(p.profile_id, dir)).notes).toBeUndefined()
  })
})

test("a scan that reaches its limit of different rows says that the count is a lower bound", async () => {
  const input = "number\nA-1\nA-2\nA-3\nA-1\nA-3\nA-2\n"
  await fixture(input, async (path, dir) => {
    const p = await csvProfile(path, dir, { delimiter: ";", first_line_as_title: true })
    const notes = async (different_rows: number) =>
      (await scanFile(p.profile_id, dir, { different_rows })).notes?.join() ?? ""
    expect(await notes(3)).toContain("in every column: 3 (line 5 repeats line 2, line 6 repeats line 4, …). Either")
    const bounded = await notes(2)
    expect(bounded).toContain("in every column: at least 2 (line 5 repeats line 2, line 7 repeats line 3).")
    expect(bounded).toContain("only with the first 2 different rows")
  })
  await fixture("number\nA-1\nA-2\nA-2\n", async (path, dir) => {
    const p = await csvProfile(path, dir, { delimiter: ";", first_line_as_title: true })
    const [note] = (await scanFile(p.profile_id, dir, { different_rows: 1 })).notes ?? []
    expect(note).toContain("none found")
    expect(note).toContain("only with the first 1 different rows")
    expect(note).not.toContain("Either")
  })
})
