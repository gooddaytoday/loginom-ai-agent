import { expect, test } from "bun:test"
import { sessionLabel } from "./title"

test("a conversation without a name of its own takes the given one", () => {
  const untitled = "Новый разговор"

  expect(sessionLabel({}, untitled)).toBe(untitled)
  expect(sessionLabel({ title: "New session - 2026-12-22T10:00:00.000Z" }, untitled)).toBe(untitled)
  expect(sessionLabel({ title: "New session plan" }, untitled)).toBe("New session plan")
  expect(sessionLabel({ title: "New session - 2026-12-22T10:00:00.000Z" })).toBe("New session")
})
