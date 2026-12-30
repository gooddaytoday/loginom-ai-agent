import { StepOperationId, unknownWriteStep, type Step } from "@loginom-ai-agent/loginom-host/step-state"
import type { SessionMessage } from "@opencode/schema/session-message"
import { Option, Predicate, Schema } from "effect"
import { LoginomMetadata } from "./loginom-metadata"

type CallInput = Pick<SessionMessage.ToolStateRunning, "input"> & { metadata?: Record<string, unknown> }
type StepTool = Pick<SessionMessage.AssistantTool, "type" | "id" | "name"> & {
  state:
    | { status: "streaming" }
    | (CallInput &
        (
          | { status: "running" }
          | { status: "completed"; content?: readonly { type: string; text?: string }[] }
          | { status: "error"; error: { message: string; type?: string } }
        ))
}
type StepMessage<Tool extends StepTool> =
  | {
      type: "assistant"
      id: string
      time: { completed?: SessionMessage.Assistant["time"]["completed"] | number }
      content: readonly (Tool | { type: "reasoning" | "text" })[]
    }
  | { type: Exclude<SessionMessage.Info["type"], "assistant"> }
type ReadSelection = NonNullable<LoginomMetadata["readSelection"]>

type Identity = { id: string; messageID: string; tool: string }
export type WriteFailure = Identity & { kind: "write"; operationId: string; step?: typeof Step.Type; contents?: "save" | "copy"; byCall?: true }
export type Failure = (Identity & { kind: "read" }) | WriteFailure
export type OriginCall<Tool extends StepTool> = { messageID: string; call: Tool; result?: Tool }
export type Attempt<Tool extends StepTool = StepTool> = Omit<OriginCall<Tool>, "result"> & { result: Tool }

const decode = Schema.decodeUnknownOption(LoginomMetadata)
const operationId = Schema.decodeUnknownOption(StepOperationId)
const readInput = Schema.decodeUnknownOption(
  Schema.Struct({
    ports: Schema.optional(Schema.Array(Schema.Int)),
    variable_ports: Schema.optional(Schema.Array(Schema.Int)),
  }),
)
const existingFile = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      status: Schema.Literal("NOT_APPLIED"),
      cleanup_complete: Schema.Literal(true),
      output: Schema.Struct({ conflict: Schema.Literal(true) }),
    }),
  ),
)

const preparedReply = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      prepared: Schema.Literal(true),
      workspace: Schema.Struct({ package_ref: Schema.Struct({ path: Schema.NullOr(Schema.String) }) }),
      agent_copy: Schema.optional(Schema.Struct({ originalPath: Schema.optional(Schema.String) })),
    }),
  ),
)

const settings = Schema.Struct({
  configuration: Schema.Struct({ status: Schema.Literals(["applied", "unknown", "discarded"]) }),
  effect_possible: Schema.optional(Schema.Boolean),
  phases: Schema.optional(Schema.Array(Schema.Struct({ phase: Schema.String, effect_possible: Schema.optional(Schema.Boolean) }))),
})
const settingsReply = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ operation_id: Schema.String, ...settings.fields }),
      // A release and a look at the step wrap what came of it.
      Schema.Struct({ operation_id: Schema.String, output: Schema.Struct({ original_outcome: Schema.Struct({ output: settings }) }) }),
      Schema.Struct({ operation_id: Schema.String, output: Schema.Struct({ outcome: Schema.Struct({ output: settings }) }) }),
    ]),
  ),
)

/**
 * What became of the settings that a step gave its node, by this reply, however the calculation after them ended, and
 * whether it may have changed the links before that: one that was there already takes no action.
 */
export function settingsLeft(tool: StepTool) {
  const reply = replyTexts(tool).flatMap((text) => text.split("\n\n")).flatMap((part) => Option.toArray(settingsReply(part)))[0]
  if (!reply) return []
  const { configuration, effect_possible, phases } =
    "configuration" in reply ? reply : "outcome" in reply.output ? reply.output.outcome.output : reply.output.original_outcome.output
  return effect_possible === false ? [] : [{
    step: reply.operation_id, status: configuration.status,
    linked: phases?.find(({ phase }) => phase === "target")?.effect_possible !== false,
  }]
}

/** The files of the package that this call opened: a copy has its original too, a new draft none. Undefined when the reply does not say. */
export function openedPackage(tool: StepTool): readonly string[] | undefined {
  if (tool.state.status !== "completed") return
  // This receipt has no status of its own: the runtime names the copy only once the package is open.
  const copy = facts(tool)?.agentCopy
  if (copy) return [copy.originalPath, copy.path]
  const reply = replyTexts(tool).flatMap((text) => text.split("\n\n")).flatMap((part) => Option.toArray(preparedReply(part)))[0]
  return reply && [reply.agent_copy?.originalPath, reply.workspace.package_ref.path].flatMap((path) => path ?? [])
}

export function stepFacts(value: unknown) {
  return Option.getOrUndefined(decode(value))
}

export const copyStateCheckCode = "state_check_required"

export function legacyCopyCheck(tool: StepTool) {
  const { state } = tool

  if (tool.name !== "loginom_dock_prepare" || state.status !== "error" ||
    state.input.copy_for_edit !== true || state.error.message !== copyStateCheckCode) return

  const id = Option.getOrUndefined(operationId(state.input.operation_id)) ?? tool.id

  if (id) return { v: 1, operationId: id, state: "settled", step: unknownWriteStep } satisfies LoginomMetadata
}

export function facts(tool: StepTool) {
  if (tool.state.status === "streaming") return

  const receipt = stepFacts(tool.state.metadata?.loginom)
  const legacy = receipt?.step ? undefined : legacyCopyCheck(tool)

  if (legacy) return { ...receipt, ...legacy }

  // Host failures reported before a runtime receipt use the tool call ID for display.
  if (receipt?.error?.source !== "host") return receipt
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
  const named = tool === "loginom_dock_node_read" || tool === "loginom_dock_node_ungroup"
  const node = named && Predicate.isObject(input.node) ? input.node : undefined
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
      input.remove_inputs,
      input.nodes,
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

function readSelection(origin: OriginCall<StepTool>) {
  return (origin.result && facts(origin.result)?.readSelection) ?? facts(origin.call)?.readSelection
}

function stepTarget(origin: OriginCall<StepTool>, defaults?: ReadSelection["defaults"]) {
  const call = origin.call
  if (call.state.status === "streaming") return

  const input = call.state.input
  return {
    tool: call.name,
    input,
    receipt: facts(call),
    selection:
      call.name === "loginom_dock_node_read" ? (readSelection(origin) ?? defaultedSelection(input, defaults)) : undefined,
  }
}

type StepTarget = NonNullable<ReturnType<typeof stepTarget>>

function sameTarget(left: StepTarget | undefined, right: StepTarget | undefined) {
  if (!left || !right || left.tool !== right.tool) return false

  const before = left.receipt
  const after = right.receipt
  if (before?.node && after?.node && before.node.guid !== after.node.guid) return false
  if (before?.kind && after?.kind && before.kind !== after.kind) return false
  if (requestedPhase(left.input, left.tool) === undefined && before?.phase && after?.phase && before.phase !== after.phase)
    return false

  const nodeKnown = !!(before?.node && after?.node)
  const compareSelection = left.selection !== undefined && right.selection !== undefined
  return (
    stepInput(left.input, left.tool, nodeKnown, compareSelection ? left.selection : undefined) ===
    stepInput(right.input, right.tool, nodeKnown, compareSelection ? right.selection : undefined)
  )
}

export function sameStep(original: OriginCall<StepTool>, candidate: OriginCall<StepTool>) {
  const source = readSource(original)
  const sameSource = source !== undefined && source === readSource(candidate)
  // Default ports describe the retained source operation, even when one read produced no receipt.
  return sameTarget(
    stepTarget(original, sameSource ? readSelection(candidate)?.defaults : undefined),
    stepTarget(candidate, sameSource ? readSelection(original)?.defaults : undefined),
  )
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
  const responses: Attempt<Tool>[][] = []
  const byOperation = new Map<string, Attempt<Tool>>()

  for (const message of messages) {
    if (message.type !== "assistant") continue

    const calls = message.content.flatMap((part) => {
      if (part.type !== "tool" || !part.name.startsWith("loginom_")) return []

      const value = facts(part)
      const requested = part.state.status === "streaming" ? undefined : part.state.input.operation_id
      // Rejections can point at the active operation so the model can wait on it.
      const rejected =
        value?.phase === "request_rejected" ||
        (value &&
          (part.name === "loginom_dock_node_read" || isPoll(part.name)) &&
          typeof requested === "string" &&
          requested !== value.operationId)

      return [{ current: { messageID: message.id, call: part, result: part }, value, rejected }]
    })

    // A poll can appear before its origin in the same response.
    for (const { current, value, rejected } of calls.toSorted((a, b) => a.current.call.id.localeCompare(b.current.call.id))) {
      if (!value || rejected || isPoll(current.call.name)) continue
      byOperation.set(value.operationId, current)
      if (!roots.has(value.operationId)) roots.set(value.operationId, current)
    }

    const response: Attempt<Tool>[] = []
    for (const { current, value, rejected } of calls) {
      const part = current.call
      if (rejected) {
        // A request the runtime refused before it ran changed nothing, and its next step has the agent correct it.
        const refused = value?.phase === "request_rejected" && value.step?.outcome === "not_applied"
        if (!refused && writeFailure(current)) attempts.push(current)
        continue
      }

      if (!isPoll(part.name)) {
        attempts.push(current)
        response.push({ ...current, result: part })
        continue
      }

      if (value?.state !== "settled") continue

      const attempt = byOperation.get(value.operationId)
      const origin = attempt ?? roots.get(value.operationId)
      const node = origin && facts(origin.call)?.node

      if (node && value.node && node.guid !== value.node.guid) continue

      if (attempt) {
        attempt.result = part
        response.push({ ...attempt })
      } else if (origin && !isRead(origin.call)) {
        attempts.push({ ...origin, result: part })
      } else if (!origin) {
        attempts.push(current)
      }
    }
    if (message.time.completed !== undefined) responses.push(response)
  }

  return { attempts, ...repeatedRead(responses) }
}

function contentAcceptance(tool: StepTool): WriteFailure["contents"] {
  if (tool.state.status === "streaming") return
  const input = tool.state.input
  if (tool.name === "loginom_dock_prepare" && input.copy_for_edit === true) return "copy"
  if (tool.name === "loginom_dock_action_run" &&
      (input.action_key === "package.save_checkpoint" || input.action_key === "package.save_as")) return "save"
}

/** The file exists and was not to be replaced: Loginom's own reply proves that this Save wrote nothing. */
function fileExists(tool: StepTool) {
  // A notice can stand before the reply and a note after it.
  return replyTexts(tool).some((text) => text.split("\n\n").some((part) => Option.isSome(existingFile(part))))
}

function writeFailure(attempt: Attempt): WriteFailure | undefined {
  const value = facts(attempt.result)

  if (value?.state !== "settled" || value.step?.outcome === "released") return

  if (
    value.step?.outcome === "check_required" ||
    value.step?.outcome === "not_applied" ||
    (!isRead(attempt.call) && value.status === "AMBIGUOUS")
  ) {
    const call = attempt.call
    const file = contentAcceptance(call)
    const refused = file === "save" && fileExists(call)
    // The refused Save left no file to check, so it is like any other step that changed nothing.
    const contents = refused ? undefined : file
    // Older copy errors can have only the provider's opaque call ID.
    const id = Option.getOrUndefined(operationId(value.operationId)) ??
      (call === attempt.result ? legacyCopyCheck(call)?.operationId : undefined)

    if (!id) return

    return {
      id: call.id,
      messageID: attempt.messageID,
      tool: attempt.call.name,
      kind: "write",
      operationId: id,
      // An older receipt calls the outcome of such a Save unknown.
      step: refused
        ? { outcome: "not_applied", retryAvailable: true, persistence: "step_unsaved", save: value.step?.save ?? null }
        : value.step,
      ...(contents && { contents }),
      // The Host refused a blocked call before it left a write, so only its call ID finds the blocking write.
      ...((contents === "copy" || value.step?.reason === "blocked_write") && { byCall: true }),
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

  if (value?.state === "settled" && (value.status === "NOT_APPLIED" || value.step?.outcome === "released")) return

  return writeFailure({ ...attempt, result: attempt.call })
}

export function interruptedWriteWithContents(attempt: Attempt): WriteFailure | undefined {
  const { call, result } = attempt
  const contents = contentAcceptance(call)
  if (call !== result || !contents) return
  const state = call.state
  if (state.status !== "running" && !(state.status === "error" && state.error.type === "aborted")) return
  return { kind: "write", id: call.id, messageID: attempt.messageID, tool: call.name, operationId: call.id, contents, byCall: true }
}

// The reply tells the model to repeat these calls: the node still computes, or another action had its turn.
const waits = /"NODE_EXECUTION_RUNNING"|^LOGINOM_(CALL|PACKAGE)_BUSY\b/
// So many such replies in a row mean that the window will not answer: then they count like any other refusal.
const mostWaits = 20

export function replyTexts({ state }: StepTool) {
  return state.status === "error" ? [state.error.message] : state.status === "completed" ? (state.content ?? []).map((part) => part.text ?? "") : []
}

function waiting(attempt: Attempt) {
  return replyTexts(attempt.result).some((text) => waits.test(text))
}

export function failedRead(attempt: Attempt) {
  if (!isRead(attempt.call) || isPoll(attempt.call.name) || receiptPending(attempt.result) || unresolvedWrite(attempt))
    return false

  const state = attempt.result.state
  if (state.status === "error" && state.metadata?.permissionDenied === true) return false
  if (waiting(attempt)) return false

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
    state.error.message.split(":", 1)[0] === "LOGINOM_RUNTIME_TIMEOUT" &&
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

function readSource(origin: OriginCall<StepTool>) {
  const call = origin.call
  if (call.name !== "loginom_dock_node_read" || call.state.status === "streaming") return
  const source = call.state.input.source_operation_id
  if (typeof source === "string") return source
}

function repeatedRead<Tool extends StepTool>(responses: readonly Attempt<Tool>[][]) {
  const byTarget = new Map<string, Attempt<Tool>[]>()
  const defaultsBySource = new Map<string, NonNullable<ReadSelection["defaults"]>>()
  const receipts = new Set<string>()
  const repeated = new Set<Attempt<Tool>>()
  // Repeats that failed again in a later response, after the model had read that they failed twice.
  const unheeded = new Set<Attempt<Tool>>()
  const waited = new Map<string, number>()

  for (const response of responses) {
    const told = new Set(repeated)
    // Keep the retry origin stable when parallel calls describe the same target.
    const calls = response
      .toSorted((a, b) => a.call.id.localeCompare(b.call.id) || a.result.id.localeCompare(b.result.id))
      .map((attempt) => ({ attempt, source: Option.getOrUndefined(operationId(readSource(attempt))) }))

    // Execute receipts also describe the retained source ports, even though only reads count as attempts.
    for (const { attempt, source } of calls) {
      if (!source) continue
      const selection = readSelection(attempt)
      if (selection?.defaults) defaultsBySource.set(source, selection.defaults)
    }

    // A node that has just run has a new output, so what its reads failed on before is over.
    for (const { attempt, source } of calls) {
      const node = facts(attempt.result)?.node?.guid
      if (isRead(attempt.call) || isPoll(attempt.call.name) || !succeeded(attempt.result)) continue
      for (const [key, prior] of byTarget) {
        const left = prior.filter((read) => {
          const over =
            (source !== undefined && source === readSource(read)) ||
            (node !== undefined && [node, undefined].includes(facts(read.result)?.node?.guid) && read.call.name === "loginom_dock_node_read")
          if (over) {
            repeated.delete(read)
            unheeded.delete(read)
          }
          return !over
        })
        byTarget.set(key, left)
      }
    }

    const outcomes = calls.flatMap(({ attempt, source }) => {
      if (!isRead(attempt.call) || receiptPending(attempt.result) || unresolvedWrite(attempt)) return []

      const wait = waiting(attempt)
      const refused = failedRead(attempt)
      if (!refused && !wait && attempt.result.state.status !== "completed") return []

      const receipt = facts(attempt.result)
      if (receipt) {
        const key = JSON.stringify([receipt.operationId, receipt.attempt])
        if (receipts.has(key)) return []
        receipts.add(key)
      }

      const defaults = source ? defaultsBySource.get(source) : undefined
      const target = stepTarget(attempt, defaults)
      if (!target) return []

      const selection = target.tool === "loginom_dock_node_read" ? "omit" : undefined
      const key = target.tool + ":" + stepInput(target.input, target.tool, true, selection)
      const waits = wait ? (waited.get(key) ?? 0) + 1 : 0
      waited.set(key, waits)
      if (wait && waits < mostWaits) return []
      return [{ attempt, target, key, defaults, failed: refused || wait }]
    })

    const successes = outcomes.filter((outcome) => !outcome.failed)
    for (const { attempt, target, key, defaults, failed } of outcomes) {
      const matches = (previous: Attempt<Tool>) =>
        sameTarget(stepTarget(previous, defaults), target) || repeatedTimeout(previous, attempt, defaults)

      // A successful sibling resolves this target for the response, independent of tool order.
      if (failed && successes.some((success) => success.key === key && matches(success.attempt))) continue

      const prior = byTarget.get(key) ?? []
      const index = prior.findLastIndex(matches)
      const previous = prior[index]
      if (previous) {
        const again = told.has(previous) || unheeded.has(previous)
        repeated.delete(previous)
        unheeded.delete(previous)
        prior.splice(index, 1)
        if (failed) repeated.add(attempt)
        if (failed && again) unheeded.add(attempt)
      }
      if (failed) {
        // A connection lost while a package opens ends the turn at once: the person retries it from the card.
        if (facts(attempt.result)?.phase === "open_interrupted") {
          repeated.add(attempt)
          unheeded.add(attempt)
        }
        prior.push(attempt)
        byTarget.set(key, prior)
      }
    }
  }

  return { read: [...repeated].at(-1), failedReads: [...repeated], unheeded: unheeded.size > 0 }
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

/**
 * Whether a step these messages began has succeeded and could show a result. The input is asked too: a poll also answers
 * for an earlier turn. Saving or opening a package succeeds whatever the package computes.
 */
export function stepShown(messages: readonly StepMessage<StepTool>[], operationId: string) {
  const calls = messages.flatMap((message) =>
    message.type === "assistant" ? message.content.flatMap((part) => (part.type === "tool" ? [part] : [])) : [],
  )

  return (
    calls.some(
      (call) =>
        !isPoll(call.name) &&
        call.state.status !== "streaming" &&
        call.name !== "loginom_dock_prepare" &&
        call.state.input.operation_id === operationId &&
        !String(call.state.input.action_key ?? "").startsWith("package."),
    ) &&
    calls.some((call) => {
      const value = facts(call)

      return succeeded(call) && value?.operationId === operationId && value.status === "SUCCEEDED"
    })
  )
}

/**
 * What a receipt proves to be behind an earlier failed step: the operation a completed recovery released or one that
 * ran well after all, and the node a later apply set up.
 */
export function settlement(tool: StepTool) {
  if (tool.state.status !== "completed" || receiptPending(tool)) return

  const value = facts(tool)

  if (tool.name === "loginom_dock_operation_recover") {
    const released =
      value?.state === "settled" &&
      (value.step ? value.step.outcome === "released" || value.step.outcome === "completed" : value.status === "SUCCEEDED")
    const operation = tool.state.input.operation_id

    return released && typeof operation === "string" ? { operation } : undefined
  }

  if (!value || !succeeded(tool)) return

  // Looking at a node says nothing about what was left undone on it.
  const applied =
    value.kind !== "read" && (tool.name === "loginom_dock_node_apply" || tool.name === "loginom_dock_node_wait")

  return { operation: value.operationId, ...(applied && value.node ? { node: value.node.guid } : {}) }
}
