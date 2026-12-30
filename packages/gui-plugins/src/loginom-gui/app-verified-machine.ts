import type { Report } from "@loginom-ai-agent/loginom-agent/app-verified-contract"
import { loginomStepPhrase } from "./step-phrase"

export type State =
  | { type: "loading" | "failed"; attempt: number }
  | { type: "ready"; report: typeof Report.Type }
  | { type: "disposed" }

export type Event =
  | { type: "retry" | "disposed" }
  | { type: "loaded"; attempt: number; report: typeof Report.Type }
  | { type: "failed"; attempt: number }

export const initialVerification = { type: "loading", attempt: 1 } as const satisfies State

export function verificationAttempt(state: State) {
  return state.type === "loading" ? state.attempt : undefined
}

export function verificationView(state: State) {
  return {
    failed: state.type === "failed",
    report: state.type === "ready" ? state.report : undefined,
  }
}

export function transitionVerification(state: State, event: Event): State {
  switch (event.type) {
    case "disposed":
      return state.type === "disposed" ? state : { type: "disposed" }
    case "retry":
      return state.type === "failed" ? { type: "loading", attempt: state.attempt + 1 } : state
    case "loaded":
    case "failed":
      if (state.type !== "loading" || state.attempt !== event.attempt) return state

      return event.type === "loaded"
        ? { type: "ready", report: event.report }
        : { type: "failed", attempt: event.attempt }
  }
}

/**
 * The one line under an answer, or nothing to say. «ok» is only for a turn whose every check was confirmed and looked
 * at a result; a check that failed, is unknown or did not happen is named instead.
 */
export function verificationVerdict(report: typeof Report.Type, stopped: boolean) {
  const gaps = new Set(report.notVerified.filter((gap) => gap.status === "unconfirmed").map((gap) => gap.reason))
  const evidence = report.facts.map((fact) => fact.evidence)

  if (!evidence.length && !gaps.size) return

  const has = (kind: (typeof evidence)[number]["kind"]) => evidence.some((item) => item.kind === kind)

  if (evidence.some((item) => item.kind === "savedFilePresence" && item.fileExists === false)) return "fileMissing"

  if (evidence.some((item) => item.kind === "savedFileRead" && item.workflowGuidMatch === false)) return "fileDiffers"

  if (gaps.has("promptUnavailable")) return "unavailable"

  if (gaps.has("noExecutionReceipt")) return has("executed") ? "someRuns" : "noRunReceipt"

  if (gaps.has("noSaveReceipt")) return "noSaveReceipt"

  if (gaps.has("noTableReadReceipt")) return "noTableReceipt"

  if (gaps.has("noReopenedGraphReadReceipt")) return "noReopenReceipt"

  if (gaps.has("noSavedFileReadReceipt")) return "noFileReceipt"

  if (evidence.some((item) => item.kind === "savedFilePresence" && item.fileExists === null)) return "fileUnknown"

  if (evidence.some((item) => item.kind === "savedFileRead" && item.workflowGuidMatch === null))
    return "fileNotCompared"

  if (!has("executed") && !has("tableRead")) return "notRun"

  if (!has("tableRead")) return "noTable"

  if (stopped) return

  return gaps.has("unreadTableRows") ? "rows" : "ok"
}

/** Whether the turn was stopped or failed, by its answers or by the marker that closed it. */
export function turnStopped(
  answers: readonly { error?: unknown }[],
  history: readonly { type: string; id: string; outcome?: string }[],
  promptID: string,
) {
  const start = history.findIndex((message) => message.id === promptID)
  const end = start < 0 ? undefined : history.slice(start + 1).find((message) => message.type === "idle")

  return answers.some((answer) => answer.error) || (end !== undefined && end.outcome !== "succeeded")
}

type Fact = (typeof Report.Type)["facts"][number]
type Gap = (typeof Report.Type)["notVerified"][number]

/**
 * What the opened check line lists. A preview of a completed run is worded as a preview, only real gaps are named,
 * and equal lines are one line that keeps every step behind it.
 */
export function verificationList(
  copy: Parameters<typeof loginomStepPhrase>[0],
  locale: string,
  report: typeof Report.Type,
) {
  const runs = new Set(report.facts.flatMap((f) => (f.evidence.kind === "executed" ? [f.evidence.executionId] : [])))
  // Only a confirmed launch of the same execution proves that the calculation covered every row.
  const preview = (fact: Fact) =>
    fact.evidence.kind === "tableRead" &&
    fact.evidence.rowsRead < fact.evidence.rowCount &&
    fact.evidence.executionId !== undefined &&
    runs.has(fact.evidence.executionId)
  const number = new Intl.NumberFormat(locale)
  const plural = new Intl.PluralRules(locale)
  const phrase = (fact: Fact) => {
    const evidence = fact.evidence

    if (fact.saveConfirmedLater) return copy.t("verified.saveConfirmedLater")

    // The file counts every workflow, the reopened screen only one: no second node count.
    if (evidence.kind === "savedFileRead") return copy.t("verified.savedFileReadLine")

    if (evidence.kind !== "tableRead")
      return loginomStepPhrase(copy, evidence, { savePathConfirmed: fact.savePathConfirmed })

    const rowCount = number.format(evidence.rowCount)

    if (preview(fact)) return copy.t("verified.calculatedAll", { rowCount })

    if (evidence.rowsRead === evidence.rowCount) {
      const form = plural.select(evidence.rowCount)

      return copy.t(`verified.fullRead.${form === "one" || form === "few" || form === "many" ? form : "other"}`, {
        rowCount,
      })
    }

    return copy.t(evidence.executionId ? "verified.resultRead" : "verified.tableRead", {
      rowsRead: number.format(evidence.rowsRead),
      rowCount,
    })
  }
  // The calculation first, then what it covered, then what was read; files and saves keep their order after them.
  const rank = (fact: Fact) => {
    if (fact.evidence.kind === "executed") return 0

    if (fact.evidence.kind !== "tableRead") return 3

    return preview(fact) ? 1 : 2
  }

  const lines = new Map<
    string,
    {
      kind: Fact["evidence"]["kind"]
      text: string
      timing?: "before" | "after"
      sources: Fact["source"][]
      timingSources: Fact["source"][]
    }
  >()

  for (const fact of report.facts.toSorted((left, right) => rank(left) - rank(right))) {
    const kind = fact.evidence.kind
    // Runs are one line whatever their scope: only their number is worth saying.
    const text = kind === "executed" ? "" : phrase(fact)
    const timing = fact.relativeToSave?.timing
    const key = JSON.stringify([kind, text, timing])
    const line = lines.get(key) ?? { kind, text, timing, sources: [], timingSources: [] }
    line.sources.push(fact.source)

    if (fact.relativeToSave) line.timingSources.push(fact.relativeToSave.source)
    lines.set(key, line)
  }

  const facts = [...lines.values()].map((line) => ({
    ...line,
    text: line.kind === "executed" ? copy.t("verified.runs", { count: line.sources.length }) : line.text,
    // How many reads stand behind a line about rows says nothing to the person.
    count: line.kind === "executed" || line.kind === "tableRead" || line.sources.length < 2 ? undefined : line.sources.length,
  }))

  // A read whose partial rows are all previews of completed runs leaves nothing unchecked.
  const explained = (gap: Gap) => {
    if (gap.reason !== "unreadTableRows") return false

    const partial = report.facts.filter(
      (fact) =>
        fact.source.messageID === gap.call?.messageID &&
        fact.source.toolCallID === gap.call.toolCallID &&
        fact.evidence.kind === "tableRead" &&
        fact.evidence.rowsRead < fact.evidence.rowCount,
    )

    return partial.length > 0 && partial.every(preview)
  }

  const gaps = new Map<string, NonNullable<Gap["call"]>[]>()

  for (const gap of report.notVerified) {
    if (gap.status !== "unconfirmed" || explained(gap)) continue

    const subject = copy.t(`verified.reason.${gap.reason}`)
    // A run without a receipt beside confirmed ones must not read as the opposite of «Запуск завершён».
    const label =
      gap.reason === "unreadTableRows"
        ? subject
        : gap.reason === "noExecutionReceipt" && runs.size
          ? copy.t("verified.gap.someRuns")
          : copy.t("verified.gap.unconfirmed", { subject })
    const calls = gaps.get(label) ?? []

    if (gap.call) calls.push(gap.call)
    gaps.set(label, calls)
  }

  return { facts, gaps: [...gaps].map(([label, calls]) => ({ label, calls })) }
}
