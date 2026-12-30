import { expect, test } from "bun:test"
import { unknownWriteStep } from "@loginom-ai-agent/loginom-host/step-state"
import type { JsonValue, SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"
import { checkResult, clearable, clearResult, currentRecovery, needsCheck, recoveryHistory, shownWhileBusy } from "./machine"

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

// Owner decision look-and-continue (2026-12-23): the agent looked at the package and went on, so nothing is left to ask.
test("a later successful step closes the card of a step with an unknown effect", () => {
  const unknown = { status: "FAILED", step: { outcome: "check_required", retryAvailable: false, persistence: "unknown", save: null } }
  expect(recovery([apply("unknown", 1, unknown)])).toMatchObject({ failure: { operationId: "unknown" } })
  expect(recovery([apply("unknown", 1, unknown), apply("next", 3, completed, false)])).toBeUndefined()
  const look = receipt("look", 3, "loginom_dock_operation_inspect", { operation_id: "another" },
    { v: 1, operationId: "another", state: "settled", status: "SUCCEEDED" })
  expect(recovery([apply("unknown", 1, unknown), look])).toMatchObject({ failure: { operationId: "unknown" } })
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

// Owner decision 7: when no check settles a write, the user who checked the package by hand clears it from the card.
const lostWrite = "0d3b7f0e-5a43-4c1e-9d55-8f1d1e0f6a21"
const peerWrite = "4f6e2c8a-1b7d-4e39-a0c5-2d9b8e7f1c34"

function copyError(id: string, created: number): SessionMessageInfo {
  return {
    id,
    type: "assistant",
    agent: "build",
    model: { id: "fixture", providerID: "test" },
    time: { created, completed: created + 1 },
    content: [{
      type: "tool",
      id: id + "-copy",
      name: "loginom_dock_prepare",
      time: { created, ran: created, completed: created + 1 },
      state: {
        status: "error",
        input: { intent: "open_package", package_path: "/user/P2a.lgp", copy_for_edit: true },
        error: { type: "tool.error", message: "LOGINOM_CALL_UNCERTAIN" },
        metadata: { loginom: { v: 1, operationId: id, state: "settled", step: unknownWriteStep } },
      },
    }],
  }
}

test("a check that cannot settle the write offers a manual clear naming what to check", () => {
  const [failure] = recoveryHistory([saveError("lost", 1, "LOGINOM_CALL_UNCERTAIN", {
    loginom: { v: 1, operationId: "lost", state: "settled", step: unknownWriteStep },
  })]).writes
  const check = checkResult({
    status: "unknown", writeID: lostWrite, operationId: "lost", step: unknownWriteStep, readback: "unavailable",
    acceptAvailable: true, packages: ["/user/report_demo.lgp"], startedAt: 1_765_600_000_000,
  }, "lost", false)

  expect(check).toMatchObject({ kind: "unknown", acceptWriteID: lostWrite })
  expect(clearable(failure, { kind: "idle", check })).toEqual({
    writeID: lostWrite, packages: ["/user/report_demo.lgp"], startedAt: 1_765_600_000_000, foreign: false,
  })
  // Before a check, and after one that settled the write, there is nothing to clear.
  expect(clearable(failure, { kind: "idle" })).toBeUndefined()
  expect(clearable(failure, { kind: "idle", check: checkResult({ status: "applied", writeID: lostWrite, operationId: "lost" }, "lost", false) }))
    .toBeUndefined()
})

test("a copy blocked by another conversation keeps its card and offers to clear that write", () => {
  const history = recoveryHistory([copyError("blocked", 1)])
  const [failure] = history.writes
  const blocker = { writeID: peerWrite, packages: ["/user/P2a.lgp"], startedAt: 1_765_500_000_000 }
  const blocked = checkResult({ status: "unknown", blockedBy: [blocker] }, "blocked", true)

  expect(blocked).toEqual({ kind: "missing", operationId: "blocked", blockedBy: [blocker] })
  expect(currentRecovery(history, () => ({ kind: "idle", check: blocked }))).toMatchObject({ failure: { id: "blocked-copy" } })
  expect(clearable(failure, { kind: "idle", check: blocked })).toEqual({ ...blocker, foreign: true })
  // A copy call that left no record and that nothing blocks has nothing to check, as before.
  const missing = checkResult({ status: "unknown" }, "blocked", true)
  expect(currentRecovery(history, () => ({ kind: "idle", check: missing }))).toBeUndefined()
})

test("a copy interrupted by a restart before it left a write is not reported as blocked", () => {
  const interrupted: SessionMessageInfo = {
    id: "interrupted",
    type: "assistant",
    agent: "build",
    model: { id: "fixture", providerID: "test" },
    time: { created: 1, completed: 2 },
    content: [{
      type: "tool",
      id: "interrupted-copy",
      name: "loginom_dock_prepare",
      time: { created: 1, ran: 1, completed: 2 },
      state: {
        status: "error",
        input: { intent: "open_package", package_path: "/user/P2a.lgp", copy_for_edit: true },
        error: { type: "aborted", message: "Aborted" },
      },
    }],
  }
  const restart: SessionMessageInfo = {
    id: "restart", type: "idle", time: { created: 3 }, outcome: "interrupted", interruption: { reason: "restart" },
  }
  const history = recoveryHistory([interrupted, restart])
  const [failure] = history.writes
  const blocker = { writeID: peerWrite, packages: ["/user/P2a.lgp"], startedAt: 1_765_500_000_000 }
  const check = checkResult({ status: "unknown", blockedBy: [blocker] }, failure.operationId, true)

  expect(failure).toMatchObject({ id: "interrupted-copy", byCall: true, contents: "copy" })
  expect(currentRecovery(history, () => ({ kind: "idle", check }))).toBeUndefined()
  expect(clearable(failure, { kind: "idle", check })).toBeUndefined()
})

test("a confirmed clear resolves the card; a refusal or a lost reply keeps it", () => {
  const history = recoveryHistory([copyError("blocked", 1)])
  const [failure] = history.writes
  const blocker = { writeID: peerWrite, packages: ["/user/P2a.lgp"], startedAt: 1_765_500_000_000 }
  const blocked = checkResult({ status: "unknown", blockedBy: [blocker] }, "blocked", true)
  const target = { ...blocker, foreign: true }

  const done = clearResult(blocked, "blocked", target, {
    status: "resolved_by_user", clearedByUser: true, step: unknownWriteStep, ...blocker,
  })
  expect(done).toEqual({ cleared: true, check: { kind: "resolved_by_user", operationId: "blocked", step: unknownWriteStep, clearedByUser: true } })
  expect(clearable(failure, { kind: "idle", check: done.check })).toBeUndefined()
  expect(needsCheck(failure, { kind: "idle", check: done.check })).toBe(false)

  for (const reply of [undefined, { status: "unknown" as const }])
    expect(clearResult(blocked, "blocked", target, reply)).toEqual({ cleared: false, check: blocked })

  // The conversation's own write that a check settled meanwhile shows that verdict instead.
  const own = { writeID: lostWrite, packages: ["/user/report_demo.lgp"], startedAt: 1, foreign: false }
  const unknown = checkResult({ status: "unknown", writeID: lostWrite, operationId: "lost", packages: own.packages, startedAt: 1 }, "lost", false)
  expect(clearResult(unknown, "lost", own, { status: "applied", writeID: lostWrite, operationId: "lost" }))
    .toEqual({ cleared: false, check: { kind: "applied", operationId: "lost" } })
  // An accepted file is not a manual clear.
  expect(clearResult(unknown, "lost", own, { status: "resolved_by_user", writeID: lostWrite, acceptAvailable: true }).cleared)
    .toBe(false)
})

// D41 (function 7) live B17 №3: a node write blocked by another conversation's unknown write, then a status poll that the
// runtime refused («Unknown node operation»). The card showed only «Не удалось выполнить шаг · Unknown node operation»; it
// must keep the blocked write, ask by call and offer to clear the blocking write.
test("D41 a node write blocked by another conversation keeps its card past a refused poll and offers the clear", () => {
  const tool = (id: string, name: string, input: object, state: object) => ({ type: "tool" as const, id, name,
    time: { created: 1, ran: 1, completed: 2 }, state: { input, ...state } })
  const message: SessionMessageInfo = {
    id: "blocked-run", type: "assistant", agent: "build", model: { id: "fixture", providerID: "test" }, time: { created: 1, completed: 3 },
    content: [
      tool("blocked-apply", "loginom_dock_node_apply", { operation_id: "baseline-result-01", finish: "execute" }, {
        status: "error", error: { type: "tool.error", message: "LOGINOM_CALL_UNCERTAIN" },
        metadata: { loginom: { v: 1, operationId: "baseline-result-01", state: "settled", step: { ...unknownWriteStep, reason: "blocked_write" } } } }),
      tool("refused-poll", "loginom_dock_node_status", { operation_id: "baseline-result-01" }, {
        status: "error", error: { type: "tool.error", message: "Unknown node operation" },
        metadata: { loginom: { v: 1, operationId: "baseline-result-01", state: "settled", status: "NOT_APPLIED", phase: "request_rejected",
          effectPossible: false, cleanupComplete: true, limitations: [], error: { code: "REQUEST_REJECTED", message: "Unknown node operation", source: "runtime" } } } }),
    ],
  } as SessionMessageInfo
  const history = recoveryHistory([message])
  const [failure] = history.writes
  expect(failure).toMatchObject({ id: "blocked-apply", operationId: "baseline-result-01", byCall: true })
  const blocker = { writeID: peerWrite, packages: ["/user/P2a — правка агента.lgp"], startedAt: 1_765_500_000_000 }
  const blocked = checkResult({ status: "unknown", blockedBy: [blocker] }, failure.operationId, true)
  expect(currentRecovery(history, () => ({ kind: "idle", check: blocked }))).toMatchObject({ failure: { id: "blocked-apply" } })
  expect(clearable(failure, { kind: "idle", check: blocked })).toEqual({ ...blocker, foreign: true })
})

// The same request is refused again, so nothing offers to repeat it. The receipt is what the runtime sent for a save under a
// wrong path: settled, not applied and free to repeat, with the refusal only in its phase.
test("a request refused before it ran has no failure card", () => {
  const save = (phase?: string): SessionMessageInfo => ({
    id: "save-run", type: "assistant", agent: "build", model: { id: "fixture", providerID: "test" }, time: { created: 1, completed: 3 },
    content: [{ type: "tool", id: "save", name: "loginom_dock_action_run", time: { created: 1, ran: 1, completed: 2 }, state: {
      status: "completed", content: [], input: { action_key: "package.save_checkpoint", operation_id: "save-final" },
      metadata: { loginom: { v: 1, operationId: "save-final", state: "settled", ...(phase && { phase }),
        step: { outcome: "not_applied", retryAvailable: true, persistence: "step_unsaved", save: {
          operationId: "checkpoint", path: "/user/Черновик.lgp", throughStep: { operationId: "join", label: "Соединение" },
        } } } },
    } }],
  } as unknown as SessionMessageInfo)
  expect(recoveryHistory([save()]).writes).toHaveLength(1)
  expect(recoveryHistory([save("request_rejected")]).writes).toEqual([])
})

const idle = (outcome: "succeeded" | "interrupted" | "failed"): SessionMessageInfo => ({
  id: "idle-" + outcome,
  type: "idle",
  time: { created: 9 },
  outcome,
})

// The agent went another way and finished: its answer says what was left undone.
test("a turn that succeeded closes a step that changed nothing", () => {
  expect(recovery([apply("failed", 1, unapplied), idle("succeeded")])).toBeUndefined()
  expect(recovery([apply("failed", 1, unapplied), idle("interrupted")])).toMatchObject({
    failure: { operationId: "failed" },
  })
  expect(recovery([apply("failed", 1, unapplied), idle("failed")])).toMatchObject({ failure: { operationId: "failed" } })
})

test("a turn that succeeded keeps the card of a step with an unknown effect", () => {
  const unknown = { status: "FAILED", step: { outcome: "check_required", retryAvailable: false, persistence: "unknown", save: null } }

  expect(recovery([apply("unknown", 1, unknown), idle("succeeded")])).toMatchObject({
    failure: { operationId: "unknown" },
  })
})

// Receipts of a live turn: an import stopped with an unknown effect, was released, and the same node was then set up
// under a new operation.
const nodeID = "{5a0d9f6e-2f6e-4f0a-9d8b-0a3c1f2b4d11}"
const stoppedNode = { guid: nodeID, label: "Продажи", type: "imports.text" }
const receipt = (
  id: string,
  created: number,
  name: string,
  input: Record<string, JsonValue>,
  loginom: Record<string, JsonValue>,
  failed = false,
): SessionMessageInfo => ({
  id,
  type: "assistant",
  agent: "build",
  model: { id: "fixture", providerID: "test" },
  time: { created, completed: created + 1 },
  content: [{
    type: "tool",
    id: id + "-call",
    name,
    time: { created, ran: created, completed: created + 1 },
    state: failed
      ? { status: "error", input, error: { type: "tool.error", message: "NODE_APPLY_STOPPED" },
        metadata: { loginom: { v: 1, state: "settled", ...loginom } } }
      : { status: "completed", input, content: [{ type: "text", text: "ok" }],
        metadata: { loginom: { v: 1, state: "settled", ...loginom } } },
  }],
})
const unknownEffect = { outcome: "check_required", retryAvailable: false, persistence: "unknown", save: null }
const done = { outcome: "completed", retryAvailable: false, persistence: "unknown", save: null }
const applied = receipt("apply", 1, "loginom_dock_node_apply", { operation_id: "X-import" },
  { operationId: "X-import", status: "SUCCEEDED", state: "running", node: stoppedNode })
const stopped = receipt("wait", 2, "loginom_dock_node_wait", { operation_id: "X-import" },
  { operationId: "X-import", status: "AMBIGUOUS", phase: "configure", node: stoppedNode, step: unknownEffect }, true)
const recovered = receipt("recover", 4, "loginom_dock_operation_recover",
  { operation_id: "X-import", recovery_operation_id: "repair-1", strategy: "abandon_operation" },
  { operationId: "X-import", status: "SUCCEEDED", step: { ...done, outcome: "released" } })
const again = receipt("again", 5, "loginom_dock_node_apply", { operation_id: "X-import-configure" },
  { operationId: "X-import-configure", status: "SUCCEEDED", kind: "configure", node: stoppedNode, step: done })
const elsewhere = receipt("other", 6, "loginom_dock_node_apply", { operation_id: "calc" },
  { operationId: "calc", status: "SUCCEEDED", kind: "configure", step: done,
    node: { guid: "{9b1c2d3e-0000-4000-8000-000000000001}", label: "Калькулятор", type: "transform.calculator" } })

test.each([
  { proof: "a completed recovery", later: [recovered] },
  { proof: "a later success on the same node", later: [again] },
  { proof: "both, as it happened", later: [recovered, again, elsewhere] },
])("a stopped step is settled by $proof", ({ later }) => {
  const history = recoveryHistory([applied, stopped, ...later, idle("succeeded")])

  expect(history.writes).toEqual([])
  expect(currentRecovery(history, () => ({ kind: "idle" }))).toBeUndefined()
})

test("a stopped step keeps its card after the turn unless a later step succeeded", () => {
  expect(recovery([applied, stopped, elsewhere, idle("succeeded")])).toBeUndefined()
  expect(recovery([applied, stopped, idle("succeeded")])).toMatchObject({
    failure: { operationId: "X-import" },
  })
})

// The reply of a live Save under a taken name: the file stayed as it was, and the agent saved under another name or asked.
const taken = {
  status: "NOT_APPLIED", action_key: "package.save_checkpoint", phase: "applying", effect_possible: true,
  output: { path: "/reports/Сводка.lgp", conflict: true }, error: null, cleanup_complete: true,
}
const refusedSave = (step: Record<string, JsonValue>, reply: object = taken, status = "NOT_APPLIED") =>
  saveError("taken", 1, JSON.stringify(reply) + "\n\nЧерновик сохранён.", {
    loginom: { v: 1, operationId: "taken", state: "settled", status, step },
  })
const savedElsewhere = (): SessionMessageInfo => receipt("elsewhere", 3, "loginom_dock_action_run",
  { action_key: "package.save_checkpoint", operation_id: "elsewhere" },
  { operationId: "elsewhere", status: "SUCCEEDED", step: done })

test.each([
  { receipt: "not applied", step: unapplied.step },
  { receipt: "unknown, as conversations before this repair keep it", step: { ...unknownWriteStep } },
])("a save refused because the file exists leaves no card after a turn that succeeded: $receipt", ({ step }) => {
  const refused = refusedSave(step)

  expect(recovery([refused, savedElsewhere(), idle("succeeded")])).toBeUndefined()
  expect(recovery([refused, idle("succeeded")])).toBeUndefined()

  // A turn that broke off right after it says that the step was not done, not that nobody knows.
  const stopped = recovery([refused, idle("failed")])
  expect(stopped).toMatchObject({ failure: { operationId: "taken", step: { outcome: "not_applied" } } })
  expect(needsCheck(stopped!.failure, { kind: "idle" })).toBe(false)
})

// Owner decision: such saves and copies keep their cards, whatever was saved after them.
test.each([
  { kept: "a save with an unknown outcome", failure: refusedSave({ ...unknownWriteStep }, { ...taken, status: "AMBIGUOUS" }, "AMBIGUOUS") },
  { kept: "a save whose window was not released", failure: refusedSave({ ...unknownWriteStep }, { ...taken, cleanup_complete: false }) },
  { kept: "a save refused for another reason", failure: refusedSave(unapplied.step, { ...taken, output: {} }) },
  { kept: "a failed copy", failure: copyError("copy", 1) },
])("$kept keeps its card after a turn that saved elsewhere", ({ failure }) => {
  expect(recovery([failure, savedElsewhere(), idle("succeeded")])).toMatchObject({ failure: { messageID: failure.id } })
})
