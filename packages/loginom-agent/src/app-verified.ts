import { Option, Schema } from "effect"
import { Definition, type gap, Report, request, type summaryFact } from "./app-verified-contract"
import { decodeLoginomMetadata, type LoginomMetadata } from "./loginom-metadata"

const schema = (value: typeof request | typeof Report) =>
  Schema.toJsonSchemaDocument(value, { referencePolicy: () => undefined }).schema

export const appVerifiedRpc = {
  id: Definition.id,
  methods: { summary: { input: schema(request), output: schema(Report) } },
  events: {},
} as const

const decodeRequest = Schema.decodeUnknownSync(request)
const decodeReceipt = Schema.decodeUnknownOption(Schema.Struct({ generation: Schema.Int, loginom: Schema.Unknown }))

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
  turn(input: { sessionID: string; promptID: string }): Promise<readonly Message[]>
}

const unavailable = (): typeof Report.Type => ({
  facts: [],
  notVerified: [{ reason: "promptUnavailable", status: "unconfirmed" }],
})

export function appVerifiedHandler(sessions: SummarySessions, ownsSession: (sessionID: string) => Promise<boolean>) {
  return async (value: unknown) => {
    const { sessionID, promptID } = decodeRequest(value)
    if (!(await ownsSession(sessionID))) return unavailable()
    return appVerifiedSummary(await sessions.turn({ sessionID, promptID }), promptID)
  }
}

export function appVerifiedSummary(messages: readonly Message[], promptID: string): typeof Report.Type {
  const start = messages.findIndex((message) => message.type === "user" && message.id === promptID)
  if (start === -1) return unavailable()

  const requested = new Set<typeof gap.Type.reason>()
  const facts = new Map<
    string,
    {
      fact: typeof summaryFact.Type
      window?: LoginomMetadata["receiptWindow"]
    }
  >()
  for (const message of messages.slice(start + 1)) {
    if (message.type === "user") break
    if (message.type !== "assistant") continue
    for (const part of message.content ?? []) {
      if (part.type !== "tool" || !part.name.startsWith("loginom_dock_") || part.state.status === "streaming") continue
      const input = part.state.input
      if (typeof input === "object" && input !== null) {
        if (part.name === "loginom_dock_node_apply") {
          if ("finish" in input && input.finish === "execute") requested.add("noExecutionReceipt")
          if (
            "read" in input &&
            typeof input.read === "object" &&
            input.read !== null &&
            "ports" in input.read &&
            Array.isArray(input.read.ports) &&
            input.read.ports.length
          )
            requested.add("noTableReadReceipt")
        } else if (part.name === "loginom_dock_node_read") {
          if (!("kind" in input) || (input.kind !== "source" && input.kind !== "context"))
            requested.add("noTableReadReceipt")
          if ("execution" in input && input.execution === "execute") requested.add("noExecutionReceipt")
        } else if (part.name === "loginom_dock_action_run" && "action_key" in input) {
          if (input.action_key === "package.save_as" || input.action_key === "package.save_checkpoint")
            requested.add("noSaveReceipt")
          if (input.action_key === "package.save_as") requested.add("noReopenedGraphReadReceipt")
        }
      }
      if (part.state.status !== "completed" && part.state.status !== "error") continue
      const receipt = Option.getOrUndefined(decodeReceipt(part.state.metadata))
      if (!receipt) continue
      const loginom = decodeLoginomMetadata(receipt.loginom)
      if (loginom?.state !== "settled") continue
      const { operationId, attempt, node, status, receiptWindow } = loginom
      for (const evidence of loginom.evidence ?? []) {
        if (evidence.kind !== "executed" && status !== "SUCCEEDED") continue
        const key = JSON.stringify([
          receiptWindow?.runtimeId ?? receipt.generation,
          evidence.kind,
          ...(evidence.kind === "executed"
            ? [evidence.executionId]
            : [operationId, attempt, evidence.kind === "tableRead" ? evidence.portGuid : null]),
        ])
        if (!facts.has(key))
          facts.set(key, {
            window: receiptWindow,
            fact: {
              evidence,
              source: { operationId, attempt, messageID: message.id, toolCallID: part.id, nodeGuid: node?.guid },
            },
          })
      }
    }
  }

  const entries = [...facts.values()]
  const saves = entries
    .filter(({ fact, window }) => fact.evidence.kind === "saved" && window !== undefined)
    .sort((left, right) => (right.window?.confirmedSequence ?? 0) - (left.window?.confirmedSequence ?? 0))
  const linked = entries.map((entry): typeof summaryFact.Type => {
    const { fact, window } = entry
    if (fact.evidence.kind !== "executed" || !window) return fact
    for (const save of saves) {
      if (save.window?.runtimeId !== window.runtimeId || save.window.documentId !== window.documentId) continue
      const timing =
        window.confirmedSequence < save.window.startSequence
          ? "before"
          : window.startSequence > save.window.confirmedSequence
            ? "after"
            : undefined
      if (timing) return { ...fact, relativeToSave: { timing, source: save.fact.source } }
    }
    return fact
  })
  const observed = new Set(linked.map(({ evidence }) => evidence.kind))
  const notVerified: (typeof gap.Type)[] = []
  const missing = (reason: typeof gap.Type.reason) =>
    notVerified.push({ reason, status: requested.has(reason) ? "unconfirmed" : "notRequested" })
  if (!observed.has("tableRead")) missing("noTableReadReceipt")
  if (linked.some(({ evidence }) => evidence.kind === "tableRead" && evidence.rowsRead < evidence.rowCount))
    notVerified.push({ reason: "unreadTableRows", status: "unconfirmed" })
  if (!observed.has("executed")) missing("noExecutionReceipt")
  if (!observed.has("saved")) missing("noSaveReceipt")
  if (!observed.has("reopenedGraphRead")) missing("noReopenedGraphReadReceipt")
  missing("noSavedVersionExecutionReceipt")
  return { facts: linked, notVerified }
}
