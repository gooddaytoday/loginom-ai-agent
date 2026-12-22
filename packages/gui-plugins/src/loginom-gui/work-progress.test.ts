import type { SessionMessageInfo } from "@opencode/client/promise"
import { expect, test } from "bun:test"
import { workProgress } from "./work-progress"

const prompt = (id: string, created: number): SessionMessageInfo => ({ id, type: "user", time: { created }, text: "go" })

const plan = (statuses: string[]): SessionMessageInfo => ({
  id: "plan",
  type: "assistant",
  agent: "build",
  model: { id: "fixture", providerID: "test" },
  time: { created: 2_000 },
  content: [
    {
      type: "tool",
      id: "todos",
      name: "todowrite",
      time: { created: 2_000 },
      state: {
        status: "completed",
        input: { todos: statuses.map((status, index) => ({ content: `step ${index}`, status })) },
        content: [{ type: "text", text: "" }],
      },
    },
  ],
})

test("counts the minutes since the latest request", () => {
  expect(workProgress([prompt("a", 1_000), prompt("b", 60_000)], 250_000)).toEqual({ minutes: 3 })
})

test("says which step of the plan is under way, leaving cancelled ones out", () => {
  const messages = [prompt("a", 0), plan(["completed", "cancelled", "in_progress", "pending"])]

  expect(workProgress(messages, 30_000)).toEqual({ minutes: 0, step: 2, total: 3 })
})

test("a finished plan of an earlier request is not this one's", () => {
  expect(workProgress([prompt("a", 0), plan(["completed"]), prompt("b", 5_000)], 10_000)).toEqual({ minutes: 0 })
})

test("says nothing without a request", () => {
  expect(workProgress([], 10_000)).toBeUndefined()
})
