/** Counts the rows that repeat an earlier row in every column: a 64-bit hash and a line per different row. */
export class Repeats {
  private hashes = new Uint32Array(2048)
  private lines = new Uint32Array(1024)
  private different = 0
  private rows = 0
  private examples: string[] = []
  private full = false
  // The default keeps the table at 50 MB; only a text file can have so many rows.
  constructor(
    private unit: "line" | "row",
    private limit = 3_000_000,
  ) {}
  /** A blank row counts for nothing; `line` starts at 1. */
  add(line: number, values: (string | undefined)[]) {
    if (!values.some((value) => value?.trim())) return
    let a = 0x9e3779b9,
      b = 0x41c6ce57
    for (const value of values) {
      for (let i = 0; i < (value?.length ?? 0); i++) {
        const c = value!.charCodeAt(i)
        a = Math.imul(a ^ c, 2654435761)
        b = Math.imul(b ^ c, 1597334677)
      }
      // The end of a value: no character has this code.
      a = Math.imul(a ^ 0x10000, 2246822507)
      b = Math.imul(b ^ 0x10000, 3266489909)
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
    const slot = this.find((a >>>= 0), (b >>>= 0))
    if (this.lines[slot]) {
      if (++this.rows <= 2) this.examples.push(`${this.unit} ${line} repeats ${this.unit} ${this.lines[slot]}`)
      return
    }
    if (this.different === this.limit) {
      this.full = true
      return
    }
    this.put(slot, a, b, line)
    if (++this.different * 4 > this.lines.length * 3) this.grow()
  }
  private find(a: number, b: number) {
    const last = this.lines.length - 1
    let slot = a & last
    while (this.lines[slot] && (this.hashes[slot * 2] !== a || this.hashes[slot * 2 + 1] !== b)) slot = (slot + 1) & last
    return slot
  }
  private put(slot: number, a: number, b: number, line: number) {
    this.hashes[slot * 2] = a
    this.hashes[slot * 2 + 1] = b
    this.lines[slot] = line
  }
  private grow() {
    const { hashes, lines } = this
    this.hashes = new Uint32Array(hashes.length * 2)
    this.lines = new Uint32Array(lines.length * 2)
    for (let i = 0; i < lines.length; i++)
      if (lines[i]) this.put(this.find(hashes[i * 2], hashes[i * 2 + 1]), hashes[i * 2], hashes[i * 2 + 1], lines[i])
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
