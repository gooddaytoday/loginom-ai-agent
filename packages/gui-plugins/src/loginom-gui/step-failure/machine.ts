import {
  attemptsIn,
  facts,
  failedRead,
  interruptedWriteWithContents,
  isPoll,
  isRead,
  receiptPending,
  sameStep,
  succeeded,
  unresolvedWrite,
  type Attempt as StepAttempt,
  type Failure as StepFailure,
  type OriginCall as StepOrigin,
  type WriteFailure as StepWriteFailure,
} from "@loginom-ai-agent/loginom-agent/step-attempts"
import { AcceptedFileConflict, AcceptedWriteCall, type Step } from "@loginom-ai-agent/loginom-host/step-state"
import type { SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"
import type { SessionMessage } from "@opencode/schema/session-message"
import { Option, Schema } from "effect"

type WriteFailure = StepWriteFailure & { reaccept?: string }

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
  | Pick<Extract<SessionMessageInfo, { type: "idle" }>, "type" | "id" | "interruption">

export type RetryOrigin = { callID: string; messageID?: string; before: number }

type History = {
  current?: Recovery
  confirmed: ReadonlySet<string>
  attempted: ReadonlySet<string>
  writes: readonly WriteFailure[]
  missing: readonly RetryOrigin[]
}

const retrySource = Schema.decodeUnknownOption(Schema.NonEmptyString)

const acceptedCalls = Schema.decodeUnknownOption(Schema.Array(AcceptedWriteCall))

const fileConflict = Schema.decodeUnknownOption(AcceptedFileConflict)

export function matchesAcceptedCall(call: typeof AcceptedWriteCall.Type, failure: Failure) {
  return call.callID === failure.id && call.messageID === failure.messageID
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
  }
}

function recordWrite(writes: Map<string, WriteFailure>, attempt: Attempt, failure?: WriteFailure) {
  if (failure) {
    if (failure.reaccept) {
      for (const [operationId, previous] of writes) {
        if (previous.reaccept === failure.reaccept) writes.delete(operationId)
      }
    }

    writes.delete(failure.operationId)
    writes.set(failure.operationId, failure)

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

    recordWrite(writes, attempt, write)
  }

  const readFailure: Failure | undefined = read && {
    id: read.call.id,
    messageID: read.messageID,
    tool: read.call.name,
    kind: "read",
  }

  if (read && readFailure) sources.set(readFailure.id, { ...read, failure: readFailure })

  const failure = write ?? readFailure
  const current = failure ? { failure } : undefined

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
    if (original?.failure.kind === "write") writes.delete(original.failure.operationId)

    return { confirmed: result.id, current }
  }

  if (failure?.kind === "write" || (read && !sameStep(origin, read))) return { current }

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
): History {
  const confirmed = new Set<string>()
  const attempted = new Set<string>()
  const writes = new Map<string, WriteFailure>()
  const missing: RetryOrigin[] = []
  const sources = new Map<string, Source>()
  const roots = new Map<string, OriginCall>()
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

    const turn = recoverTurn(user, transcript.slice(start, index), sources, writes, roots, older)

    if (turn.confirmed) confirmed.add(turn.confirmed)

    if (turn.missing) missing.push(turn.missing)

    const accepted = Option.getOrUndefined(acceptedCalls(message.metadata?.loginomAcceptedCalls))

    if (accepted?.length) {
      for (const [operationId, failure] of writes) {
        if (failure.contents && accepted.some((call) => matchesAcceptedCall(call, failure)))
          writes.delete(operationId)
      }
    }

    user = message
    start = index + 1
  }

  const latest = recoverTurn(user, transcript.slice(start), sources, writes, roots, older, true)

  if (latest.confirmed) confirmed.add(latest.confirmed)

  if (latest.missing) missing.push(latest.missing)

  return { current: latest.current, confirmed, attempted, writes: [...writes.values()], missing }
}

export function currentRecovery(history: History, state: (failure: Failure) => State): Recovery | undefined {
  const unresolved = history.writes.findLast((failure) => {
    const check = checkedOperation(failure, state(failure))

    return (
      check?.kind !== "applied" &&
      check?.kind !== "not_applied" &&
      check?.kind !== "released" &&
      check?.kind !== "resolved_by_user" &&
      check?.kind !== "missing" &&
      failure.step?.outcome !== "not_applied"
    )
  })

  if (!unresolved) {
    if (
      history.current &&
      checkedOperation(history.current.failure, state(history.current.failure))?.kind !== "missing"
    )
      return history.current

    const failed = history.writes.findLast((failure) => {
      if (history.attempted.has(failure.id)) return false

      const check = checkedOperation(failure, state(failure))

      if (check?.kind === "resolved_by_user") return !failure.reaccept && !!check.acceptWriteID

      return check?.kind !== "applied" && (check?.kind === "not_applied" || failure.step?.outcome === "not_applied")
    })

    return failed ? { failure: failed } : undefined
  }

  const current = history.current

  if (current?.failure.kind === "write" && current.failure.operationId === unresolved.operationId) return current

  return { failure: unresolved }
}

export type Check = { operationId: string } & (
  | { kind: "applied" | "released" | "missing"; step?: typeof Step.Type }
  | { kind: "unknown" | "resolved_by_user"; step?: typeof Step.Type; acceptWriteID?: string }
  | { kind: "not_applied"; retryAvailable: boolean; step?: typeof Step.Type }
)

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
