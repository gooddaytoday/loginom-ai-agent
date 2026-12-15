import { expect, test } from "bun:test"
import { attemptsIn, sameStep } from "../src/step-attempts"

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

  expect(attemptsIn([first]).read?.call.id).toBe("original")
  expect(attemptsIn<typeof failed | typeof retry>([first, second]).read).toBeUndefined()
})

// beta-stabilize 1a: removing one link does not confirm a failed removal of another link of the same node.
test("node link removals of different links are different steps", () => {
  const ref = (node_id: string) => ({ document_id: "doc", workflow_id: "wf", node_id })
  const apply = (id: string, source: string) =>
    ({
      messageID: "message",
      call: {
        type: "tool",
        id,
        name: "loginom_dock_node_apply",
        state: {
          status: "completed",
          input: {
            document_id: "doc",
            workflow_ref: { workflow_id: "wf" },
            target: { kind: "existing", type: "transform.sorting", ref: ref("sorting") },
            inputs: [],
            remove_inputs: [{ source: ref(source), output: 0, input: 0 }],
            mode: "keys",
            parameters: {},
            finish: "done",
          },
        },
      },
    }) as unknown as Parameters<typeof sameStep>[0]

  expect(sameStep(apply("first", "grouping"), apply("retry", "grouping"))).toBe(true)
  expect(sameStep(apply("first", "grouping"), apply("other", "calculator"))).toBe(false)
})
