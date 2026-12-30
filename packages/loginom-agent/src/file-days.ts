/** The calendar days a column's values cover, for the start screen's period; never part of a tool reply. */
export type Days = { count: number; from: string; to: string }

/** `YYYY-MM-DD` of an ISO date or a day-first `dd.mm.yyyy` one, the usual Russian notation. */
export function textDay(value: string) {
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[ T]|$)/.exec(value)
  const dotted = iso ? null : /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?: |$)/.exec(value)
  const [year, month, day] = iso
    ? [Number(iso[1]), Number(iso[2]), Number(iso[3])]
    : dotted
      ? [Number(dotted[3]), Number(dotted[2]), Number(dotted[1])]
      : []
  if (!year || !month || !day) return
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return
  return date.toISOString().slice(0, 10)
}

/** The day of an Excel date serial; a time of day alone has none. */
export function serialDay(value: string, system: "1900" | "1904") {
  const serial = Number(value)
  if (!Number.isFinite(serial)) return textDay(value)
  if (serial < 1 || serial > 2958465) return
  const epoch = system === "1904" ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)
  return new Date(epoch + Math.floor(serial) * 86400000).toISOString().slice(0, 10)
}

export function addDay(days: Days | undefined, day: string | undefined) {
  if (!day) return days
  if (!days) return { count: 1, from: day, to: day }
  return { count: days.count + 1, from: day < days.from ? day : days.from, to: day > days.to ? day : days.to }
}

export type ColumnKind = "date" | "number" | "text"
type ProfiledColumn = { name: string; type: string; observations: number; nulls: number; days?: Days }

/** What a column of a profile holds, by its values: a day-first date has the type of a text. */
export function columnKind(column: ProfiledColumn): ColumnKind {
  if (column.type === "datetime" || (column.days && column.days.count === column.observations - column.nulls)) return "date"
  return column.type === "integer" || column.type === "real" ? "number" : "text"
}

export const kinds = (columns: ProfiledColumn[]) => columns.map((column) => ({ name: column.name, kind: columnKind(column) }))
