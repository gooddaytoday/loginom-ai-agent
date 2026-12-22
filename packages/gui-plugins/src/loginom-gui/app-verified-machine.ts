import type { Report } from "@loginom-ai-agent/loginom-agent/app-verified-contract"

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
