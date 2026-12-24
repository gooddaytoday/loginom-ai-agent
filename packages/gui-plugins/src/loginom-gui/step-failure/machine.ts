import {
  attemptsIn,
  facts,
  failedRead,
  interruptedWriteWithContents,
  isPoll,
  isRead,
  settlement,
  receiptPending,
  sameStep,
  succeeded,
  unresolvedWrite,
  type Attempt as StepAttempt,
  type Failure as StepFailure,
  type OriginCall as StepOrigin,
  type WriteFailure as StepWriteFailure,
} from "@loginom-ai-agent/loginom-agent/step-attempts"
import {
  AcceptedFileConflict,
  type BlockingWrite,
  type ConfirmedWriteAcceptance,
  type Step,
  type WriteOutcomeResult,
} from "@loginom-ai-agent/loginom-host/step-state"
import type { SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"
import type { SessionMessage } from "@opencode/schema/session-message"
import { Option, Schema } from "effect"

type WriteFailure = StepWriteFailure & ({ reaccept?: undefined } | { reaccept: string; conflictAt: number })

export type Failure = Extract<StepFailure, { kind: "read" }> | WriteFailure

export type Retry = { id: string; status: "pending" | "failed" }

type Recovery = { failure: Failure; retry?: Retry }

type TurnRecovery = { current?: Recovery; confirmed?: string; missing?: RetryOrigin }

export type OriginCall = StepOrigin<SessionMessageAssistantTool>

type Attempt = StepAttempt<SessionMessageAssistantTool>

type Source = OriginCall & { failure: Failure }

type RecoveryUser = Pick<Extract<SessionMessageInfo, { type: "user" }>, "type" | "id" | "time" | "metadata">

export type RecoveryMessage =
  | RecoveryUser
  | Pick<Extract<SessionMessageInfo, { type: "assistant" }>, "type" | "id" | "content" | "time" | "finish">
  | Pick<Extract<SessionMessageInfo, { type: "idle" }>, "type" | "id" | "interruption" | "outcome">

export type RetryOrigin = { callID: string; messageID?: string; before: number }

type History = {
  current?: Recovery
  confirmed: ReadonlySet<string>
  attempted: ReadonlySet<string>
  writes: readonly WriteFailure[]
  missing: readonly RetryOrigin[]
  /** The messages after the last prompt: the run that is in progress while the agent works. */
  latest: ReadonlySet<string>
}

const retrySource = Schema.decodeUnknownOption(Schema.NonEmptyString)

const fileConflict = Schema.decodeUnknownOption(AcceptedFileConflict)

export function failureKey(failure: Failure) {
  return JSON.stringify([failure.kind, failure.messageID, failure.id, failure.kind === "write" && failure.operationId])
}

function conflictFailure({ result, messageID }: Attempt): WriteFailure | undefined {
  if (result.state.status !== "error" || result.state.metadata?.loginomHostError !== "LOGINOM_ACCEPTED_FILE_CHANGED")
    return

  const conflict = Option.getOrUndefined(fileConflict(result.state.metadata.loginomFileConflict))

  if (!conflict) return

  return {
    kind: "write",
    id: result.id,
    messageID,
    tool: result.name,
    operationId: result.id,
    contents: conflict.contents,
    reaccept: conflict.writeID,
    conflictAt: result.time.completed ?? result.time.created,
  }
}

function recordWrite(
  writes: Map<string, WriteFailure>,
  attempt: Attempt,
  confirmations: readonly (typeof ConfirmedWriteAcceptance.Type)[],
  failure?: WriteFailure,
) {
  // Before the journal recorded reacceptance call IDs, a later Save proved which accepted revision it used.
  for (const confirmation of confirmations) {
    if ("otherSession" in confirmation ||
      confirmation.messageID !== attempt.messageID || confirmation.callID !== attempt.call.id) continue

    for (const [key, previous] of writes) {
      if (previous.reaccept === confirmation.writeID && previous.conflictAt <= confirmation.acceptedAt)
        writes.delete(key)
    }
  }

  if (failure) {
    if (failure.reaccept) {
      for (const [operationId, previous] of writes) {
        if (previous.reaccept === failure.reaccept) writes.delete(operationId)
      }
    }

    const key = failure.reaccept ? failureKey(failure) : failure.operationId
    writes.delete(key)
    writes.set(key, failure)

    return
  }

  const value = facts(attempt.result)

  if (value?.state !== "settled" ||
    !(succeeded(attempt.result) || value.status === "NOT_APPLIED" || value.step?.outcome === "released")) return

  const unknown = writes.get(value.operationId)

  if (unknown && (isPoll(attempt.result.name) || (unknown.tool === attempt.call.name && !isRead(attempt.call))))
    writes.delete(value.operationId)
}

function recoverTurn(
  user: RecoveryUser | undefined,
  turn: readonly (SessionMessageInfo | RecoveryMessage)[],
  sources: Map<string, Source>,
  writes: Map<string, WriteFailure>,
  roots: Map<string, OriginCall>,
  older: ReadonlyMap<string, OriginCall> | undefined,
  confirmations: readonly (typeof ConfirmedWriteAcceptance.Type)[],
  nodes: Map<string, string>,
  latest = false,
): TurnRecovery {
  const source = Option.getOrUndefined(retrySource(user?.metadata?.loginomRetry))
  const original = source ? sources.get(source) : undefined
  const { attempts, read } = attemptsIn<SessionMessageAssistantTool>(turn, roots)
  let write: WriteFailure | undefined
  const restarted = turn.some((message) => message.type === "idle" && message.interruption?.reason === "restart")

  for (const attempt of attempts) {
    write = conflictFailure(attempt) ?? unresolvedWrite(attempt) ?? (restarted ? interruptedWriteWithContents(attempt) : undefined)

    if (write) sources.set(write.id, { failure: write, messageID: attempt.messageID, call: attempt.call })

    recordWrite(writes, attempt, confirmations, write)

    // Which node each failed step worked on, to see a later apply set it up after all.
    const node = facts(attempt.result)?.node?.guid ?? facts(attempt.call)?.node?.guid
    if (write && node) nodes.set(write.operationId, node)

    // A completed recovery, or a later success on the same node, is proof that the step is behind. A failed save or
    // copy keeps its own card: its file is checked, not its node.
    const settled = settlement(attempt.result)
    if (settled)
      for (const [key, failure] of writes) {
        if (failure.contents || failure.reaccept) continue

        if (failure.operationId === settled.operation || (settled.node && nodes.get(failure.operationId) === settled.node))
          writes.delete(key)
      }

    // Owner decision step-check-closed-by-save: a later verified save of the chat's working copy supersedes earlier
    // steps whose package effect stayed unconfirmed. «Изменения пакета» shows what the copy holds. Failed saves and
    // copies keep their own cards.
    const input = attempt.call.state.status === "streaming" ? undefined : attempt.call.state.input
    if (
      attempt.call.name === "loginom_dock_action_run" &&
      (input?.action_key === "package.save_checkpoint" || input?.action_key === "package.save_as") &&
      succeeded(attempt.result)
    )
      for (const [key, failure] of writes) if (!failure.contents) writes.delete(key)

    // A later step that succeeded shows that the agent looked at the package and went past an earlier step, whether it
    // changed nothing or its outcome stayed unknown (owner decision look-and-continue, 2026-12-23).
    // A look at another operation is no such step.
    if (succeeded(attempt.result) && !isRead(attempt.call) && !isPoll(attempt.call.name))
      for (const [key, failure] of writes) if (!failure.contents && !failure.reaccept) writes.delete(key)
  }

  // A run that ended well got past what changed nothing and past what it could not read: its answer says what was
  // left undone. A write with an unknown effect stays until it is checked.
  const passed = turn.some((message) => message.type === "idle" && message.outcome === "succeeded")

  if (passed)
    for (const [key, failure] of writes) if (failure.step?.outcome === "not_applied" && !failure.contents) writes.delete(key)

  const readFailure: Failure | undefined = read && {
    id: read.call.id,
    messageID: read.messageID,
    tool: read.call.name,
    kind: "read",
  }

  if (read && readFailure) sources.set(readFailure.id, { ...read, failure: readFailure })

  const failure = write ?? readFailure
  const behind = passed && (!write || (write.step?.outcome === "not_applied" && !write.contents))
  const current = failure && !behind ? { failure } : undefined

  if (!user || !source) return { current }

  const origin = original ?? older?.get(source)

  if (!origin) {
    if (!latest && !attempts.some((attempt) => succeeded(attempt.result))) return { current }

    const messageID = Option.getOrUndefined(retrySource(user.metadata?.loginomRetryMessage))

    return { current, missing: { callID: source, messageID, before: user.time.created } }
  }

  const matched = attempts.findLast((attempt) => sameStep(origin, attempt))
  const result = matched?.result

  if (result && succeeded(result)) {
    if (original?.failure.kind === "write") writes.delete(original.failure.reaccept ? failureKey(original.failure) : original.failure.operationId)

    return { confirmed: result.id, current }
  }

  if (passed || failure?.kind === "write" || (read && !sameStep(origin, read))) return { current }

  const restored = matched && failedRead(matched) && isRead(origin.call) && !isPoll(origin.call.name)

  const failed: Failure | undefined =
    original?.failure ??
    (restored
      ? {
          kind: "read",
          id: origin.call.id,
          messageID: origin.messageID,
          tool: origin.call.name,
        }
      : undefined)

  if (!failed) return { current }

  const finished = turn.some(
    (message) =>
      message.type === "idle" ||
      (message.type === "assistant" && message.time.completed !== undefined && message.finish !== "tool-calls"),
  )

  return {
    current: {
      failure: failed,
      retry: { id: user.id, status: finished && !(result && receiptPending(result)) ? "failed" : "pending" },
    },
  }
}

export function recoveryHistory(
  messages: readonly SessionMessageInfo[],
  older?: ReadonlyMap<string, OriginCall>,
  preceding: readonly RecoveryMessage[] = [],
  accepted: (failure: WriteFailure) => boolean = () => false,
  confirmations: readonly (typeof ConfirmedWriteAcceptance.Type)[] = [],
): History {
  const confirmed = new Set<string>()
  const attempted = new Set<string>()
  const writes = new Map<string, WriteFailure>()
  const missing: RetryOrigin[] = []
  const sources = new Map<string, Source>()
  const roots = new Map<string, OriginCall>()
  const nodes = new Map<string, string>()
  let start = 0
  let user: RecoveryUser | undefined

  let transcript: readonly (SessionMessageInfo | RecoveryMessage)[] = messages

  if (messages.length && preceding.length) {
    const ids = new Set(messages.map((message) => message.id))
    const boundary = preceding.findIndex((message) => ids.has(message.id))
    const prior = boundary < 0 ? preceding : preceding.slice(0, boundary)
    transcript = [...prior, ...messages]
  }

  for (const [index, message] of transcript.entries()) {
    if (message.type !== "user") continue

    const source = Option.getOrUndefined(retrySource(message.metadata?.loginomRetry))

    if (source) attempted.add(source)

    const turn = recoverTurn(user, transcript.slice(start, index), sources, writes, roots, older, confirmations, nodes)

    if (turn.confirmed) confirmed.add(turn.confirmed)

    if (turn.missing) missing.push(turn.missing)

    for (const [key, failure] of writes) {
      if (failure.contents && accepted(failure)) writes.delete(key)
    }

    user = message
    start = index + 1
  }

  const latest = recoverTurn(user, transcript.slice(start), sources, writes, roots, older, confirmations, nodes, true)

  if (latest.confirmed) confirmed.add(latest.confirmed)

  if (latest.missing) missing.push(latest.missing)

  const closedElsewhere = (failure: Failure) =>
    failure.kind === "write" && failure.reaccept !== undefined && confirmations.some((proof) =>
      "otherSession" in proof && proof.writeID === failure.reaccept && failure.conflictAt <= proof.acceptedAt)

  return {
    current: latest.current && !closedElsewhere(latest.current.failure) ? latest.current : undefined,
    confirmed,
    attempted,
    writes: [...writes.values()].filter((failure) => !closedElsewhere(failure)),
    missing,
    latest: new Set(transcript.slice(start).map((message) => message.id)),
  }
}

/**
 * Whether a card stays shown while the agent works. Its actions are disabled meanwhile and the agent may still get past
 * the failure, so a card from the run in progress waits for the run's end; a card from a finished run and a retry stay.
 */
export function shownWhileBusy(history: Pick<History, "latest">, recovery: Recovery, state: State = { kind: "idle" }) {
  return !!recovery.retry || pending(state, recovery.retry) ||
    (recovery.failure.kind === "write" && !history.latest.has(recovery.failure.messageID))
}

export function currentRecovery(history: History, state: (failure: Failure) => State): Recovery | undefined {
  const unresolved = history.writes.findLast((failure) => {
    const check = checkedOperation(failure, state(failure))

    return (
      check?.kind !== "applied" &&
      check?.kind !== "not_applied" &&
      check?.kind !== "released" &&
      check?.kind !== "resolved_by_user" &&
      !gone(failure, check) &&
      failure.step?.outcome !== "not_applied"
    )
  })

  if (!unresolved) {
    const latest = history.current

    if (latest && !gone(latest.failure, checkedOperation(latest.failure, state(latest.failure)))) return latest

    const failed = history.writes.findLast((failure) => {
      if (history.attempted.has(failure.id)) return false

      const check = checkedOperation(failure, state(failure))

      if (check?.kind === "resolved_by_user") return !failure.reaccept && !!check.acceptWriteID

      return check?.kind !== "applied" && (check?.kind === "not_applied" || failure.step?.outcome === "not_applied")
    })

    return failed ? { failure: failed } : undefined
  }

  const current = history.current

  if (current && failureKey(current.failure) === failureKey(unresolved)) return current

  return { failure: unresolved }
}

/** A write the user can clear by hand: its packages to check and its start. */
export type Clearable = typeof BlockingWrite.Type & { foreign: boolean }

export type Check = { operationId: string } & (
  | { kind: "applied" | "released"; step?: typeof Step.Type }
  // The call left no write of its own; unknown writes of other conversations can block it.
  | { kind: "missing"; step?: typeof Step.Type; blockedBy?: readonly (typeof BlockingWrite.Type)[] }
  | {
      kind: "unknown" | "resolved_by_user"
      step?: typeof Step.Type
      acceptWriteID?: string
      clear?: typeof BlockingWrite.Type
      clearedByUser?: true
    }
  | { kind: "not_applied"; retryAvailable: boolean; step?: typeof Step.Type }
)

/**
 * Unknown writes of other conversations that blocked this call. Only a call the Host refused reports an unknown step;
 * a call interrupted before it left a write was not blocked.
 */
function blockers(failure: Failure, check: Check | undefined) {
  return check?.kind === "missing" && failure.kind === "write" && failure.step?.outcome === "check_required"
    ? check.blockedBy ?? []
    : []
}

export function blockedBy(failure: Failure, state: State) {
  return blockers(failure, checkedOperation(failure, state))
}

/** A call that left no write and that nothing blocks has nothing to check. */
function gone(failure: Failure, check: Check | undefined) {
  return check?.kind === "missing" && !blockers(failure, check).length
}

export function checkResult(value: typeof WriteOutcomeResult.Type, operationId: string, byCall: boolean): Check {
  const { status, step, writeID } = value

  if (byCall && !writeID)
    return { kind: "missing", operationId, ...(value.blockedBy?.length ? { blockedBy: value.blockedBy } : {}) }

  if (status === "not_applied")
    return { kind: status, operationId, step, retryAvailable: step?.outcome === "not_applied" && step.retryAvailable }

  if (status === "applied" || status === "released") return { kind: status, operationId, step }

  const { packages, startedAt } = value

  return {
    kind: status,
    operationId,
    step,
    acceptWriteID: value.acceptAvailable ? writeID : undefined,
    ...(status === "unknown" && writeID !== undefined && packages !== undefined && startedAt !== undefined
      ? { clear: { writeID, packages, startedAt } }
      : {}),
    ...(status === "resolved_by_user" && value.clearedByUser ? { clearedByUser: true as const } : {}),
  }
}

/** The write this card clears after the user checked the package by hand: its own, or one that blocks the call. */
export function clearable(failure: Failure, state: State): Clearable | undefined {
  const check = checkedOperation(failure, state)

  if (check?.kind === "unknown" && check.clear) return { ...check.clear, foreign: false }

  const [blocker] = blockers(failure, check)

  if (blocker) return { ...blocker, foreign: true }
}

export function clearResult(
  previous: Check,
  operationId: string,
  target: Clearable,
  value?: typeof WriteOutcomeResult.Type,
): { cleared: boolean; check: Check } {
  if (value?.writeID === target.writeID && value.status === "resolved_by_user" && value.clearedByUser)
    return { cleared: true, check: { kind: "resolved_by_user", operationId, step: value.step, clearedByUser: true } }

  // A refusal for the conversation's own write shows where it stands now, for example settled by a check meanwhile.
  if (value && !target.foreign && value.writeID === target.writeID)
    return { cleared: false, check: checkResult(value, operationId, false) }

  return { cleared: false, check: previous }
}

type Request = { requestID: SessionMessage.ID }

export type State = (
  | { kind: "idle" | "checking" }
  | ({ kind: "retrying" | "retry-send-failed" | "submitted" } & Request)
) & { check?: Check }

export type Event =
  | { type: "check" | "detach" }
  | { type: "checked"; result: Check }
  | ({ type: "retry" } & Request)
  | ({ type: "retried"; ok: boolean } & Request)

export function transition(state: State, event: Event): State {
  switch (event.type) {
    case "detach":
      if (state.kind === "checking") return { kind: "idle", check: state.check }

      if (state.kind === "retrying")
        return { kind: "retry-send-failed", requestID: state.requestID, check: state.check }

      return state
    case "check":
      return state.kind === "checking" || state.kind === "retrying" ? state : { kind: "checking", check: state.check }
    case "checked":
      return state.kind === "checking" ? { kind: "idle", check: event.result } : state
    case "retry":
      return state.kind === "checking" || state.kind === "retrying"
        ? state
        : { kind: "retrying", requestID: event.requestID, check: state.check }
    case "retried":
      if (state.kind !== "retrying" || state.requestID !== event.requestID) return state

      return event.ok
        ? { kind: "submitted", requestID: event.requestID, check: state.check }
        : { kind: "retry-send-failed", requestID: event.requestID, check: state.check }
  }
}

export function pending(state: State, retry?: Retry) {
  return (
    state.kind === "retrying" ||
    retry?.status === "pending" ||
    (state.kind === "submitted" && retry?.id !== state.requestID)
  )
}

export function checkedOperation(failure: Failure, state: State) {
  if (failure.kind === "write" && state.check?.operationId === failure.operationId) return state.check
}

export function canRetry(failure: Failure, state: State, retry?: Retry) {
  if (state.kind === "checking" || pending(state, retry)) return false

  if (failure.kind === "read") return true

  if (retry?.status === "failed" || isPoll(failure.tool)) return false

  const check = checkedOperation(failure, state)

  if (check && check.kind !== "unknown") return check.kind === "not_applied" && check.retryAvailable

  return failure.step?.outcome === "not_applied" && failure.step.retryAvailable
}

export function needsCheck(failure: Failure, state: State, retry?: Retry) {
  const check = checkedOperation(failure, state)?.kind

  return (
    failure.kind === "write" &&
    !failure.reaccept &&
    check !== "released" &&
    check !== "resolved_by_user" &&
    retry?.status !== "failed" &&
    !canRetry(failure, state, retry)
  )
}
