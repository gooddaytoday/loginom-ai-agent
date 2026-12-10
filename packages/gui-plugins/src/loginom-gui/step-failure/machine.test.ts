import { expect, test } from "bun:test"
import { unknownWriteStep } from "@loginom-ai-agent/loginom-host/step-state"
import type { SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"
import { currentRecovery, recoveryHistory, shownWhileBusy } from "./machine"

const writeID = "7e0cba6c-6ae5-4db4-b482-c9d42a0160f7"

type ErrorMetadata = Extract<SessionMessageAssistantTool["state"], { status: "error" }>["metadata"]

function saveError(id: string, created: number, message: string, metadata: ErrorMetadata): SessionMessageInfo {
  return {
    id,
    type: "assistant",
    agent: "build",
    model: { id: "fixture", providerID: "test" },
    time: { created, completed: created + 1 },
    content: [{
      type: "tool",
      id: id + "-save",
      name: "loginom_dock_action_run",
      time: { created, ran: created, completed: created + 1 },
      state: {
        status: "error",
        input: { action_key: "package.save_checkpoint", operation_id: id },
        error: { type: "tool.error", message },
        metadata,
      },
    }],
  }
}

test("a fresh file conflict offers reacceptance after Continue retired the original card", () => {
  const original = saveError("interrupted", 1, "LOGINOM_CALL_UNCERTAIN", {
    loginom: { v: 1, operationId: "interrupted", state: "settled", step: unknownWriteStep },
  })

  const continued: SessionMessageInfo = {
    id: "continued",
    type: "user",
    time: { created: 3 },
    text: "Продолжи прерванный ход.",
  }

  const interrupted = [original, continued]

  const current = (messages: SessionMessageInfo[]) => currentRecovery(
    recoveryHistory(messages, undefined, [], (failure) => failure.messageID === original.id && failure.id === "interrupted-save"),
    () => ({ kind: "idle" }),
  )

  expect(current(interrupted)).toBeUndefined()
  expect(current([...interrupted, saveError("unscoped", 4, "LOGINOM_ACCEPTED_FILE_CHANGED", {})])).toBeUndefined()

  const conflict = (id: string, created: number) => saveError(id, created, "LOGINOM_ACCEPTED_FILE_CHANGED", {
    loginomHostError: "LOGINOM_ACCEPTED_FILE_CHANGED",
    loginomFileConflict: { writeID, contents: "save" },
  })

  expect(current([...interrupted, conflict("first", 4), conflict("latest", 6)])).toMatchObject({
    failure: { id: "latest-save", messageID: "latest", reaccept: writeID },
  })
})

test("recovery restores the latest unresolved Save and ignores only the accepted call", () => {
  const uncertain = (id: string, created: number, operationId = id) => saveError(id, created, "LOGINOM_CALL_UNCERTAIN", {
    loginom: { v: 1, operationId, state: "settled", step: unknownWriteStep },
  })

  const first = uncertain("first", 1)
  const accepted = uncertain("accepted", 3)

  const continued: SessionMessageInfo = {
    id: "continued",
    type: "user",
    time: { created: 5 },
    text: "Продолжи прерванный ход.",
  }

  const second = uncertain("second", 6)
  const latest = uncertain("latest", 8, "first")

  const current = (messages: SessionMessageInfo[]) => currentRecovery(
    recoveryHistory(messages, undefined, [], (failure) => failure.messageID === accepted.id && failure.id === "accepted-save"),
    () => ({ kind: "idle" }),
  )

  expect(current([first, accepted, continued])).toMatchObject({ failure: { id: "first-save" } })
  expect(current([first, accepted, continued, second])).toMatchObject({ failure: { id: "second-save" } })
  expect(current([first, accepted, continued, second, latest])).toMatchObject({ failure: { id: "latest-save" } })
})

// Owner decision step-check-closed-by-save: a later verified save of the working copy supersedes an earlier step whose
// package effect stayed unconfirmed; «Изменения пакета» shows what the copy now holds.
test("a later verified save of the working copy closes an earlier unconfirmed step", () => {
  const step: SessionMessageInfo = {
    id: "step",
    type: "assistant",
    agent: "build",
    model: { id: "fixture", providerID: "test" },
    time: { created: 1, completed: 2 },
    content: [{
      type: "tool",
      id: "step-call",
      name: "loginom_dock_node_apply",
      time: { created: 1, ran: 1, completed: 2 },
      state: {
        status: "error",
        input: { operation_id: "step" },
        error: { type: "tool.error", message: "NODE_EXECUTION_FAILED" },
        metadata: { loginom: { v: 1, operationId: "step", state: "settled", step: unknownWriteStep } },
      },
    }],
  }
  const next: SessionMessageInfo = { id: "next", type: "user", time: { created: 3 }, text: "Поменяй путь и продолжай." }
  const save = (id: string, created: number, status: "SUCCEEDED" | "FAILED"): SessionMessageInfo => ({
    id,
    type: "assistant",
    agent: "build",
    model: { id: "fixture", providerID: "test" },
    time: { created, completed: created + 1 },
    content: [{
      type: "tool",
      id: id + "-save",
      name: "loginom_dock_action_run",
      time: { created, ran: created, completed: created + 1 },
      state: {
        status: "completed",
        input: { action_key: "package.save_checkpoint", operation_id: id },
        content: [{ type: "text", text: status }],
        metadata: { loginom: { v: 1, operationId: id, state: "settled", status } },
      },
    }],
  })
  const current = (messages: SessionMessageInfo[]) => currentRecovery(recoveryHistory(messages), () => ({ kind: "idle" }))

  expect(current([step, next])).toMatchObject({ failure: { id: "step-call" } })
  expect(current([step, next, save("refused", 4, "FAILED")])).toMatchObject({ failure: { id: "step-call" } })
  expect(current([step, next, save("saved", 4, "SUCCEEDED")])).toBeUndefined()
})

// A request the runtime refused before it ran changed nothing, and its next step tells the agent to correct it. The agent
// does so in the same task, so a card would report a failure that the task's answer does not have.
test("a refused request shows no failure card", () => {
  const tool = (id: string, created: number, state: SessionMessageAssistantTool["state"]): SessionMessageInfo => ({
    id,
    type: "assistant",
    agent: "build",
    model: { id: "fixture", providerID: "test" },
    time: { created, completed: created + 1 },
    content: [{ type: "tool", id: id + "-call", name: "loginom_dock_node_apply",
      time: { created, ran: created, completed: created + 1 }, state }],
  })
  const refused = tool("refused", 1, {
    status: "error",
    input: { operation_id: "baseline-result" },
    error: { type: "tool.error", message: "REQUEST_REJECTED" },
    metadata: { loginom: {
      v: 1, operationId: "baseline-result", state: "settled", status: "NOT_APPLIED", phase: "request_rejected",
      effectPossible: false, cleanupComplete: true,
      step: { outcome: "not_applied", retryAvailable: true, persistence: "step_unsaved", save: null },
      error: { code: "REQUEST_REJECTED", message: "Explicit union tables and prefixes required", source: "runtime" },
    } },
  })
  const next = tool("next", 3, {
    status: "completed",
    input: { operation_id: "rewire-city" },
    content: [{ type: "text", text: "SUCCEEDED" }],
    metadata: { loginom: { v: 1, operationId: "rewire-city", state: "settled", status: "SUCCEEDED",
      step: { outcome: "completed", retryAvailable: false, persistence: "unknown", save: null } } },
  })
  const current = (messages: SessionMessageInfo[]) => currentRecovery(recoveryHistory(messages), () => ({ kind: "idle" }))

  expect(current([refused])).toBeUndefined()
  expect(current([refused, next])).toBeUndefined()
})

const apply = (id: string, created: number, loginom: Record<string, unknown>, failed = true): SessionMessageInfo => ({
  id,
  type: "assistant",
  agent: "build",
  model: { id: "fixture", providerID: "test" },
  time: { created, completed: created + 1 },
  content: [{ type: "tool", id: id + "-call", name: "loginom_dock_node_apply",
    time: { created, ran: created, completed: created + 1 },
    state: failed
      ? { status: "error", input: { operation_id: id }, error: { type: "tool.error", message: "FAILED" },
        metadata: { loginom: { v: 1, operationId: id, state: "settled", ...loginom } } }
      : { status: "completed", input: { operation_id: id }, content: [{ type: "text", text: "SUCCEEDED" }],
        metadata: { loginom: { v: 1, operationId: id, state: "settled", ...loginom } } } }],
})
const unapplied = { status: "FAILED", effectPossible: false, cleanupComplete: true,
  step: { outcome: "not_applied", retryAvailable: true, persistence: "step_unsaved", save: null } }
const completed = { status: "SUCCEEDED", step: { outcome: "completed", retryAvailable: false, persistence: "unknown", save: null } }
const recovery = (messages: SessionMessageInfo[]) => currentRecovery(recoveryHistory(messages), () => ({ kind: "idle" }))

// A step that changed nothing and that the agent went past is reported by its answer, not by a card.
test("a later successful step closes an earlier step that changed nothing", () => {
  expect(recovery([apply("failed", 1, unapplied)])).toMatchObject({ failure: { operationId: "failed" } })
  expect(recovery([apply("failed", 1, unapplied), apply("next", 3, completed, false)])).toBeUndefined()
})

test("a step with an unknown effect keeps its card after a later successful step", () => {
  const unknown = { status: "FAILED", step: { outcome: "check_required", retryAvailable: false, persistence: "unknown", save: null } }
  expect(recovery([apply("unknown", 1, unknown), apply("next", 3, completed, false)]))
    .toMatchObject({ failure: { operationId: "unknown" } })
})

// The card's actions are disabled while the agent works, and the agent may still get past the failure.
test("while the agent works, only a card from a finished run or a retry stays shown", () => {
  const prompt = (id: string, created: number): SessionMessageInfo =>
    ({ id, type: "user", time: { created }, text: "Продолжай" })
  const unknown = { status: "FAILED", step: { outcome: "check_required", retryAvailable: false, persistence: "unknown", save: null } }
  const running = recoveryHistory([prompt("task", 0), apply("unknown", 1, unknown)])
  const finished = recoveryHistory([prompt("task", 0), apply("unknown", 1, unknown), prompt("next", 3)])
  const [current] = running.writes
  expect(shownWhileBusy(running, { failure: current })).toBe(false)
  expect(shownWhileBusy(running, { failure: current, retry: { id: "retry", status: "pending" } })).toBe(true)
  expect(shownWhileBusy(finished, { failure: current })).toBe(true)
})
