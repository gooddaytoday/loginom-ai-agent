import { expect, test } from "bun:test"
import { attemptsIn } from "../src/step-attempts"

test("an interrupted package open offers a retry after the first failure", () => {
  const tool = { type: "tool", name: "loginom_dock_prepare" } as const
  const input = { intent: "open_package", package_path: "/user/report.lgp" }
  const failed = {
    ...tool,
    id: "original",
    state: {
      status: "error",
      input,
      error: { message: "Loginom lost its connection" },
      metadata: {
        loginom: { v: 1, operationId: "original", state: "settled", status: "FAILED", kind: "read", phase: "open_interrupted" },
      },
    },
  } as const
  const retry = {
    ...tool,
    id: "retry",
    state: {
      status: "completed",
      input,
      metadata: { loginom: { v: 1, operationId: "retry", state: "settled", status: "SUCCEEDED", kind: "read" } },
    },
  } as const
  const first = { type: "assistant", id: "first", time: { completed: 1 }, content: [failed] } as const
  const second = { type: "assistant", id: "second", time: { completed: 2 }, content: [retry] } as const

  const messages = [first, second]
  expect(attemptsIn(messages.slice(0, 1)).read?.call.id).toBe("original")
  expect(attemptsIn(messages).read).toBeUndefined()
})
