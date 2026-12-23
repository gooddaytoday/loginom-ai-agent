const moment = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/

/** A stored date reads as a date in the interface's locale; the time shows only when it is not midnight. */
export function readableValue(value: string, locale: string) {
  const match = value.match(moment)

  if (!match) return value
  const [, year, month, day, hour, minute, second] = match
  const at = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second ?? 0))
  const midnight = hour === "00" && minute === "00" && (second ?? "00") === "00"

  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    ...(midnight ? undefined : { hour: "2-digit", minute: "2-digit" }),
  }).format(at)
}

/** The column as a person knows it: its caption in quotes, else the internal name as it is. */
export function columnName(labels: readonly { name: string; label: string }[] | undefined, name: string) {
  const label = labels?.find((entry) => entry.name === name)?.label

  return label ? `«${label}»` : name
}
