import path from "node:path"
import { readdir } from "node:fs/promises"
import type { Task } from "./task"

type CsvContract = {
  columns: Readonly<Record<string, string>>
  ordered: boolean
  realTolerances?: Readonly<Record<string, number>>
  delimiter?: "," | ";"
  exactBytes?: true
}

export async function checkOracle(task: Pick<Task, "dir" | "oracle" | "oracleTolerance">, artifactDir: string, contract?: CsvContract) {
  if (!task.oracle) return { passed: null, error: null }
  const files = (await readdir(path.join(artifactDir, "results")).catch((error: unknown) => {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return []
    throw error
  })).filter((name) => name.endsWith(".result.csv"))
  if (files.length !== 1) return { passed: false, error: `Для oracle требуется ровно один .result.csv, найдено ${files.length}` }
  const expected = Bun.file(path.join(task.dir, task.oracle))
  const actual = Bun.file(path.join(artifactDir, "results", files[0]!))
  if (contract?.exactBytes) {
    const passed = Buffer.from(await actual.bytes()).equals(await expected.bytes())
    return { passed, error: passed ? null : "Байты CSV не совпадают с oracle" }
  }
  return compareCsv(await expected.text(), await actual.text(), task.oracleTolerance, contract)
}

export function compareCsv(expected: string, actual: string, tolerance = 0.01, contract?: CsvContract) {
  const reference = parseCsv(expected)
  if ("error" in reference) throw new Error(`Некорректный oracle CSV: ${reference.error}`)
  const result = parseCsv(actual, contract?.delimiter)
  if ("error" in result) return { passed: false, error: `Некорректный CSV результата: ${result.error}` }
  const left = reference.rows
  const right = result.rows
  const columns = left[0] ?? []
  const header = right[0] ?? []
  if (contract) {
    const schema = Object.keys(contract.columns)
    if (schema.length !== columns.length || columns.some((name, i) =>
      !Object.hasOwn(contract.columns, name) || contract.ordered && schema[i] !== name)) {
      throw new Error("Колонки oracle CSV не совпадают с контрактом")
    }
    for (const [name, limit] of Object.entries(contract.realTolerances ?? {})) {
      if (!["real", "variant"].includes(contract.columns[name] ?? "") || !Number.isFinite(limit) || limit < 0)
        throw new Error(`Некорректный допуск для колонки ${name}`)
    }
  }
  const missing = columns.filter((name) => !header.includes(name))
  const extra = header.filter((name) => !columns.includes(name))
  if (missing.length || extra.length) {
    const listed = [missing.length ? `нет ${names(missing)}` : "", extra.length ? `лишние ${names(extra)}` : ""]
    return { passed: false, error: `Колонки результата не совпадают с oracle: ${listed.filter(Boolean).join("; ")}` }
  }
  if (contract?.ordered && columns.some((name, i) => name !== header[i])) {
    return { passed: false, error: "Порядок колонок результата не совпадает с oracle" }
  }
  if (left.length !== right.length) return { passed: false, error: "Количество строк результата не совпадает с oracle" }
  const positions = columns.map((name) => header.indexOf(name))
  for (const [index, row] of left.entries()) {
    if (index === 0) continue
    if (row.length !== right[index]?.length) return { passed: false, error: `Строка ${index}: количество полей не совпадает` }
    for (const [column, value] of row.entries()) {
      const found = right[index]?.[positions[column] ?? -1] ?? ""
      const name = columns[column]!
      const type = contract?.columns[name]
      if (type === "json" ? sameCompactJson(value, found) : value === found) continue
      if (type === "boolean" && /^(?:true|false)$/i.test(value) && value.toLowerCase() === found.toLowerCase()) continue
      if (type === "integer" && /^[+-]?\d+$/.test(value) && /^[+-]?\d+$/.test(found) && BigInt(value) === BigInt(found)) continue
      if (type === undefined || type === "real" || type === "variant" && contract?.realTolerances?.[name] !== undefined) {
        const expectedNumber = number(value)
        const actualNumber = contract?.delimiter === "," && found.includes(",") ? undefined : number(found)
        if (expectedNumber !== undefined && actualNumber !== undefined) {
          const limit = contract ? contract.realTolerances?.[name] ?? 0 : tolerance
          const legacyRounding = !contract && tolerance ? Number.EPSILON * Math.max(1, Math.abs(expectedNumber), Math.abs(actualNumber)) : 0
          if (Math.abs(expectedNumber - actualNumber) <= limit + legacyRounding) continue
        }
      }
      return { passed: false, error: `Строка ${index}, колонка ${left[0]?.[column]}: результат не совпадает с oracle` }
    }
  }
  return { passed: true, error: null }
}

export function parseCsv(source: string, delimiter?: "," | ";") {
  const rows: string[][] = []
  const text = source.replace(/^\uFEFF/, "")
  const header = text.split(/\r?\n/, 1)[0]?.replace(/"(?:[^"]|"")*"/g, "") ?? ""
  const separator = delimiter ?? (header.includes(";") && !header.includes(",") ? ";" : ",")
  let row: string[] = []
  let field = ""
  let quoted = false
  let closed = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"'
        index++
        continue
      }
      if (char === '"') {
        quoted = false
        closed = true
        continue
      }
      field += char
      continue
    }
    if (char === separator || char === "\n" || char === "\r") {
      row.push(field)
      field = ""
      closed = false
      if (char !== separator) {
        rows.push(row)
        row = []
        if (char === "\r" && text[index + 1] === "\n") index++
      }
      continue
    }
    if (char === '"' && !field && !closed) {
      quoted = true
      continue
    }
    if (closed || char === '"') return { error: "некорректные кавычки" }
    field += char
  }
  if (quoted) return { error: "незакрытая кавычка" }
  if (field || row.length || closed) rows.push([...row, field])
  const columns = rows[0] ?? []
  if (!columns.length || columns.some((name) => !name)) return { error: "пустые имена колонок" }
  const repeated = columns.filter((name, index) => columns.indexOf(name) !== index)
  if (repeated.length) return { error: `повторяющиеся имена колонок: ${names([...new Set(repeated)])}` }
  if (rows.some((value) => value.length !== columns.length)) return { error: "разное количество полей в строках" }
  return { rows }
}

function names(list: string[]) {
  return list.map((name) => JSON.stringify(name)).join(", ")
}

function number(value: string) {
  if (!/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) return undefined
  const parsed = Number(value.replace(",", "."))
  return Number.isFinite(parsed) ? parsed : undefined
}

// Compare ordered JSON tokens. Parsing an entire object as JS values would round Int64.
function sameCompactJson(expected: string, actual: string) {
  function tokens(source: string) {
    try {
      JSON.parse(source)
    } catch {
      return undefined
    }
    const parts = source.match(/"(?:[^"\\]|\\.)*"|true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}\[\]:,]/gu)
    if (!parts || parts.join("") !== source) return undefined
    return parts.map(part => {
      if (part.startsWith('"')) return JSON.stringify(JSON.parse(part))
      const [match, sign, whole, fraction = "", exponent = "0"] = /^(-?)([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(part) ?? []
      if (!match) return part
      const digits = (whole + fraction).replace(/^0+/, "")
      const coefficient = digits.replace(/0+$/, "")
      if (!coefficient) return "0"
      return `${sign}${coefficient}e${BigInt(exponent) + BigInt(digits.length - coefficient.length - fraction.length)}`
    })
  }
  const left = tokens(expected), right = tokens(actual)
  return left !== undefined && right !== undefined && left.length === right.length && left.every((part, i) => part === right[i])
}
