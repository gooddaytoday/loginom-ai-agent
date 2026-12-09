import { expect, test } from "bun:test"
import { unknownWriteStep } from "@loginom-ai-agent/loginom-host/step-state"
import type { SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"
import { currentRecovery, recoveryHistory } from "./machine"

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
