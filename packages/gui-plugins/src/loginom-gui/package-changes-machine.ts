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
  | { kind: "pendingUndo"; path: string }
  | { kind: "pendingReplace"; selection: Replacement }
  | { kind: "pendingRestore"; backupPath: string }

export type Replacement = { sourcePath: string; fingerprint: string }
export type Action = "save" | "checkSave" | "undo" | "replace" | "restore" | "discard"
type Failure = "busy" | "exists" | "forbidden" | "noCopy" | "stale" | "unconfirmed" | "notApplied" | "tooLarge"
export type State = { outcome: Outcome; openFailed?: boolean } & (
  | { kind: "loading" }
  | { kind: "ready" | "opening"; failure?: Failure }
  | { kind: "working"; action: Action }
)

type Event =
  | { kind: "start"; action: Action }
  | { kind: "cancel" }
  | { kind: "failure"; failure: Failure; replacement?: Replacement }
  | { kind: "success"; outcome: Outcome }
  | { kind: "loaded"; outcome: Outcome }
  | { kind: "open" }
  | { kind: "opened"; ok: boolean }

export const initial: State = { kind: "loading", outcome: { kind: "unavailable" } }

export function canRecover(outcome: Outcome, action?: Action) {
  return (outcome.kind === "pendingSave" && action === "checkSave") ||
    (outcome.kind === "pendingDiscard" && action === "discard") ||
    (outcome.kind === "pendingUndo" && action === "undo") ||
    (outcome.kind === "pendingReplace" && action === "replace") ||
    (outcome.kind === "pendingRestore" && action === "restore")
}

export function transition(state: State, event: Event): State {
  if (state.kind === "loading") return event.kind === "loaded" ? { kind: "ready", outcome: event.outcome } : state
  if (state.kind === "opening") {
    return event.kind === "opened" ? { ...state, kind: "ready", openFailed: !event.ok } : state
  }
  if (event.kind === "open") return state.kind === "ready" ? { ...state, kind: "opening", openFailed: false } : state
  if (event.kind === "start") {
    if (state.kind !== "ready" || state.failure === "stale" ||
        (state.failure === "unconfirmed" && !canRecover(state.outcome, event.action))) return state
    const outcome = state.outcome.kind
    const allowed =
      (outcome === "draft" && ["save", "replace", "discard"].includes(event.action)) ||
      (outcome === "saved" && ["undo", "replace"].includes(event.action)) ||
      canRecover(state.outcome, event.action) ||
      (outcome === "replaced" && event.action === "restore")
    return allowed ? { kind: "working", outcome: state.outcome, action: event.action, openFailed: state.openFailed } : state
  }
  if (state.kind !== "working") return state
  const ready = { kind: "ready" as const, outcome: state.outcome, openFailed: state.openFailed }
  if (event.kind === "success") return { ...ready, outcome: event.outcome }
  if (event.kind === "failure") {
    let outcome = state.outcome
    if (event.failure === "unconfirmed") {
      if (state.action === "save") outcome = { kind: "pendingSave" }
      if (state.action === "discard" && outcome.kind !== "pendingDiscard") outcome = { kind: "pendingDiscard", recorded: false }
      if (state.action === "undo" && outcome.kind === "saved") outcome = { kind: "pendingUndo", path: outcome.path }
      if (state.action === "replace" && event.replacement)
        outcome = { kind: "pendingReplace", selection: event.replacement }
      if (state.action === "restore" && outcome.kind === "replaced")
        outcome = { kind: "pendingRestore", backupPath: outcome.backupPath }
    }
    return { ...ready, outcome, failure: event.failure }
  }
  return event.kind === "cancel" ? ready : state
}
