import { LoginomMetadata } from "@loginom-ai-agent/loginom-agent/loginom-metadata"
import { StepOperationId, type Step } from "@loginom-ai-agent/loginom-host/step-state"
import type { JsonValue, SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"
import type { SessionMessage } from "@opencode/schema/session-message"
import { Option, Predicate, Schema } from "effect"

type Write = { kind: "write"; operationId: string; step?: typeof Step.Type }

export type Failure = { id: string; tool: string } & ({ kind: "read" } | Write)

export type Retry = { id: string; status: "pending" | "failed" }

type Recovery = { failure: Failure; retry?: Retry }

type TurnRecovery = { current?: Recovery; confirmed?: string }

type Attempt = { call: SessionMessageAssistantTool; result: SessionMessageAssistantTool }

type Source = { call: SessionMessageAssistantTool; failure: Failure }

const metadata = Schema.decodeUnknownOption(LoginomMetadata)

const retrySource = Schema.decodeUnknownOption(Schema.NonEmptyString)

const operationId = Schema.decodeUnknownOption(StepOperationId)

function facts(tool: SessionMessageAssistantTool) {
  if (tool.state.status === "streaming") return

  return Option.getOrUndefined(metadata(tool.state.metadata?.loginom))
}

function isRead(tool: SessionMessageAssistantTool) {
  if (tool.state.status === "streaming") return false

  if (tool.name === "loginom_dock_node_read") return tool.state.input.execution !== "execute"

  return (
    facts(tool)?.kind === "read" ||
    tool.name === "loginom_dock_workspace_observe" ||
    tool.name === "loginom_dock_action_describe"
  )
}

function stepInput(input: Record<string, JsonValue>, tool: string, nodeKnown: boolean) {
  const target = Predicate.isObject(input.target) ? input.target : undefined
  const ref = Predicate.isObject(target?.ref) ? target.ref : undefined
  const workflow = Predicate.isObject(input.workflow_ref) ? input.workflow_ref : undefined
  const parameters = Predicate.isObject(input.parameters) ? input.parameters : undefined
  const read = Predicate.isObject(input.read) ? input.read : undefined

  return JSON.stringify([
    input.document_id ?? ref?.document_id,
    input.workflow_id ?? workflow?.workflow_id ?? ref?.workflow_id,
    input.node_id ?? ref?.node_id ?? target?.label,
    target?.kind,
    target?.type,
    input.finish ?? input.execution ?? input.phase,
    input.action_key ?? input.kind,
    input.mode,
    nodeKnown ? undefined : input.source_operation_id,
    input.package_path ?? parameters?.path,
    read?.ports,
    read?.variable_ports,
    tool === "loginom_dock_workspace_observe" ? (input.scope ?? "all") : undefined,
    input.root_ref,
    input.cursor,
    input.storage_name,
    input.action_keys,
    input.node_types,
    input.modes,
  ])
}

function sameStep(original: SessionMessageAssistantTool, candidate: SessionMessageAssistantTool) {
  if (
    original.name !== candidate.name ||
    original.state.status === "streaming" ||
    candidate.state.status === "streaming"
  )
    return false

  const before = facts(original)
  const after = facts(candidate)
  const input = original.state.input
  const requestedPhase = input.finish ?? input.execution ?? input.phase

  if (before?.node && after?.node && before.node.guid !== after.node.guid) return false

  if (before?.kind && after?.kind && before.kind !== after.kind) return false

  if (requestedPhase === undefined && before?.phase && after?.phase && before.phase !== after.phase) return false

  const nodeKnown = !!(before?.node && after?.node)

  return stepInput(input, original.name, nodeKnown) === stepInput(candidate.state.input, candidate.name, nodeKnown)
}

function isPoll(tool: SessionMessageAssistantTool) {
  return (
    tool.name === "loginom_dock_node_wait" ||
    tool.name === "loginom_dock_node_status" ||
    tool.name === "loginom_dock_operation_inspect"
  )
}

function attemptsIn(messages: readonly SessionMessageInfo[]) {
  const attempts: Attempt[] = []
  const byOperation = new Map<string, Attempt>()

  for (const message of messages) {
    if (message.type !== "assistant") continue

    for (const part of message.content) {
      if (part.type !== "tool" || !part.name.startsWith("loginom_")) continue

      const value = facts(part)

      if (isPoll(part)) {
        if (value?.state !== "settled") continue

        const attempt = byOperation.get(value.operationId)

        if (attempt) {
          const node = facts(attempt.call)?.node

          if (!node || !value.node || node.guid === value.node.guid) attempt.result = part
        } else if (writeFailure({ call: part, result: part })) {
          attempts.push({ call: part, result: part })
        }
      } else {
        const attempt = { call: part, result: part }
        attempts.push(attempt)

        if (value) byOperation.set(value.operationId, attempt)
      }
    }
  }

  return attempts
}

function writeFailure(attempt: Attempt): Failure | undefined {
  const value = facts(attempt.result)

  if (value?.state !== "settled") return

  const id = Option.getOrUndefined(operationId(value.operationId))

  if (!id) return

  if (
    value.step?.outcome === "check_required" ||
    value.step?.outcome === "not_applied" ||
    (!isRead(attempt.call) && value.status === "AMBIGUOUS")
  ) {
    return {
      id: attempt.call.id,
      tool: attempt.call.name,
      kind: "write",
      operationId: id,
      step: value.step,
    }
  }
}

function receiptPending(result: SessionMessageAssistantTool) {
  return (
    facts(result)?.state === "running" ||
    result.state.status === "running" ||
    result.state.status === "streaming" ||
    (result.state.status === "completed" && result.state.metadata?.loginomPending === true)
  )
}

function failedRead(attempt: Attempt) {
  if (!isRead(attempt.call) || isPoll(attempt.call) || receiptPending(attempt.result) || writeFailure(attempt))
    return false

  const value = facts(attempt.result)

  return value?.status ? value.status === "FAILED" : attempt.result.state.status === "error"
}

function failureOf(attempt: Attempt, previous?: Attempt): Failure | undefined {
  const write = writeFailure(attempt)

  if (write) return write

  if (!previous || !failedRead(previous) || !failedRead(attempt) || !sameStep(previous.call, attempt.call)) return

  const current = facts(attempt.result)
  const prior = facts(previous.result)

  if (current && prior?.operationId === current.operationId && prior.attempt === current.attempt) return

  return { id: attempt.call.id, tool: attempt.call.name, kind: "read" }
}

function succeeded(result: SessionMessageAssistantTool) {
  if (result.state.status !== "completed" || receiptPending(result)) return false

  const value = facts(result)

  return (
    value?.state === "settled" &&
    (value.status === undefined || value.status === "SUCCEEDED") &&
    (value.step ? value.step.outcome === "completed" : value.status === "SUCCEEDED")
  )
}

function recoverTurn(
  user: Extract<SessionMessageInfo, { type: "user" }> | undefined,
  turn: readonly SessionMessageInfo[],
  sources: Map<string, Source>,
): TurnRecovery {
  const source = Option.getOrUndefined(retrySource(user?.metadata?.loginomRetry))
  const original = source && sources.get(source)
  const attempts = attemptsIn(turn)
  let failure: Failure | undefined
  let previous: Attempt | undefined

  for (const attempt of attempts) {
    failure = failureOf(attempt, previous)

    if (failure) sources.set(failure.id, { failure, call: attempt.call })
    previous = attempt
  }

  const current = failure ? { failure } : undefined

  if (!user || !original) return { current }

  const result = attempts.findLast((attempt) => sameStep(original.call, attempt.call))?.result

  if (result && succeeded(result))
    return { confirmed: result.id, current: failure?.kind === "write" ? current : undefined }

  if (failure?.kind === "write") return { current }

  const finished = turn.some(
    (message) =>
      message.type === "idle" ||
      (message.type === "assistant" && message.time.completed !== undefined && message.finish !== "tool-calls"),
  )

  return {
    current: {
      failure: original.failure,
      retry: { id: user.id, status: finished && !(result && receiptPending(result)) ? "failed" : "pending" },
    },
  }
}

export function recoveryHistory(messages: readonly SessionMessageInfo[]) {
  const confirmed = new Set<string>()

  if (
    !messages.some((message) => message.type === "user" && Option.isSome(retrySource(message.metadata?.loginomRetry)))
  )
    return { current: currentRecovery(messages), confirmed }

  const sources = new Map<string, Source>()
  let start = 0
  let user: Extract<SessionMessageInfo, { type: "user" }> | undefined

  for (const [index, message] of messages.entries()) {
    if (message.type !== "user") continue

    const turn = recoverTurn(user, messages.slice(start, index), sources)

    if (turn.confirmed) confirmed.add(turn.confirmed)
    user = message
    start = index + 1
  }

  const latest = recoverTurn(user, messages.slice(start), sources)

  if (latest.confirmed) confirmed.add(latest.confirmed)

  return { current: latest.current, confirmed }
}

export function currentRecovery(messages: readonly SessionMessageInfo[]): Recovery | undefined {
  const lastUser = messages.findLastIndex((message) => message.type === "user")
  const user = messages[lastUser]

  if (user?.type === "user" && Option.isSome(retrySource(user.metadata?.loginomRetry)))
    return recoveryHistory(messages).current

  return recoverTurn(undefined, messages.slice(lastUser + 1), new Map()).current
}

export type Check = { operationId: string } & (
  | { kind: "applied" | "unknown"; step?: typeof Step.Type }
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

  if (retry?.status === "failed") return false

  const check = checkedOperation(failure, state)

  if (check) return check.kind === "not_applied" && check.retryAvailable

  return failure.step?.outcome === "not_applied" && failure.step.retryAvailable
}

export function needsCheck(failure: Failure, state: State, retry?: Retry) {
  return failure.kind === "write" && retry?.status !== "failed" && !canRetry(failure, state, retry)
}
