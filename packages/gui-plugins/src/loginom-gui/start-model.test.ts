import { expect, test } from "bun:test"
import { describedFiles, fileActions, isTable, recentRows, startCase } from "./start-model"

const now = new Date(2026, 10, 12, 15, 0).getTime()

const at = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute).getTime()

const conversation = (id: string, updated: number, activity: "idle" | "running" | "input" = "idle") => ({
  id,
  title: id,
  updated,
  activity,
})

test("the start case waits for the list, then tells a first launch from an ordinary day", () => {
  expect(startCase(undefined)).toBeUndefined()
  expect(startCase([])).toBe("first")
  expect(startCase([conversation("a", now)])).toBe("day")
})

test("continue lists the three latest conversations and marks only the waiting one", () => {
  const rows = recentRows(
    [
      conversation("older", at(3, 9)),
      conversation("today", at(12, 11, 40)),
      conversation("yesterday", at(11, 23, 59), "input"),
      conversation("oldest", at(1, 9)),
    ],
    now,
  )

  expect(rows.map((row) => [row.id, row.when, row.waits])).toEqual([
    ["today", "today", false],
    ["yesterday", "yesterday", true],
    ["older", "earlier", false],
  ])
})

test("yesterday is the previous calendar day, not the previous 24 hours", () => {
  expect(recentRows([conversation("late", at(11, 0, 5))], now)[0]?.when).toBe("yesterday")
  expect(recentRows([conversation("two days", at(10, 23, 59))], now)[0]?.when).toBe("earlier")
  expect(recentRows([conversation("early", at(12, 0, 5))], now)[0]?.when).toBe("today")
})

const column = (name: string, kind: "date" | "number" | "text") => ({ name, kind })

test("the card names every file but a package, and only a table is read before the task is sent", () => {
  const files = ["Продажи.XLSX", "b.csv", "Отчёт.LGP", "old.xls", "contract.pdf"].map((filename) => ({ filename }))
  const named = describedFiles(files).map((file) => file.filename)
  expect(named).toEqual(["Продажи.XLSX", "b.csv", "old.xls", "contract.pdf"])
  expect(named.map(isTable)).toEqual([true, true, false, false])
})

test("the actions fit the columns", () => {
  expect(fileActions([column("date", "date"), column("payment_amount", "number")])).toEqual(["months", "dashboard", "forecast", "errors"])
  expect(fileActions([column("Дата", "date"), column("Остаток", "number")])).toEqual(["months", "dashboard", "forecast", "errors"])
  expect(fileActions([column("shop", "text"), column("Сумма", "number")])).toEqual(["totals", "dashboard", "errors"])
  expect(fileActions([column("date", "date"), column("shop", "text")])).toEqual(["errors"])
})

test("a row tells a working agent from a waiting one", () => {
  const rows = recentRows([conversation("busy", now, "running"), conversation("asks", now - 1, "input")], now)

  expect(rows.map((row) => [row.id, row.works, row.waits])).toEqual([
    ["busy", true, false],
    ["asks", false, true],
  ])
})
