import { expect, test } from "bun:test"
import { inspectScenarioTurn } from "./scn-02-cli"

test("begins readback when the requested turn stops in the same chat at the pinned settings", () => {
  const model = { providerID: "openai", modelID: "gpt-6.2-sol", variant: "medium" }
  const user = { id: "request", sessionID: "owned", role: "user", model } as const
  const reply = { id: "reply", sessionID: "owned", role: "assistant", parentID: "request",
    time: { completed: 1 }, finish: "stop", ...model } as const
  expect(inspectScenarioTurn([user, reply], 1, "openai/gpt-6.2-sol", "medium")).toBe(true)
  expect(inspectScenarioTurn([user, { ...reply, finish: "tool-calls" }], 1, "openai/gpt-6.2-sol", "medium")).toBe(false)
  expect(() => inspectScenarioTurn([user, { ...reply, sessionID: "other" }], 1, "openai/gpt-6.2-sol", "medium"))
    .toThrow("changed chat")
  expect(() => inspectScenarioTurn([user, reply], 1, "openai/gpt-6.2-sol", "high")).toThrow("different model settings")
})
