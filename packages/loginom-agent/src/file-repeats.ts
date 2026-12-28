import type { DataTable, Oddity } from "./data-facts"
import type { ColumnKind } from "./file-days"

/** Numbers by a 64-bit hash: the line of a row, or how often a value of a column was met. */
class Numbers {
  private hashes = new Uint32Array(32)
  private numbers = new Uint32Array(16)
  size = 0
  /** The slot of the hash; its number is 0 while the hash is new. */
  find(a: number, b: number) {
    const last = this.numbers.length - 1
    let slot = a & last
    while (this.numbers[slot] && (this.hashes[slot * 2] !== a || this.hashes[slot * 2 + 1] !== b)) slot = (slot + 1) & last
    return slot
  }
  get(slot: number) {
    return this.numbers[slot]
  }
  put(slot: number, a: number, b: number, number: number) {
    if (!this.numbers[slot]) this.size++
    this.hashes[slot * 2] = a
    this.hashes[slot * 2 + 1] = b
    this.numbers[slot] = number
    if (this.size * 4 > this.numbers.length * 3) this.grow()
  }
  private grow() {
    const { hashes, numbers } = this
    this.hashes = new Uint32Array(hashes.length * 2)
    this.numbers = new Uint32Array(numbers.length * 2)
    for (let i = 0; i < numbers.length; i++) {
      if (!numbers[i]) continue
      const slot = this.find(hashes[i * 2], hashes[i * 2 + 1])
      this.hashes[slot * 2] = hashes[i * 2]
      this.hashes[slot * 2 + 1] = hashes[i * 2 + 1]
      this.numbers[slot] = numbers[i]
    }
  }
}

type Column = {
  filled: number
  // Of the rows that do not repeat another one: values, those that are no code, those met before, and different values met
  // before. `met` goes away as soon as the column turns out to be no number of a record.
  values: number
  other: number
  again: number
  repeated: number
  met?: Numbers
  least?: true
}

const fractionOrDate = /^[+-]?\d*[.,]\d+$|^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}(?!\d)|^\d{1,2}:\d\d/
/** A number or code of a record: one word with a digit, neither a fraction nor a date nor a time. */
function code(value: string) {
  if (value.length > 40) return false
  let digit = false,
    mark = false
  // Runs for every value of such a column: the expression above is only for those that could match it.
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i)
    if (c <= 32 || c === 160) return false
    if (c >= 48 && c <= 57) digit = true
    else if (c >= 44 && c <= 58) mark = true
  }
  return digit && !(mark && fractionOrDate.test(value))
}
/** Columns whose equal values are no news, although nearly all of them differ: phones, and sums that are no «номер платежа». */
const plain =
  /телефон|факс|phone|fax|^(?!.*(?:№|номер|код|number|code|\bid\b|_id)).*(?:сумм|цен[аы]|стоим|плат|начисл|руб|₽|%|колич|кол-во|остат|выруч|доход|прибыл|оклад|amount|price|cost|total|qty|quantity|salary|revenue|balance)/i

/**
 * What one pass over a table finds odd in it: rows that repeat an earlier row in every column, empty values, and values
 * that occur more than once in a column of numbers or codes. A 64-bit hash and a number per different row and code.
 */
export class Repeats {
  private met = new Numbers()
  private total = 0
  private rows = 0
  private examples: string[] = []
  private full = false
  private columns: Column[] = []
  // Which columns are filled together, while the table has few such patterns.
  private patterns: Map<number, { rows: number; filled: Set<number> }> | undefined = new Map()
  // How many more codes all columns together may keep: 12 MB at most.
  private room: number
  // The hashes of the values of the current row.
  private hashes = new Uint32Array(64)
  // The default keeps the table at 50 MB; only a text file can have so many rows.
  constructor(
    private unit: "line" | "row",
    private limit = 3_000_000,
    private marker = "",
  ) {
    this.room = Math.min(limit, 500_000)
  }
  /** A blank row counts for nothing; `line` starts at 1. */
  add(line: number, values: (string | undefined)[]) {
    if (!values.some((value) => value?.trim())) return
    this.total++
    if (this.hashes.length < values.length * 2) this.hashes = new Uint32Array(values.length * 4)
    let a = 0x9e3779b9,
      b = 0x41c6ce57,
      pattern = 0
    for (let i = 0; i < values.length; i++) {
      const value = values[i]
      let own = 0x9e3779b9,
        other = 0x41c6ce57
      for (let at = 0; at < (value?.length ?? 0); at++) {
        const c = value!.charCodeAt(at)
        own = Math.imul(own ^ c, 2654435761)
        other = Math.imul(other ^ c, 1597334677)
      }
      own = Math.imul(own ^ (own >>> 16), 2246822507)
      other = Math.imul(other ^ (other >>> 13), 3266489909)
      this.hashes[i * 2] = own ^ (other >>> 16)
      this.hashes[i * 2 + 1] = other ^ (own >>> 16)
      a = Math.imul(a ^ (a >>> 15) ^ own, 2654435761)
      b = Math.imul(b ^ (b >>> 15) ^ other, 1597334677)
      if (!this.holds(value)) continue
      const column = (this.columns[i] ??= { filled: 0, values: 0, other: 0, again: 0, repeated: 0, met: new Numbers() })
      column.filled++
      pattern = Math.imul(pattern ^ (pattern >>> 15) ^ (i + 1), 2654435761)
    }
    this.fill(pattern, values)
    a = (a ^ (a >>> 16)) >>> 0
    b = (b ^ (b >>> 16)) >>> 0
    const slot = this.met.find(a, b)
    const first = this.met.get(slot)
    if (first) {
      if (++this.rows <= 2) this.examples.push(`${this.unit} ${line} repeats ${this.unit} ${first}`)
      return
    }
    if (this.met.size === this.limit) this.full = true
    else this.met.put(slot, a, b, line)
    for (let i = 0; i < values.length; i++) {
      const value = values[i]
      if (this.columns[i]?.met && this.holds(value)) this.count(this.columns[i], value, this.hashes[i * 2], this.hashes[i * 2 + 1])
    }
  }
  private holds(value: string | undefined): value is string {
    return !!value && value !== this.marker && (value.charCodeAt(0) > 32 || !!value.trim())
  }
  private fill(pattern: number, values: (string | undefined)[]) {
    const known = this.patterns?.get(pattern)
    if (known) known.rows++
    else if (this.patterns?.size === 256) this.patterns = undefined
    else
      this.patterns?.set(pattern, {
        rows: 1,
        filled: new Set(values.flatMap((value, i) => (this.holds(value) ? [i] : []))),
      })
  }
  private count(column: Column, value: string, a: number, b: number) {
    // Millions of lookups would slow the scan: the rows so far tell whether numbers repeat, and the fact says so.
    if (!this.room) {
      column.least = true
      return
    }
    column.values++
    if (code(value)) {
      const slot = column.met!.find(a, b)
      const times = column.met!.get(slot)
      if (!times) this.room--
      if (times) column.again++
      if (times === 1) column.repeated++
      if (times < 2) column.met!.put(slot, a, b, times + 1)
    } else column.other++
    if (column.values < 1000 || (column.again * 2 < column.values && column.other * 10 < column.values)) return
    this.room += column.met!.size
    column.met = undefined
  }
  /** What is odd in the table, once it is read to the end. A column without a name is not looked at. */
  table(columns: { name: string; kind: ColumnKind }[], name?: string): DataTable {
    // A header of two rows may name two columns alike.
    const names = columns.map((column, i) =>
      column.name && columns.some((other, at) => at !== i && other.name === column.name)
        ? `${column.name} (столбец ${i + 1})`
        : column.name,
    )
    const repeated = columns.flatMap(({ kind }, i): Oddity[] => {
      const column = this.columns[i]
      if (!names[i] || kind === "date" || plain.test(names[i]) || !column?.met || !column.repeated) return []
      if (column.again * 10 > column.values || column.other * 10 > column.values) return []
      return [
        {
          kind: "repeated",
          column: names[i],
          values: column.repeated,
          rows: column.repeated + column.again,
          of: this.total - this.rows,
          ...(column.least && { least: true }),
        },
      ]
    })
    const empty = new Map<string, Extract<Oddity, { kind: "empty" }>>()
    for (const [i, { kind }] of columns.entries()) {
      const filled = this.columns[i]?.filled ?? 0
      if (!names[i] || !filled || filled === this.total) continue
      // A few gaps are told as they are.
      const beside = (this.total - filled) * 5 > this.total ? this.beside(i, names) : undefined
      // Mostly empty is normal.
      if (!beside && filled * 2 < this.total) continue
      const rows = this.patterns ? [...this.patterns.values()].map((one) => (one.filled.has(i) ? 1 : 0)).join("") : String(i)
      const same = empty.get(rows)
      empty.set(
        rows,
        same
          ? { ...same, holds: same.holds === "text" ? kind : same.holds, with: [...same.with, names[i]] }
          : { kind: "empty", column: names[i], holds: kind, with: [], ...(beside ?? { rows: this.total - filled, of: this.total }) },
      )
    }
    return {
      ...(name !== undefined && { name }),
      rows: this.total,
      odd: [
        ...(this.rows ? [{ kind: "rows" as const, rows: this.rows, of: this.total, ...(this.full && { least: true as const }) }] : []),
        ...repeated,
        ...empty.values(),
      ],
    }
  }
  /**
   * The column that is filled and empty in nearly the same rows, as a date of dismissal with its reason: the rows where
   * only that one is filled are odd, however many are rightly empty in both.
   */
  private beside(column: number, names: string[]) {
    const both = names.map(() => 0)
    for (const one of this.patterns?.values() ?? [])
      if (one.filled.has(column)) for (const other of one.filled) both[other] += one.rows
    const own = this.columns[column].filled
    return names
      .flatMap((name, i) => {
        const filled = this.columns[i]?.filled ?? 0
        const either = own + filled - both[i]
        const alike = both[i] >= either * 0.8 && this.total - either >= (this.total - both[i]) * 0.8
        return name && alike && filled > both[i] ? [{ beside: name, rows: filled - both[i], of: filled, either }] : []
      })
      .toSorted((a, b) => a.either - b.either)
      .map(({ either, ...found }) => found)[0]
  }
  /** What the model reads, or nothing when no row repeats. */
  notes() {
    if (!this.rows && !this.full) return
    const found = this.rows
      ? `${this.full ? "at least " : ""}${this.rows} (${this.examples.join(", ")}${this.rows > 2 ? ", …" : ""})`
      : "none found"
    return [
      `Rows that repeat another row in every column: ${found}.` +
        (this.full
          ? ` The later rows were compared only with the first ${this.limit} different rows, so there may be more.`
          : "") +
        (this.rows
          ? " Either the export doubled them or equal records are normal here: decide whether they count once, do not drop them silently, and name the number and the decision in the final answer."
          : ""),
    ]
  }
}
