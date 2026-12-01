import { StepOperationId, type Step } from "@loginom-ai-agent/loginom-host/step-state"
import type { SessionMessage } from "@opencode/schema/session-message"
import { Option, Predicate, Schema } from "effect"
import { LoginomMetadata } from "./loginom-metadata"

type CallInput = Pick<SessionMessage.ToolStateRunning, "input"> & { metadata?: Record<string, unknown> }
type StepTool = Pick<SessionMessage.AssistantTool, "type" | "id" | "name"> & {
  state:
    | { status: "streaming" }
    | (CallInput & ({ status: "running" | "completed" } | { status: "error"; error: { message: string } }))
}
type StepMessage<Tool extends StepTool> =
  | { type: "assistant"; id: string; content: readonly (Tool | { type: "reasoning" | "text" })[] }
  | { type: Exclude<SessionMessage.Info["type"], "assistant"> }
type ReadSelection = NonNullable<LoginomMetadata["readSelection"]>

type Identity = { id: string; messageID: string; tool: string }
export type WriteFailure = Identity & { kind: "write"; operationId: string; step?: typeof Step.Type }
export type Failure = (Identity & { kind: "read" }) | WriteFailure
export type OriginCall<Tool extends StepTool> = { messageID: string; call: Tool; result?: Tool }
export type Attempt<Tool extends StepTool = StepTool> = OriginCall<Tool> & { result: Tool }

const decode = Schema.decodeUnknownOption(LoginomMetadata)
const operationId = Schema.decodeUnknownOption(StepOperationId)
const readInput = Schema.decodeUnknownOption(
  Schema.Struct({
    ports: Schema.optional(Schema.Array(Schema.Int)),
    variable_ports: Schema.optional(Schema.Array(Schema.Int)),
  }),
)

export function stepFacts(value: unknown) {
  return Option.getOrUndefined(decode(value))
}

export function facts(tool: StepTool) {
  if (tool.state.status === "streaming") return

  return stepFacts(tool.state.metadata?.loginom)
}

export function isRead(tool: StepTool) {
  if (tool.state.status === "streaming") return false

  if (tool.name === "loginom_dock_node_read") return tool.state.input.execution !== "execute"

  return (
    facts(tool)?.kind === "read" ||
    tool.name === "loginom_dock_workspace_observe" ||
    tool.name === "loginom_dock_action_describe"
  )
}

function requestedPhase(input: Record<string, unknown>, tool: string) {
  return input.finish ?? input.execution ?? (tool === "loginom_dock_node_read" ? "existing" : input.phase)
}

function stepInput(
  input: Record<string, unknown>,
  tool: string,
  nodeKnown: boolean,
  selection?: ReadSelection | "omit",
) {
  const target = Predicate.isObject(input.target) ? input.target : undefined
  const node = tool === "loginom_dock_node_read" && Predicate.isObject(input.node) ? input.node : undefined
  const ref = Predicate.isObject(target?.ref) ? target.ref : node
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
      selection === "omit" ? undefined : (selection?.ports.toSorted((a, b) => a - b) ?? read?.ports),
      selection === "omit" ? undefined : (selection?.variablePorts.toSorted((a, b) => a - b) ?? read?.variable_ports),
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
    (_, value: unknown) =>
      Predicate.isObject(value) && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, value[key]]),
          )
        : value,
  )
}

function requestedOutputs(input: Record<string, unknown>) {
  return Option.getOrUndefined(readInput(input.read === undefined ? {} : input.read))
}

function defaultedSelection(input: Record<string, unknown>, defaults: ReadSelection["defaults"]) {
  if (!defaults) return
  const read = requestedOutputs(input)
  if (read) return { ports: read.ports ?? defaults.ports, variablePorts: read.variable_ports ?? defaults.variablePorts }
}

export function sameStep(original: OriginCall<StepTool>, candidate: OriginCall<StepTool>) {
  const call = original.call
  const next = candidate.call
  if (call.name !== next.name || call.state.status === "streaming" || next.state.status === "streaming") return false

  const before = facts(call)
  const after = facts(next)
  const input = call.state.input

  if (before?.node && after?.node && before.node.guid !== after.node.guid) return false

  if (before?.kind && after?.kind && before.kind !== after.kind) return false

  if (requestedPhase(input, call.name) === undefined && before?.phase && after?.phase && before.phase !== after.phase)
    return false

  const nodeKnown = !!(before?.node && after?.node)
  if (call.name === "loginom_dock_node_read") {
    const first = (original.result && facts(original.result)?.readSelection) ?? before?.readSelection
    const second = (candidate.result && facts(candidate.result)?.readSelection) ?? after?.readSelection
    const sameSource =
      typeof input.source_operation_id === "string" &&
      input.source_operation_id === next.state.input.source_operation_id
    // Default ports describe the retained source operation, even when one read produced no receipt.
    const left = first ?? (sameSource ? defaultedSelection(input, second?.defaults) : undefined)
    const right = second ?? (sameSource ? defaultedSelection(next.state.input, first?.defaults) : undefined)

    if (left && right)
      return stepInput(input, call.name, nodeKnown, left) === stepInput(next.state.input, next.name, nodeKnown, right)
  }

  return stepInput(input, call.name, nodeKnown) === stepInput(next.state.input, next.name, nodeKnown)
}

export function isPoll(name: string) {
  return (
    name === "loginom_dock_node_wait" ||
    name === "loginom_dock_node_status" ||
    name === "loginom_dock_operation_inspect"
  )
}

export function attemptsIn<Tool extends StepTool>(
  messages: readonly StepMessage<Tool>[],
  roots: Map<string, OriginCall<Tool>> = new Map(),
) {
  const attempts: Attempt<Tool>[] = []
  const byOperation = new Map<string, Attempt<Tool>>()

  for (const message of messages) {
    if (message.type !== "assistant") continue

    for (const part of message.content) {
      if (part.type !== "tool" || !part.name.startsWith("loginom_")) continue

      const value = facts(part)
      const current = { messageID: message.id, call: part, result: part }
      const requested = part.state.status === "streaming" ? undefined : part.state.input.operation_id

      // Rejections can point at the active operation so the model can wait on it.
      if (
        value?.phase === "request_rejected" ||
        (value &&
          (part.name === "loginom_dock_node_read" || isPoll(part.name)) &&
          typeof requested === "string" &&
          requested !== value.operationId)
      ) {
        if (writeFailure(current)) attempts.push(current)
        continue
      }

      if (isPoll(part.name)) {
        if (value?.state !== "settled") continue

        const attempt = byOperation.get(value.operationId)
        const origin = attempt ?? roots.get(value.operationId)
        const node = origin && facts(origin.call)?.node

        if (node && value.node && node.guid !== value.node.guid) continue

        if (attempt) attempt.result = part
        else if (origin && !isRead(origin.call)) attempts.push({ ...origin, result: part })
        else if (!origin) attempts.push(current)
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

export function receiptPending(result: StepTool) {
  return (
    facts(result)?.state === "running" ||
    result.state.status === "running" ||
    result.state.status === "streaming" ||
    (result.state.status === "completed" && result.state.metadata?.loginomPending === true)
  )
}

export function unresolvedWrite(attempt: Attempt) {
  const failure = writeFailure(attempt)

  if (failure || attempt.call === attempt.result || succeeded(attempt.result)) return failure

  const value = facts(attempt.result)

  if (value?.state === "settled" && value.status === "NOT_APPLIED") return

  return writeFailure({ ...attempt, result: attempt.call })
}

export function failedRead(attempt: Attempt) {
  if (!isRead(attempt.call) || isPoll(attempt.call.name) || receiptPending(attempt.result) || unresolvedWrite(attempt))
    return false

  const state = attempt.result.state
  if (state.status === "error" && state.metadata?.permissionDenied === true) return false

  const value = facts(attempt.result)

  return value?.status ? value.status === "FAILED" : state.status === "error"
}

function timedOutReadInput(attempt: Attempt) {
  const call = attempt.call
  const state = call.state
  if (
    call === attempt.result &&
    call.name === "loginom_dock_node_read" &&
    state.status === "error" &&
    state.error.message === "LOGINOM_RUNTIME_TIMEOUT" &&
    !facts(call)
  )
    return state.input
}

function compatiblePorts(first: readonly number[] | undefined, second: readonly number[] | undefined) {
  return (
    first === undefined ||
    second === undefined ||
    JSON.stringify(first.toSorted((a, b) => a - b)) === JSON.stringify(second.toSorted((a, b) => a - b))
  )
}

function repeatedTimeout(previous: Attempt, attempt: Attempt, defaults: ReadSelection["defaults"]) {
  const first = timedOutReadInput(previous)
  const second = timedOutReadInput(attempt)
  if (!first || !second || typeof first.source_operation_id !== "string") return false
  if (
    stepInput(first, "loginom_dock_node_read", false, "omit") !==
    stepInput(second, "loginom_dock_node_read", false, "omit")
  )
    return false

  const left = requestedOutputs(first)
  const right = requestedOutputs(second)
  // Use any defaults already confirmed for this source before treating omitted ports as unknown.
  return (
    left !== undefined &&
    right !== undefined &&
    compatiblePorts(left.ports ?? defaults?.ports, right.ports ?? defaults?.ports) &&
    compatiblePorts(left.variable_ports ?? defaults?.variablePorts, right.variable_ports ?? defaults?.variablePorts)
  )
}

export function repeatedRead<Tool extends StepTool>(attempts: readonly Attempt<Tool>[]) {
  const byTarget = new Map<string, Attempt<Tool>[]>()
  const defaultsBySource = new Map<string, NonNullable<ReadSelection["defaults"]>>()
  const receipts = new Set<string>()
  const repeated = new Set<Attempt<Tool>>()

  for (const attempt of attempts) {
    const call = attempt.call
    if (call.state.status === "streaming" || isPoll(call.name) || !isRead(call)) continue

    const failed = failedRead(attempt)
    if (
      !failed &&
      (attempt.result.state.status !== "completed" || receiptPending(attempt.result) || unresolvedWrite(attempt))
    )
      continue

    const receipt = facts(attempt.result)
    if (receipt) {
      const key = JSON.stringify([receipt.operationId, receipt.attempt])
      if (receipts.has(key)) continue
      receipts.add(key)
    }

    // The input key narrows the search. sameStep also compares receipt facts when both calls provide them.
    const selection = call.name === "loginom_dock_node_read" ? "omit" : undefined
    const source = selection ? Option.getOrUndefined(operationId(call.state.input.source_operation_id)) : undefined
    if (source) {
      const defaults = receipt?.readSelection?.defaults ?? facts(call)?.readSelection?.defaults
      if (defaults) defaultsBySource.set(source, defaults)
    }

    const key = call.name + ":" + stepInput(call.state.input, call.name, true, selection)
    const prior = byTarget.get(key) ?? []
    const defaults = source ? defaultsBySource.get(source) : undefined
    const index = prior.findLastIndex(
      (previous) => sameStep(previous, attempt) || repeatedTimeout(previous, attempt, defaults),
    )
    const previous = prior[index]
    if (previous) {
      repeated.delete(previous)
      prior.splice(index, 1)
      if (failed) repeated.add(attempt)
    }
    if (failed) {
      prior.push(attempt)
      byTarget.set(key, prior)
    }
  }

  return [...repeated].at(-1)
}

export function succeeded(result: StepTool) {
  if (result.state.status !== "completed" || receiptPending(result)) return false

  const value = facts(result)

  return (
    value?.state === "settled" &&
    (value.status === undefined || value.status === "SUCCEEDED") &&
    (value.step ? value.step.outcome === "completed" : value.status === "SUCCEEDED")
  )
}

export function repeatedReadFailed(messages: readonly SessionMessage.Info[]) {
  return repeatedRead(attemptsIn(messages)) !== undefined
}
