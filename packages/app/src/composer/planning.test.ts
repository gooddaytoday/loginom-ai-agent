import { expect, test } from "bun:test"
import type { SessionMessageAssistant, SessionMessageInfo } from "@opencode/client/promise"
import { agentBeforePlanning, followsPlan, waitingPlan, withBuildRequest } from "./planning"

const user = (id: string): SessionMessageInfo => ({ id, type: "user", text: "Посчитай", time: { created: 1 } })

const answer = (id: string, input: Partial<SessionMessageAssistant> = {}): SessionMessageAssistant => ({
  id,
  type: "assistant",
  agent: "plan",
  model: { id: "sol", providerID: "opencode" },
  content: [{ type: "text", text: "План" }],
  finish: "stop",
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, completed: 2 },
  ...input,
})

const switched = (agent: string): SessionMessageInfo => ({ id: "switch", type: "agent-switched", agent, time: { created: 3 } })

test("a conversation waits on the planning agent's last finished answer", () => {
  expect(waitingPlan([user("u1"), answer("a1")])?.id).toBe("a1")
  // Turning the mode off by hand leaves the plan ready to build.
  expect(waitingPlan([user("u1"), answer("a1"), switched("build")])?.id).toBe("a1")
})

test.each<[string, SessionMessageInfo[]]>([
  ["another agent answered", [user("u1"), answer("a1", { agent: "build" })]],
  ["the person sent something after it", [user("u1"), answer("a1"), user("u2")]],
  ["the turn goes on", [user("u1"), answer("a1", { finish: "tool-calls" })]],
  ["the answer is still being written", [user("u1"), answer("a1", { finish: undefined })]],
  ["the turn failed", [user("u1"), answer("a1", { error: { type: "unknown", message: "Сбой" } })]],
  ["nothing was sent", []],
])("no plan waits when %s", (_, messages) => {
  expect(waitingPlan(messages)).toBeUndefined()
})

test("a plan stands before the shorter answer that follows it in the turn", () => {
  const plan = answer("a1", { content: [{ type: "text", text: "## План: продажи\n### Шаги\n1. Загрузить файл." }] })
  const short = answer("a2", { content: [{ type: "text", text: "Жду решения." }] })
  expect(waitingPlan([user("u1"), plan, short])?.id).toBe("a1")
  // Another turn's plan is not taken for this one's.
  expect(waitingPlan([user("u1"), plan, user("u2"), short])?.id).toBe("a2")
})

test("only the first request after a plan, run by another agent, carries it out", () => {
  const step = answer("a2", { agent: "build", finish: undefined })
  expect(followsPlan([user("u1"), answer("a1"), switched("build"), user("u2"), step], [step])).toBe(true)
  expect(followsPlan([user("u1"), answer("a1"), user("u2"), answer("a2")], [answer("a2")])).toBe(false)

  const later = answer("a3", { agent: "build" })
  expect(followsPlan([user("u1"), answer("a1"), user("u2"), step, user("u3"), later], [later])).toBe(false)
  expect(followsPlan([user("u1")], [])).toBe(false)
})

test("the agent before planning is the last one that worked", () => {
  expect(agentBeforePlanning([user("u1"), answer("a1", { agent: "auditor" }), user("u2"), answer("a2")])).toBe("auditor")
  expect(agentBeforePlanning([user("u1"), answer("a1")])).toBeUndefined()
})

test("the build request leads the person's own draft and is not repeated", () => {
  const text = (content: string) => ({ type: "text" as const, content, start: 0, end: content.length })
  const request = "Строй по плану."
  expect(withBuildRequest([text("")], request)).toEqual([text(request)])

  const next = withBuildRequest([text("Без склада.")], request)
  expect(next).toEqual([
    { type: "text", content: "Строй по плану. ", start: 0, end: 16 },
    { type: "text", content: "Без склада.", start: 16, end: 27 },
  ])
  expect(withBuildRequest(next, request)).toEqual(next)
})
