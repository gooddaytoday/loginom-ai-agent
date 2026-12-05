export type HubConfirmation = { type: "idle" | "failed" | "done" | "disposed" } | { type: "pending"; attempt: symbol }

type Event = { type: "confirm" | "done" | "failed"; attempt: symbol } | { type: "dispose" }

export function transitionHubConfirmation(state: HubConfirmation, event: Event): HubConfirmation {
  if (event.type === "dispose") return { type: "disposed" }

  if (event.type === "confirm")
    return state.type === "idle" || state.type === "failed" ? { type: "pending", attempt: event.attempt } : state

  return state.type === "pending" && state.attempt === event.attempt ? { type: event.type } : state
}

export function hubConfirmationView(state: HubConfirmation) {
  return { canConfirm: state.type === "idle" || state.type === "failed", failed: state.type === "failed" }
}
