import type { JsonValue, SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"
import { expect, test } from "bun:test"
import { admittedPath, liveWork, workProgress } from "./work-progress"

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

const call = (id: string, name: string, status: "running" | "completed", metadata: Record<string, JsonValue> = {}): SessionMessageAssistantTool => ({
  type: "tool",
  id,
  name,
  time: { created: 1 },
  state:
    status === "running"
      ? { status, input: {}, metadata }
      : { status, input: {}, metadata, content: [{ type: "text", text: "" }] },
})

const said = (content: Extract<SessionMessageInfo, { type: "assistant" }>["content"]): SessionMessageInfo => ({
  id: "work",
  type: "assistant",
  agent: "build",
  model: { id: "fixture", providerID: "test" },
  time: { created: 1 },
  content,
})

const name = (tool: { name: string }) =>
  tool.name === "look" ? { text: "Осматриваю", minor: true as const } : { text: "Соединяю" }

test("looking around never replaces the step under way", () => {
  const messages = [prompt("a", 0), said([call("1", "join", "running"), call("2", "look", "running")])]

  expect(liveWork(messages, name)).toEqual({ kind: "call", text: "Соединяю", stalled: false })
})

test("a step reporting its phase wins over looking around", () => {
  const loginomStep = { version: 1, phase: "configuring", startedAt: 1, lastReplyAt: 2, stalledSince: 3, substep: null }
  const messages = [prompt("a", 0), said([call("1", "look", "running", { loginomStep }), call("2", "look", "running")])]

  expect(liveWork(messages, name)).toEqual({ kind: "phase", phase: "configuring", stalled: true })
})

test("between calls the agent is thinking, and writing once words come", () => {
  expect(liveWork([prompt("a", 0), said([call("1", "join", "completed")])], name)).toEqual({ kind: "thinking", stalled: false })
  expect(liveWork([prompt("a", 0), said([{ type: "text", text: "Готово" }])], name)).toEqual({ kind: "writing", stalled: false })
})

test("names the file being delivered by the call that admitted it", () => {
  const admit: SessionMessageAssistantTool = {
    type: "tool",
    id: "admit",
    name: "loginom_file_admit",
    time: { created: 1 },
    state: {
      status: "completed",
      input: { path: "/data/sales.csv" },
      content: [{ type: "text", text: '{"artifact_id":"art-1"}' }],
    },
  }

  expect(admittedPath([said([admit])], "art-1")).toBe("/data/sales.csv")
  expect(admittedPath([said([admit])], "art-2")).toBeUndefined()
})
