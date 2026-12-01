export type Outcome =
  | { kind: "draft" }
  | { kind: "saved"; path: string; name: string; fingerprint?: string }
  | { kind: "replaced"; path: string; backupPath: string }
  | { kind: "restored"; path: string }
  | { kind: "discarded" }
  | { kind: "stale" }
  | { kind: "unavailable" }
  | { kind: "pendingDiscard"; recorded: boolean }
  | { kind: "pendingSave" }

export type Action = "save" | "checkSave" | "undo" | "replace" | "restore" | "discard"
type Failure = "busy" | "exists" | "forbidden" | "noCopy" | "stale" | "unconfirmed" | "notApplied" | "tooLarge"
export type State =
  | { kind: "ready"; outcome: Outcome; failure?: Failure }
  | { kind: "working"; outcome: Outcome; action: Action }

type Event =
  | { kind: "start"; action: Action }
  | { kind: "cancel" }
  | { kind: "failure"; failure: Failure }
  | { kind: "success"; outcome: Outcome }
  | { kind: "loaded"; outcome: Outcome }

export const initial: State = { kind: "ready", outcome: { kind: "unavailable" } }

export function canRecover(outcome: Outcome, action?: Action) {
  return (outcome.kind === "pendingSave" && action === "checkSave") ||
    (outcome.kind === "pendingDiscard" && action === "discard")
}

export function transition(state: State, event: Event): State {
  if (event.kind === "loaded") return { kind: "ready", outcome: event.outcome }
  if (event.kind === "start") {
    if (state.kind !== "ready" || state.failure === "stale" ||
        (state.failure === "unconfirmed" && !canRecover(state.outcome, event.action))) return state
    const outcome = state.outcome.kind
    const allowed =
      (outcome === "draft" && ["save", "replace", "discard"].includes(event.action)) ||
      (outcome === "saved" && ["undo", "replace"].includes(event.action)) ||
      canRecover(state.outcome, event.action) ||
      (outcome === "replaced" && event.action === "restore")
    return allowed ? { kind: "working", outcome: state.outcome, action: event.action } : state
  }
  if (state.kind === "ready") return state
  if (event.kind === "success") return { kind: "ready", outcome: event.outcome }
  if (event.kind === "failure") {
    let outcome = state.outcome
    if (event.failure === "unconfirmed") {
      if (state.action === "save") outcome = { kind: "pendingSave" }
      if (state.action === "discard" && outcome.kind !== "pendingDiscard") outcome = { kind: "pendingDiscard", recorded: false }
    }
    return { kind: "ready", outcome, failure: event.failure }
  }
  return { kind: "ready", outcome: state.outcome }
}
