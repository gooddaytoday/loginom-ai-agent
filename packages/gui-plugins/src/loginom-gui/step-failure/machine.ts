import { LoginomMetadata } from "@loginom-ai-agent/loginom-agent/loginom-metadata"
import { StepOperationId, type Step } from "@loginom-ai-agent/loginom-host/step-state"
import type { JsonValue, SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"
import type { SessionMessage } from "@opencode/schema/session-message"
import { Option, Predicate, Schema } from "effect"

type Write = { kind: "write"; operationId: string; step?: typeof Step.Type }

type Identity = { id: string; messageID: string; tool: string }

type WriteFailure = Identity & Write

export type Failure = Identity & ({ kind: "read" } | Write)

export type Retry = { id: string; status: "pending" | "failed" }

type Recovery = { failure: Failure; retry?: Retry }

type TurnRecovery = { current?: Recovery; confirmed?: string; missing?: RetryOrigin }

export type OriginCall = { messageID: string; call: SessionMessageAssistantTool }

type Attempt = OriginCall & { result: SessionMessageAssistantTool }

type Source = OriginCall & { failure: Failure }

type RecoveryUser = Pick<Extract<SessionMessageInfo, { type: "user" }>, "type" | "id" | "time" | "metadata">

export type RecoveryMessage =
  | RecoveryUser
  | Pick<Extract<SessionMessageInfo, { type: "assistant" }>, "type" | "id" | "content" | "time" | "finish">
  | Pick<Extract<SessionMessageInfo, { type: "idle" }>, "type" | "id">

export type RetryOrigin = { callID: string; messageID?: string; before: number }

type History = {
  current?: Recovery
  confirmed: ReadonlySet<string>
  attempted: ReadonlySet<string>
  writes: readonly WriteFailure[]
  missing: readonly RetryOrigin[]
}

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

function requestedPhase(input: Record<string, JsonValue>, tool: string) {
  return input.finish ?? input.execution ?? (tool === "loginom_dock_node_read" ? "existing" : input.phase)
}

function stepInput(input: Record<string, JsonValue>, tool: string, nodeKnown: boolean) {
  const target = Predicate.isObject(input.target) ? input.target : undefined
  const ref = Predicate.isObject(target?.ref) ? target.ref : undefined
  const workflow = Predicate.isObject(input.workflow_ref) ? input.workflow_ref : undefined
  const parameters = Predicate.isObject(input.parameters) ? input.parameters : undefined
  const read = Predicate.isObject(input.read) ? input.read : undefined

  return JSON.stringify(
    [
      input.document_id ?? ref?.document_id,
      input.workflow_id ?? workflow?.workflow_id ?? ref?.workflow_id,
      input.node_id ?? ref?.node_id ?? target?.label,
      target?.kind,
      target?.type,
      target?.position,
      requestedPhase(input, tool),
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
      input.parameters,
      input.inputs,
      input.variable_inputs,
      input.mappings,
      input.bindings,
    ],
    (_, value: JsonValue | undefined) =>
      Predicate.isObject(value) && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, value[key]]),
          )
        : value,
  )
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

  if (before?.node && after?.node && before.node.guid !== after.node.guid) return false

  if (before?.kind && after?.kind && before.kind !== after.kind) return false

  if (
    requestedPhase(input, original.name) === undefined &&
    before?.phase &&
    after?.phase &&
    before.phase !== after.phase
  )
    return false

  const nodeKnown = !!(before?.node && after?.node)

  return stepInput(input, original.name, nodeKnown) === stepInput(candidate.state.input, candidate.name, nodeKnown)
}

function isPoll(name: string) {
  return (
    name === "loginom_dock_node_wait" ||
    name === "loginom_dock_node_status" ||
    name === "loginom_dock_operation_inspect"
  )
}

function attemptsIn(messages: readonly (SessionMessageInfo | RecoveryMessage)[], roots: Map<string, OriginCall>) {
  const attempts: Attempt[] = []
  const byOperation = new Map<string, Attempt>()

  for (const message of messages) {
    if (message.type !== "assistant") continue

    for (const part of message.content) {
      if (part.type !== "tool" || !part.name.startsWith("loginom_")) continue

      const value = facts(part)
      const current = { messageID: message.id, call: part, result: part }

      if (isPoll(part.name)) {
        if (value?.state !== "settled") continue

        const attempt = byOperation.get(value.operationId)
        const origin = attempt ?? roots.get(value.operationId)
        const node = origin && facts(origin.call)?.node

        if (node && value.node && node.guid !== value.node.guid) continue

        if (attempt) attempt.result = part
        else if (origin && !isRead(origin.call)) attempts.push({ ...origin, result: part })
        else if (!origin && writeFailure(current)) attempts.push(current)
      } else {
        attempts.push(current)

        if (value) {
          byOperation.set(value.operationId, current)

          if (!roots.has(value.operationId)) roots.set(value.operationId, current)
        }
      }
    }
  }

  return attempts
}

function writeFailure(attempt: Attempt): WriteFailure | undefined {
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
      messageID: attempt.messageID,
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

function unresolvedWrite(attempt: Attempt) {
  const failure = writeFailure(attempt)

  if (failure || attempt.call === attempt.result || succeeded(attempt.result)) return failure

  const value = facts(attempt.result)

  if (value?.state === "settled" && value.status === "NOT_APPLIED") return

  return writeFailure({ ...attempt, result: attempt.call })
}

function failedRead(attempt: Attempt) {
  if (!isRead(attempt.call) || isPoll(attempt.call.name) || receiptPending(attempt.result) || unresolvedWrite(attempt))
    return false

  const value = facts(attempt.result)

  return value?.status ? value.status === "FAILED" : attempt.result.state.status === "error"
}

function failureOf(attempt: Attempt, previous?: Attempt): Failure | undefined {
  const write = unresolvedWrite(attempt)

  if (write) return write

  if (!previous || !failedRead(previous) || !failedRead(attempt) || !sameStep(previous.call, attempt.call)) return

  const current = facts(attempt.result)
  const prior = facts(previous.result)

  if (current && prior?.operationId === current.operationId && prior.attempt === current.attempt) return

  return { id: attempt.call.id, messageID: attempt.messageID, tool: attempt.call.name, kind: "read" }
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

function recordWrite(writes: Map<string, WriteFailure>, attempt: Attempt, failure?: Failure) {
  if (failure?.kind === "write") {
    writes.set(failure.operationId, failure)

    return
  }

  const value = facts(attempt.result)

  if (value?.state !== "settled" || !(succeeded(attempt.result) || value.status === "NOT_APPLIED")) return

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
  const attempts = attemptsIn(turn, roots)
  let failure: Failure | undefined
  let previous: Attempt | undefined

  for (const attempt of attempts) {
    failure = failureOf(attempt, previous)

    if (failure) sources.set(failure.id, { failure, messageID: attempt.messageID, call: attempt.call })

    recordWrite(writes, attempt, failure)
    previous = attempt
  }

  const current = failure ? { failure } : undefined

  if (!user || !source) return { current }

  const origin = original ?? older?.get(source)

  if (!origin) {
    if (!latest && !attempts.some((attempt) => succeeded(attempt.result))) return { current }

    const messageID = Option.getOrUndefined(retrySource(user.metadata?.loginomRetryMessage))

    return { current, missing: { callID: source, messageID, before: user.time.created } }
  }

  const matched = attempts.findLast((attempt) => sameStep(origin.call, attempt.call))
  const result = matched?.result

  if (result && succeeded(result)) {
    if (original?.failure.kind === "write") writes.delete(original.failure.operationId)

    return { confirmed: result.id, current: failure?.kind === "write" ? current : undefined }
  }

  if (failure?.kind === "write") return { current }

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
    user = message
    start = index + 1
  }

  const latest = recoverTurn(user, transcript.slice(start), sources, writes, roots, older, true)

  if (latest.confirmed) confirmed.add(latest.confirmed)

  if (latest.missing) missing.push(latest.missing)

  return { current: latest.current, confirmed, attempted, writes: [...writes.values()], missing }
}

export function currentRecovery(history: History, state: (failure: Failure) => State): Recovery | undefined {
  const unresolved = history.writes.find((failure) => {
    const check = checkedOperation(failure, state(failure))

    return check?.kind !== "applied" && check?.kind !== "not_applied" && failure.step?.outcome !== "not_applied"
  })

  if (!unresolved) {
    if (history.current) return history.current

    const failed = history.writes.findLast((failure) => {
      if (history.attempted.has(failure.id)) return false

      const check = checkedOperation(failure, state(failure))

      return check?.kind !== "applied" && (check?.kind === "not_applied" || failure.step?.outcome === "not_applied")
    })

    return failed ? { failure: failed } : undefined
  }

  const current = history.current

  if (current?.failure.kind === "write" && current.failure.operationId === unresolved.operationId) return current

  return { failure: unresolved }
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

  if (retry?.status === "failed" || isPoll(failure.tool)) return false

  const check = checkedOperation(failure, state)

  if (check && check.kind !== "unknown") return check.kind === "not_applied" && check.retryAvailable

  return failure.step?.outcome === "not_applied" && failure.step.retryAvailable
}

export function needsCheck(failure: Failure, state: State, retry?: Retry) {
  return failure.kind === "write" && retry?.status !== "failed" && !canRetry(failure, state, retry)
}
