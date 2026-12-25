import { expect, test } from "bun:test"
import { withLoginomMetadata } from "../../loginom-runtime/client/lib/loginom-feed-metadata.mjs"
import { nodeResultReply } from "../../loginom-runtime/client/lib/node-result-reply.mjs"
import { loginomFeedMetadata } from "../../loginom-runtime/client/lib/user-results.mjs"
import { decodeLoginomMetadata } from "../src/loginom-metadata"
import { attemptsIn, sameStep, stepShown } from "../src/step-attempts"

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

// A timeout leaves no receipt, so only its code tells that two reads with and without ports meant one target.
test.each(["LOGINOM_RUNTIME_TIMEOUT", 'LOGINOM_RUNTIME_TIMEOUT: {"reason":"Loginom не ответил вовремя."}'])(
  "two timeouts of one read are one target: %s",
  (message) => {
    const read = (id: string, ports?: number[]) =>
      ({
        type: "assistant",
        id,
        time: { completed: 1 },
        content: [
          {
            type: "tool",
            id,
            name: "loginom_dock_node_read",
            state: {
              status: "error",
              input: { operation_id: id, source_operation_id: "orders", ...(ports && { read: { ports } }) },
              error: { message },
              metadata: { loginomHostError: "LOGINOM_RUNTIME_TIMEOUT" },
            },
          },
        ],
      }) as const

    expect(attemptsIn([read("first"), read("second", [0])]).read?.call.id).toBe("second")
  },
)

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

// A fix is called fixed only by a step of its own turn that ended well.
test("a step shows a result once it succeeded, in the turn that began it", () => {
  const call = (name: string, id: string, status: string, loginom?: object, pending = false) => ({
    type: "tool",
    id: `${name}-${id}-${status}`,
    name: `loginom_dock_${name}`,
    state: {
      status,
      input: { operation_id: id },
      ...(status === "error" && { error: { message: "refused" } }),
      metadata: { ...(loginom && { loginom: { v: 1, operationId: id, ...loginom } }), ...(pending && { loginomPending: true }) },
    },
  })
  const running = { state: "running" }
  const succeeded = { state: "settled", status: "SUCCEEDED" }
  const shown = (...content: unknown[]) =>
    stepShown([{ type: "assistant", id: "a", time: { completed: 1 }, content }] as Parameters<typeof stepShown>[0], "op")

  expect(shown(call("node_read", "op", "completed", succeeded))).toBe(true)
  expect(shown(call("node_apply", "op", "completed", running, true), call("node_wait", "op", "completed", succeeded))).toBe(true)
  expect(shown()).toBe(false)
  expect(shown(call("node_read", "other", "completed", succeeded))).toBe(false)
  expect(shown(call("node_apply", "op", "completed", running, true))).toBe(false)
  expect(shown(call("node_read", "op", "completed"))).toBe(false)
  expect(shown(call("node_read", "op", "completed", { state: "settled" }))).toBe(false)
  expect(shown(call("node_read", "op", "error", { state: "settled", status: "FAILED" }))).toBe(false)
  // An opened or saved package proves that, not what the package computes.
  expect(shown(call("prepare", "op", "completed", succeeded))).toBe(false)
  const save = call("action_run", "op", "completed", succeeded)
  expect(shown({ ...save, state: { ...save.state, input: { ...save.state.input, action_key: "package.save_checkpoint" } } })).toBe(false)
  // A poll also answers for a step of an earlier turn.
  expect(shown(call("operation_inspect", "op", "completed", succeeded))).toBe(false)
})

test.each(["dock_node_apply", "dock_node_read"])("the runtime's own receipt of a finished %s shows its result", (tool) => {
  const job = {
    operation_id: "check",
    attempt: 1,
    state: "settled",
    outcome: {
      status: "SUCCEEDED",
      action_key: "node.apply",
      phase: "node_ready",
      effect_possible: true,
      cleanup_complete: true,
      output: { execution: { status: "completed", execution_id: "run" }, output: {}, warnings: [] },
    },
  }
  const profile = { userProfile: true, tool }
  const reply = nodeResultReply(job, profile)
  const receipt = loginomFeedMetadata(reply, { tool, facts: undefined, inputReceipt: undefined })
  const loginom = decodeLoginomMetadata(withLoginomMetadata({}, { receipt })._meta?.loginom, { toolCallId: "call" })
  const state = { status: "completed", input: { operation_id: "check" }, metadata: { loginom } } as const
  const call = { type: "tool", id: "call", name: `loginom_${tool}`, state } as const
  const messages = [{ type: "assistant", id: "a", time: { completed: 1 }, content: [call] }] as const
  expect(stepShown(messages, "check")).toBe(true)
  expect(stepShown(messages, "call")).toBe(false)
})
