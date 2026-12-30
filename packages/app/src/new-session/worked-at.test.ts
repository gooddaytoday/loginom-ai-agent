import { expect, test } from "bun:test"
import { workedAt } from "./worked-at"

test("a conversation is dated by its last turn, not by the moment it was opened", () => {
  expect(workedAt({ created: 1, busy: 5, idle: 7, updated: 100 })).toBe(7)
  // A running turn is newer than the previous turn's end.
  expect(workedAt({ created: 1, busy: 9, idle: 7, updated: 100 })).toBe(9)
  expect(workedAt({ created: 1, updated: 100 })).toBe(100)
  expect(workedAt({ created: 1 })).toBe(1)
})
