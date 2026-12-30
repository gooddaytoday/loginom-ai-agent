import { expect, test } from "bun:test"
import { mkdtemp, mkdir, rm } from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { checkOracle, compareCsv } from "../src/oracle"

test("oracle: все колонки, строки и числовые значения должны совпасть в допуске", () => {
  const oracle = "category,revenue,average\nBooks,100.5,2.25\nFood,50,1.5\n"
  expect(compareCsv(oracle, "category,revenue,average\nBooks,100.505,2.25\nFood,50,1.5\n")).toMatchObject({ passed: true })
  expect(compareCsv(oracle, "category,revenue,average\nBooks,103,2.25\nFood,50,1.5\n")).toMatchObject({ passed: false })
})

test("oracle: BOM, CRLF и CSV quoting не изменяют результат", () => {
  expect(compareCsv('category,note,revenue\n"Books, Food","a ""quote""",12\n', '\uFEFFcategory,note,revenue\r\n"Books, Food","a ""quote""",12.005\r\n')).toMatchObject({ passed: true })
})

test("oracle: экспорт с точкой с запятой и десятичной запятой сравнивается с эталоном", () => {
  expect(compareCsv("category,revenue\nBooks,12.5\n", "category;revenue\r\nBooks;12,505\r\n")).toMatchObject({ passed: true })
})

test("oracle: граница числового допуска учитывает точность float без расширения допуска", () => {
  expect(compareCsv("value\n100.5\n", "value\n100.51\n", 0.01)).toMatchObject({ passed: true })
  expect(compareCsv("value\n100.5\n", "value\n100.511\n", 0.01)).toMatchObject({ passed: false })
})

test("oracle: нулевой допуск требует точного числового совпадения", () => {
  expect(compareCsv("value\n1\n", "value\n1.0000000000000002\n", 0)).toMatchObject({ passed: false })
})

test("oracle: отсутствие результата является провалом проверки, а не исключением", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-oracle-"))
  try {
    await Bun.write(path.join(dir, "oracle.csv"), "Item,Qty\nA,15\n")
    expect(await checkOracle({ dir, oracle: "oracle.csv", oracleTolerance: 0.01 }, path.join(dir, "artifact"))).toMatchObject({ passed: false })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("oracle: неполные колонки, переставленные строки и изменённый текст отклоняются", () => {
  const expected = "category,revenue,average\nBooks,100,2\nFood,50,1\n"
  for (const actual of [
    "category,revenue\nBooks,100\nFood,50\n",
    "category,revenue,average\nFood,50,1\nBooks,100,2\n",
    "category,revenue,average\nBook,100,2\nFood,50,1\n",
    "category,revenue,average\nBooks,100,2\n",
    'category,revenue,average\n"Books,100,2\nFood,50,1\n',
  ]) expect(compareCsv(expected, actual)).toMatchObject({ passed: false })
})

test("oracle: колонки сопоставляются по именам, их порядок не проверяется", () => {
  const expected = "category,revenue,average\nBooks,100.5,2.25\nFood,50,1.5\n"
  expect(compareCsv(expected, "revenue,average,category\n100.505,2.25,Books\n50,1.5,Food\n")).toMatchObject({ passed: true })
  expect(compareCsv(expected, "revenue,average,category\n100.5,2.25,Food\n50,1.5,Books\n")).toMatchObject({ passed: false })
})

test("oracle: недостающая, лишняя и повторяющаяся колонки отклоняются с именами", () => {
  const expected = "category,revenue\nBooks,100\n"
  expect(compareCsv(expected, "category\nBooks\n")).toMatchObject({ passed: false, error: expect.stringContaining('"revenue"') })
  expect(compareCsv(expected, "category,revenue,extra\nBooks,100,1\n")).toMatchObject({ passed: false, error: expect.stringContaining('"extra"') })
  expect(compareCsv(expected, "category,revenue,revenue\nBooks,100,100\n")).toMatchObject({ passed: false, error: expect.stringContaining('"revenue"') })
})

test("oracle: регистр и пробелы в именах колонок значимы", () => {
  const expected = "category,revenue\nBooks,100\n"
  expect(compareCsv(expected, "Category,revenue\nBooks,100\n")).toMatchObject({ passed: false, error: expect.stringContaining('"Category"') })
  expect(compareCsv(expected, "category ,revenue\nBooks,100\n")).toMatchObject({ passed: false, error: expect.stringContaining('"category "') })
})

test("oracle: несколько файлов результата не позволяют выбрать удачный случайно", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evals-oracle-"))
  try {
    await mkdir(path.join(dir, "artifact", "results"), { recursive: true })
    await Bun.write(path.join(dir, "oracle.csv"), "Item,Qty\nA,15\n")
    await Bun.write(path.join(dir, "artifact", "results", "one.result.csv"), "Item,Qty\nA,15\n")
    await Bun.write(path.join(dir, "artifact", "results", "two.result.csv"), "Item,Qty\nA,16\n")
    expect(await checkOracle({ dir, oracle: "oracle.csv", oracleTolerance: 0.01 }, path.join(dir, "artifact"))).toMatchObject({ passed: false })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("typed oracle enforces contract order and preserves string and Int64 values", () => {
  const expected = 'Code,ID,Amount\n0007,9007199254740993,12.5\n"",?,?\n'
  const contract = { columns: { Code: "string", ID: "integer", Amount: "real" }, ordered: true }
  expect(compareCsv(expected, 'Code;ID;Amount\r\n"0007";9007199254740993;12,50\r\n;?;?\r\n', 0, contract).passed).toBe(true)
  for (const actual of [
    expected.replace("0007", "7"),
    expected.replace("9007199254740993", "9007199254740992"),
    expected.replace("9007199254740993", "9.007199254740993e15"),
    expected.replace('"",?,?', "?,?,?"),
    "ID,Code,Amount\n9007199254740993,0007,12.5\n?,,?\n",
  ]) expect(compareCsv(expected, actual, 0.01, contract).passed).toBe(false)
})

test("typed oracle applies absolute tolerances only to the named real columns", () => {
  const oracle = "Code,ID,X,Pirson,Exact\n0007,9007199254740993,2.7,-0.5,12.5\n"
  const contract = {
    columns: { Code: "string", ID: "integer", X: "real", Pirson: "real", Exact: "real" },
    ordered: true,
    realTolerances: { X: 1e-10, Pirson: 1e-8 },
  }
  expect(compareCsv(oracle, oracle.replace("2.7,-0.5", "2.70000000005,-0.499999995"), 0, contract).passed).toBe(true)
  for (const [before, after] of [
    ["2.7", "2.7000000002"], ["-0.5", "-0.49999998"], ["12.5", "12.50000000001"],
    ["0007", "7"], ["9007199254740993", "9007199254740992"], ["2.7", "?"],
  ]) expect(compareCsv(oracle, oracle.replace(before!, after!), 1, contract).passed).toBe(false)
  expect(compareCsv(oracle, "ID,Code,X,Pirson,Exact\n9007199254740993,0007,2.7,-0.5,12.5\n", 0, contract).passed).toBe(false)
  expect(() => compareCsv(oracle, oracle, 0, { ...contract, realTolerances: { Code: 1e-8 } })).toThrow()
})
