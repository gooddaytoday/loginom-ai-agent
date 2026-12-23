import { Option, Schema } from "effect"
import { defaultUserNodeReadPorts } from "../../loginom-runtime/client/lib/user-workflow.mjs"
import type { Report, call, gap, request, summaryFact } from "./app-verified-contract"
import { decodeLoginomMetadata, LoginomEvidence, type LoginomMetadata } from "./loginom-metadata"
import { settlement } from "./step-attempts"

const decodeReceipt = Schema.decodeUnknownOption(Schema.Struct({ generation: Schema.Int, loginom: Schema.Unknown }))
const decodeInput = Schema.decodeUnknownOption(
  Schema.Struct({
    finish: Schema.optional(Schema.String),
    target: Schema.optional(Schema.Struct({ type: Schema.String })),
    read: Schema.optional(Schema.Struct({ ports: Schema.optional(Schema.Array(Schema.Number)) })),
    kind: Schema.optional(Schema.String),
    execution: Schema.optional(Schema.String),
    action_key: Schema.optional(Schema.String),
    operation_id: Schema.optional(Schema.String),
  }),
)
const decodeRecord = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))
const decodeSavePath = Schema.decodeUnknownOption(Schema.Struct({ parameters: Schema.Struct({ path: Schema.String }) }))

const checks = {
  tableRead: "noTableReadReceipt",
  executed: "noExecutionReceipt",
  saved: "noSaveReceipt",
  reopenedGraphRead: "noReopenedGraphReadReceipt",
  savedFileRead: "noSavedFileReadReceipt",
} as const
type Check = keyof typeof checks
type EvidenceKind = (typeof LoginomEvidence.Type)["kind"]

function requestedChecks(tool: string, value: unknown, admitted: LoginomMetadata["verificationRequest"]): Check[] {
  if (admitted?.kind === "node" && (tool === "loginom_dock_node_apply" || tool === "loginom_dock_node_read")) {
    const wanted: Check[] = []
    if (tool === "loginom_dock_node_apply" && admitted.execute) wanted.push("executed")
    if (admitted.tableRead) wanted.push("tableRead")
    if (tool === "loginom_dock_node_read" && admitted.execute) wanted.push("executed")
    return wanted
  }
  const input = Option.getOrUndefined(decodeInput(value))
  if (!input) return []
  const ports = input.read?.ports
  switch (tool) {
    case "loginom_dock_node_apply":
      return [
        ...(input.finish === "execute" ? ["executed" as const] : []),
        ...((ports ?? defaultUserNodeReadPorts(input.finish, input.target?.type)).length ? ["tableRead" as const] : []),
      ]
    case "loginom_dock_node_read":
      if (input.kind === "source" || input.kind === "context") return []
      return [
        ...(ports?.length ? ["tableRead" as const] : []),
        ...(input.execution === "execute" ? ["executed" as const] : []),
      ]
    case "loginom_dock_action_run":
      if (input.action_key === "package.save_as") return ["saved", "reopenedGraphRead", "savedFileRead"]
      if (input.action_key === "package.save_checkpoint") return ["saved", "savedFileRead"]
  }
  return []
}

type Message = {
  type: string
  id: string
  content?: readonly (
    | {
        type: "tool"
        id: string
        name: string
        state: { status: string; input?: unknown; metadata?: unknown }
      }
    | { type: "text" | "reasoning" }
  )[]
}

type SummarySessions = {
  turnMessages(input: typeof request.Type): Promise<readonly Message[]>
}
type EarlierAssistants = (
  sessionID: typeof request.Type.sessionID,
  before: typeof request.Type.promptID,
) => AsyncIterable<readonly Message[]>

const unavailable = (): typeof Report.Type => ({
  facts: [],
  notVerified: [{ reason: "promptUnavailable", status: "unconfirmed" }],
})

const saveKey = (
  operationId: string,
  start: Pick<NonNullable<LoginomMetadata["receiptWindow"]>, "runtimeId" | "documentId" | "startSequence">,
) => JSON.stringify([operationId, start.runtimeId, start.documentId, start.startSequence])

type Fact = typeof summaryFact.Type
type Inspection = { path: string; pathBound: boolean; fact: Fact }
type Inspections = Map<string, Inspection[]>

function takeLateSaves(inspections: Inspections, earlier: readonly Message[]) {
  const facts: Fact[] = []
  for (const message of earlier.toReversed()) {
    if (message.type !== "assistant") continue
    for (const part of message.content?.toReversed() ?? []) {
      if (
        part.type !== "tool" ||
        (part.name !== "loginom_dock_action_run" && part.name !== "loginom_dock_operation_inspect") ||
        (part.state.status !== "completed" && part.state.status !== "error")
      )
        continue
      const receipt = Option.getOrUndefined(decodeReceipt(part.state.metadata))
      const loginom = decodeLoginomMetadata(receipt?.loginom)
      const request = loginom?.verificationRequest
      if (loginom?.state !== "settled" || request?.kind !== "save") continue

      const admission = saveKey(loginom.operationId, request)
      const candidates = inspections.get(admission)
      if (!candidates) continue

      const saved =
        loginom.status === "SUCCEEDED" &&
        loginom.receiptWindow &&
        admission === saveKey(loginom.operationId, loginom.receiptWindow)
          ? loginom.evidence?.find((evidence) => evidence.kind === "saved")
          : undefined
      const ambiguous = request.original && part.name === "loginom_dock_action_run" && loginom.status === "AMBIGUOUS"
      if (ambiguous) {
        const path = Option.getOrUndefined(decodeSavePath(part.state.input))?.parameters.path
        const inspection = candidates.find((candidate) => candidate.pathBound || candidate.path === path)
        if (inspection) facts.push(inspection.fact)
        inspections.delete(admission)
      } else if (saved) {
        // A previous confirmation takes precedence over the original ambiguous reply.
        const remaining = loginom.kind === "save" ? [] : candidates.filter((candidate) => candidate.path !== saved.path)
        if (remaining.length) inspections.set(admission, remaining)
        else inspections.delete(admission)
      }
    }
    if (!inspections.size) break
  }
  return facts
}

function withLateSaves(report: typeof Report.Type, lateSaves: Fact[]): typeof Report.Type {
  if (!lateSaves.length) return report
  return {
    facts: [...report.facts, ...lateSaves],
    notVerified: report.notVerified.filter((gap) => gap.reason !== "noSaveReceipt" || gap.status !== "notRequested"),
  }
}

export function appVerifiedHandler(
  sessions: SummarySessions,
  ownsSession: (sessionID: string) => Promise<boolean>,
  earlierAssistants: EarlierAssistants,
) {
  return async ({ sessionID, promptID }: typeof request.Type) => {
    if (!(await ownsSession(sessionID).catch(() => false))) return unavailable()
    const messages = await sessions.turnMessages({ sessionID, promptID })
    const start = messages.findIndex((message) => message.type === "user" && message.id === promptID)
    if (start === -1) return unavailable()
    const { report, inspections } = projectTurn(messages, start)
    if (!inspections.size) return report

    const lateSaves: Fact[] = []
    for await (const page of earlierAssistants(sessionID, promptID)) {
      lateSaves.push(...takeLateSaves(inspections, page))
      if (!inspections.size) break
    }
    return withLateSaves(report, lateSaves)
  }
}

export function appVerifiedSummary(messages: readonly Message[], promptID: string): typeof Report.Type {
  const start = messages.findIndex((message) => message.type === "user" && message.id === promptID)
  if (start === -1) return unavailable()
  const { report, inspections } = projectTurn(messages, start)
  return inspections.size ? withLateSaves(report, takeLateSaves(inspections, messages.slice(0, start))) : report
}

function projectTurn(messages: readonly Message[], start: number) {
  const attempts: {
    checks: Check[]
    call: typeof call.Type
    observed: Set<EvidenceKind>
    operationId?: string
    operation?: string
    node?: string
  }[] = []
  const refused = new Set<string>()
  const pending = new Map<string, (typeof attempts)[number]["observed"]>()
  const saveAttempts = new Map<string, (typeof attempts)[number]["observed"]>()
  const originalSaves = new Set<string>()
  const inspections: Inspections = new Map()
  const facts = new Map<
    string,
    {
      fact: Fact
      order?: LoginomMetadata["receiptWindow"]
      saveAdmission?: string
    }
  >()
  for (const message of messages.slice(start + 1)) {
    if (message.type === "user") break
    if (message.type !== "assistant") continue
    for (const part of message.content ?? []) {
      if (part.type !== "tool" || !part.name.startsWith("loginom_dock_") || part.state.status === "streaming") continue
      const receipt = Option.getOrUndefined(decodeReceipt(part.state.metadata))
      const loginom = decodeLoginomMetadata(receipt?.loginom)
      const operation = loginom && receipt && JSON.stringify([receipt.generation, loginom.operationId, loginom.attempt])
      const admitted = loginom?.verificationRequest
      const saveRequest = admitted?.kind === "save" ? admitted : undefined
      const saveAdmission = loginom && saveRequest && saveKey(loginom.operationId, saveRequest)
      // Runtime admits one Save per operation ID, and the step guard refuses later writes by naming the unresolved
      // Save. A replay or such a refusal belongs to the original attempt.
      const sameSave =
        part.name === "loginom_dock_action_run" &&
        [loginom?.operationId, Option.getOrUndefined(decodeInput(part.state.input))?.operation_id].some(
          (id) => id !== undefined && originalSaves.has(id),
        )
      const wanted =
        saveRequest?.original === false || sameSave ? [] : requestedChecks(part.name, part.state.input, admitted)
      const reference = { messageID: message.id, toolCallID: part.id }
      const observed = new Set<EvidenceKind>()
      if (saveAdmission && saveRequest?.original && part.name === "loginom_dock_action_run") {
        saveAttempts.set(saveAdmission, observed)
        originalSaves.add(loginom.operationId)
      }
      if (wanted.length) {
        const input = Option.getOrUndefined(decodeInput(part.state.input))
        attempts.push({
          checks: wanted,
          call: reference,
          observed,
          // Saves are settled by their own receipts; only a node step can be released or done again.
          ...(part.name === "loginom_dock_action_run"
            ? {}
            : { operationId: loginom?.operationId ?? input?.operation_id, operation, node: loginom?.node?.guid }),
        })
        if (operation && loginom?.state === "running") pending.set(operation, observed)
      }
      if (
        !loginom ||
        loginom.state !== "settled" ||
        (part.state.status !== "completed" && part.state.status !== "error")
      )
        continue

      if (operation && loginom.status === "NOT_APPLIED" && loginom.step?.outcome === "not_applied")
        refused.add(operation)
      const { operationId, attempt, node, status, receiptWindow } = loginom
      for (const evidence of loginom.evidence ?? []) {
        if (evidence.kind !== "executed" && status !== "SUCCEEDED") continue
        const saveEvidence = ["saved", "reopenedGraphRead", "savedFilePresence", "savedFileRead"].includes(evidence.kind)
        if (saveEvidence) {
          if (!saveAdmission || !receiptWindow || saveAdmission !== saveKey(operationId, receiptWindow)) continue
        } else {
          observed.add(evidence.kind)
          if (operation && !wanted.length) pending.get(operation)?.add(evidence.kind)
        }
        const key = JSON.stringify([
          (saveEvidence ? saveAdmission : receiptWindow?.runtimeId) ?? receipt?.generation,
          evidence.kind,
          ...(evidence.kind === "executed"
            ? [evidence.executionId]
            : [operationId, attempt, evidence.kind === "tableRead" ? evidence.portGuid : null]),
        ])
        const fact = {
          evidence,
          // The HTTP response codec refuses a key set to undefined, so a receipt field it lacks stays absent.
          source: {
            operationId,
            ...(attempt === undefined ? {} : { attempt }),
            ...reference,
            ...(node === undefined ? {} : { nodeGuid: node.guid }),
          },
        }
        if (!facts.has(key))
          facts.set(key, { order: receiptWindow, saveAdmission: saveEvidence ? saveAdmission : undefined, fact })
        if (
          evidence.kind === "saved" &&
          saveAdmission &&
          saveRequest?.original === false &&
          part.name === "loginom_dock_operation_inspect"
        ) {
          // Runtime adds the window to a Save receipt only after matching the native path and active identity to
          // the admission. The projected path may be masked or shortened by then.
          const pathBound = loginom.kind === "save"
          const candidates = inspections.get(saveAdmission) ?? []
          if (!candidates.some((candidate) => candidate.pathBound === pathBound && candidate.path === evidence.path)) {
            candidates.push({ path: evidence.path, pathBound, fact: { ...fact, saveConfirmedLater: true } })
            inspections.set(saveAdmission, candidates)
          }
        }
      }
    }
  }

  const savesWithExistingFile = new Set<string>()
  const entries = [...facts.values()].filter(({ fact, saveAdmission }) => {
    if (!saveAdmission) return true
    const observed = saveAttempts.get(saveAdmission)
    if (!observed) return false
    const { evidence } = fact
    observed.add(evidence.kind)
    if (evidence.kind === "savedFilePresence" && evidence.fileExists === true) savesWithExistingFile.add(saveAdmission)
    return true
  })
  const saves = entries
    .filter(({ fact, order }) => fact.evidence.kind === "saved" && order !== undefined)
    .sort((left, right) => (right.order?.confirmedSequence ?? 0) - (left.order?.confirmedSequence ?? 0))
  const confirmedSave = (admission: string | undefined) =>
    admission !== undefined &&
    savesWithExistingFile.has(admission) &&
    saveAttempts.get(admission)?.has("reopenedGraphRead") === true
  const visible = entries.filter(
    ({ fact, saveAdmission }) => fact.evidence.kind !== "savedFileRead" || confirmedSave(saveAdmission),
  )
  const linked = visible.map(({ fact, order, saveAdmission }): typeof summaryFact.Type => {
    if (fact.evidence.kind === "saved" && confirmedSave(saveAdmission)) return { ...fact, savePathConfirmed: true }
    if (fact.evidence.kind !== "executed" || !order) return fact
    for (const save of saves) {
      if (save.order?.runtimeId !== order.runtimeId || save.order.documentId !== order.documentId) continue
      const timing =
        order.confirmedSequence < save.order.startSequence
          ? "before"
          : order.startSequence > save.order.confirmedSequence
            ? "after"
            : undefined
      if (timing) return { ...fact, relativeToSave: { timing, source: save.fact.source } }
    }
    return fact
  })
  // A step released by a recovery, or whose node a later apply set up, is no longer a launch left unconfirmed.
  const calls = messages.slice(start + 1).flatMap((message) =>
    message.type !== "assistant"
      ? []
      : (message.content ?? []).flatMap((part) => {
          if (part.type !== "tool" || part.state.status !== "completed") return []

          return [
            {
              messageID: message.id,
              tool: {
                type: "tool" as const,
                id: part.id,
                name: part.name,
                state: {
                  status: "completed" as const,
                  input: Option.getOrElse(decodeRecord(part.state.input), () => ({})),
                  metadata: Option.getOrElse(decodeRecord(part.state.metadata), () => ({})),
                },
              },
            },
          ]
        }),
  )
  const behind = (attempt: (typeof attempts)[number]) => {
    const from = calls.findIndex(
      (call) => call.messageID === attempt.call.messageID && call.tool.id === attempt.call.toolCallID,
    )

    return calls.slice(from + 1).some((call) => {
      const settled = settlement(call.tool)

      if (!settled) return false

      if (call.tool.name === "loginom_dock_operation_recover") return settled.operation === attempt.operationId

      // Only a step that brought nothing back can be done again by another one.
      return !!attempt.node && settled.node === attempt.node && attempt.observed.size === 0
    })
  }
  const notVerified: (typeof gap.Type)[] = []
  // Nothing was started and nothing changed by a refused attempt, so no check of it is missing.
  for (const attempt of attempts.filter((item) => !(item.operation && refused.has(item.operation)) && !behind(item)))
    for (const check of attempt.checks)
      if (!attempt.observed.has(check))
        notVerified.push({ reason: checks[check], status: "unconfirmed", call: attempt.call })
  for (const { evidence, source } of linked) {
    if (evidence.kind === "tableRead" && evidence.rowsRead < evidence.rowCount)
      notVerified.push({
        reason: "unreadTableRows",
        status: "unconfirmed",
        call: { messageID: source.messageID, toolCallID: source.toolCallID },
      })
  }
  for (const [check, reason] of Object.entries(checks)) {
    // A read omitted from the card still counts as an observed receipt.
    if (entries.some(({ fact }) => fact.evidence.kind === check)) continue
    if (attempts.some((attempt) => attempt.checks.some((wanted) => wanted === check))) continue
    notVerified.push({ reason, status: "notRequested" })
  }
  notVerified.push({ reason: "noSavedVersionExecutionReceipt", status: "notRequested" })
  for (const admission of saveAttempts.keys()) inspections.delete(admission)
  return { report: { facts: linked, notVerified }, inspections }
}
