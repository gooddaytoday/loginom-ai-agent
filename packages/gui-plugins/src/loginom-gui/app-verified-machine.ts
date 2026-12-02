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
