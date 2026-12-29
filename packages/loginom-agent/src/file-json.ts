import { isRecord } from "@opencode/util/record"
import type { DataTable } from "./data-facts"
import { textDay, type ColumnKind } from "./file-days"
import { Repeats } from "./file-repeats"

// A tree or a dictionary is no table: deeper lists and records are not looked into, and the names after the last column of
// a table are only compared.
const deepest = 6
const mostColumns = 200

/** Every list of records inside a JSON document as a table; a list inside a record is a table of its own. */
export function jsonTables(document: unknown): DataTable[] {
  // The first column, which has no name, says whose list it is: equal positions of two orders are no repeats.
  const tables = new Map<string, { repeats: Repeats; rows: number; columns: Map<string, { index: number; kind: ColumnKind }> }>()
  const list = (path: string, items: readonly unknown[], owner: string, depth: number) => {
    const records = items.filter(isRecord)
    if (!records.length) return
    const table = tables.get(path) ?? { repeats: new Repeats("row"), rows: 0, columns: new Map() }
    tables.set(path, table)
    for (const item of records) {
      table.rows++
      const values = [owner]
      const fill = (record: Record<string, unknown>, prefix: string, depth: number) => {
        for (const key of Object.keys(record)) {
          const value = record[key]
          const name = prefix ? prefix + key : key
          if (isRecord(value) && depth < deepest) {
            fill(value, `${name}.`, depth + 1)
            continue
          }
          if (Array.isArray(value) && depth < deepest) list(path ? `${path}.${name}` : name, value, String(table.rows), depth + 1)
          if (value === null || value === "" || (Array.isArray(value) && !value.length)) continue
          // The parser has rounded a longer number, and a list has tables of its own: a record with one equals no other.
          const vague = typeof value === "object" || (typeof value === "number" && Math.abs(value) > Number.MAX_SAFE_INTEGER)
          if (vague) values[0] = `${owner}|${table.rows}`
          const text = vague ? "…" : String(value)
          const column = table.columns.get(name)
          if (!column && table.columns.size === mostColumns) {
            values[0] += `|${name}=${text}`
            continue
          }
          const index = column?.index ?? table.columns.size + 1
          if (!column) table.columns.set(name, { index, kind: typeof value === "number" ? "number" : textDay(text) ? "date" : "text" })
          values[index] = text
        }
      }
      fill(item, "", depth)
      table.repeats.add(table.rows, values)
    }
  }
  const root = (value: unknown, path: string, depth: number) => {
    if (Array.isArray(value)) list(path, value, "", depth)
    else if (isRecord(value) && depth < deepest)
      for (const [key, item] of Object.entries(value)) root(item, path ? `${path}.${key}` : key, depth + 1)
  }
  root(document, "", 1)
  return [...tables].map(([path, { repeats, columns }]) =>
    repeats.table([{ name: "", kind: "text" }, ...[...columns].map(([name, { kind }]) => ({ name, kind }))], path || undefined),
  )
}
