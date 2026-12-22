import { expect, test } from "bun:test"
import { recentRows, startCase } from "./start-model"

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
