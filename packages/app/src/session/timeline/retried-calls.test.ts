import type { JsonValue, SessionMessageInfo } from "@opencode/client/promise"
import { expect, test } from "bun:test"
import { retriedCalls } from "./retried-calls"

const failed = (id: string, metadata: Record<string, JsonValue>): SessionMessageInfo => ({
  id,
  type: "assistant",
  agent: "build",
  model: { id: "fixture", providerID: "test" },
  time: { created: 1, completed: 2 },
  content: [
    {
      type: "tool",
      id: id + "-call",
      name: "loginom_dock_node_apply",
      time: { created: 1 },
      state: { status: "error", input: {}, error: { type: "tool.error", message: "FAILED" }, metadata },
    },
  ],
})

const idle = (outcome: "succeeded" | "failed" | "interrupted"): SessionMessageInfo => ({
  id: "idle",
  type: "idle",
  time: { created: 3 },
  outcome,
})

const receipt = (outcome: string) => ({
  loginom: {
    v: 1,
    operationId: "op",
    state: "settled",
    status: "FAILED",
    step: { outcome, retryAvailable: false, persistence: "unknown", save: null },
  },
})

const kinds = (messages: SessionMessageInfo[]) => [...retriedCalls(messages).values()]

test("a failure the agent works past reads as a first try, while the turn runs and after it ends well", () => {
  const messages = [failed("a", receipt("not_applied")), failed("b", { loginomHostError: "LOGINOM_HOST_REQUEST_FAILED" })]

  expect(kinds(messages)).toEqual(["now", "now"])
  expect(kinds([...messages, idle("succeeded")])).toEqual(["done", "done"])
})

test("a failure that ends the turn, needs a check or needs the person keeps its own look", () => {
  expect(kinds([failed("a", receipt("not_applied")), idle("failed")])).toEqual([])
  expect(kinds([failed("a", receipt("not_applied")), idle("interrupted")])).toEqual([])
  expect(kinds([failed("a", receipt("check_required"))])).toEqual([])
  expect(kinds([failed("a", { loginomHostError: "LOGINOM_CALL_UNCERTAIN" })])).toEqual([])
  expect(kinds([failed("a", { permissionDenied: true })])).toEqual([])
  expect(kinds([failed("a", { loginom: { ...receipt("not_applied").loginom, manualEdits: { omitted: 1 } } })])).toEqual([])
})
