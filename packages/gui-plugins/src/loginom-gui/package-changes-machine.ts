import type { CopyStatus } from "@loginom-ai-agent/loginom-host/package-copy"

export type Outcome =
  | Extract<Status, { kind: "draft" | "saved" | "replaced" | "recovered" }>
  | { kind: "restored"; path: string }
  | { kind: "discarded" }
  | { kind: "stale" }
  | { kind: "unavailable" }
  | { kind: "viewOnly" }
  | { kind: "pendingDiscard"; recorded: boolean }
  | { kind: "pendingSave"; fingerprint?: string }
  | { kind: "pendingUndo"; path: string; recordID: string }
  | { kind: "pendingReplace"; selection: Replacement }
  | { kind: "pendingRestore"; backupPath: string; recordID: string }

type Status = typeof CopyStatus.Type

export type Replacement = Omit<Extract<Status, { action: "replace-original" }>, "action" | "kind">

export type Action = "save" | "checkSave" | "undo" | "replace" | "restore" | "discard"

type Failure = "busy" | "originalBusy" | "exists" | "forbidden" | "saveForbidden" | "noCopy" | "stale" | "unconfirmed" | "notApplied" | "tooLarge" | "preflight" | "notCompared" | "refreshed" | "identityMismatch" | "originalRecovered"

export type State = { outcome: Outcome; openFailed?: boolean } & (
  | { kind: "loading" }
  | { kind: "ready"; failure?: Failure }
  | { kind: "confirming"; action: "replace" | "restore"; failure?: Failure }
  | { kind: "opening"; failure?: Failure; refreshOnCompletion?: true }
  | { kind: "working"; action: Action; refreshOnCompletion?: true }
)

export type Event =
  | { kind: "shown" }
  | { kind: "start"; action: Action }
  | { kind: "confirmed" }
  | { kind: "cancel" }
  | { kind: "failure"; failure: Failure; saveFingerprint?: string }
  | { kind: "success"; outcome: Outcome }
  | { kind: "refresh" }
  | { kind: "loaded"; outcome: Outcome }
  | { kind: "open" }
  | { kind: "opened"; ok: boolean }

export const initial: State = { kind: "loading", outcome: { kind: "unavailable" } }

type ViewerCheck<Owner> = { owner: Owner; outcome: Outcome }

export type ViewerVerification<Owner> =
  | { kind: "unbound" }
  | { kind: "waiting" | "failed" | "verified"; owner: Owner }
  | { kind: "checking"; owner: Owner; check: ViewerCheck<Owner> }

export function verifyViewer<Owner>(
  state: ViewerVerification<Owner>,
  event:
    | { kind: "bind"; owner: Owner }
    | { kind: "check"; check: ViewerCheck<Owner> }
    | { kind: "checked"; check: ViewerCheck<Owner>; outcome: Outcome },
): ViewerVerification<Owner> {
  if (event.kind === "bind") return state.kind === "unbound" ? { kind: "waiting", owner: event.owner } : state

  if (state.kind === "unbound" || state.kind === "verified" || event.check.owner !== state.owner) return state

  if (event.kind === "check") return { kind: "checking", owner: state.owner, check: event.check }

  if (state.kind !== "checking" || state.check !== event.check) return state

  const expected = event.check.outcome
  const actual = event.outcome
  const matches = expected.kind === actual.kind && (!("path" in expected) || "path" in actual && expected.path === actual.path)

  return { kind: matches ? "verified" : "failed", owner: state.owner }
}

// A write whose reply was lost is reloaded as `pending` with the parameters of its exact retry.
export function loadedOutcome(status: Status): Outcome {
  if (status.kind !== "pending") return status

  switch (status.action) {
    case "discard":
      return { kind: "pendingDiscard", recorded: true }
    case "save-version":
      return { kind: "pendingSave", ...(status.fingerprint && { fingerprint: status.fingerprint }) }
    case "undo-save":
      return { kind: "pendingUndo", path: status.path, recordID: status.recordID }
    case "replace-original": {
      const { sourcePath, fingerprint, recordID } = status

      return { kind: "pendingReplace", selection: { sourcePath, fingerprint, ...(recordID && { recordID }) } }
    }

    case "restore-previous":
      return { kind: "pendingRestore", backupPath: status.backupPath, recordID: status.recordID }
  }
}

export function canRecover(outcome: Outcome, action?: Action) {
  return (outcome.kind === "pendingSave" && action === "checkSave") ||
    (outcome.kind === "pendingDiscard" && action === "discard") ||
    (outcome.kind === "pendingUndo" && action === "undo") ||
    (outcome.kind === "pendingReplace" && action === "replace") ||
    (outcome.kind === "pendingRestore" && action === "restore")
}

export function transition(state: State, event: Event): State {
  // The state outlives its card. What an ended action was refused for may be over; an unconfirmed one is still in doubt.
  if (event.kind === "shown")
    return state.kind === "ready" && state.failure !== "unconfirmed" ? { kind: "ready", outcome: state.outcome } : state

  if (event.kind === "refresh") {
    // A status read can precede admission of a write whose response was lost.
    if (
      (state.kind === "ready" || state.kind === "opening") &&
      (state.failure === "unconfirmed" || state.outcome.kind.startsWith("pending"))
    ) return state

    if (state.kind === "opening" || state.kind === "working")
      return state.refreshOnCompletion ? state : { ...state, refreshOnCompletion: true }

    return state.kind === "ready" ? initial : state
  }

  if (state.kind === "loading") return event.kind === "loaded" ? { ...state, kind: "ready", outcome: event.outcome } : state

  if (state.kind === "opening") {
    if (event.kind !== "opened") return state
    const openFailed = !event.ok

    return state.refreshOnCompletion
      ? { ...initial, ...(openFailed && { openFailed }) }
      : { kind: "ready", outcome: state.outcome, failure: state.failure, openFailed }
  }

  if (state.kind === "confirming") {
    if (event.kind === "confirmed") {
      return { kind: "working", action: state.action, outcome: state.outcome, openFailed: state.openFailed }
    }

    if (event.kind === "cancel") {
      return { kind: "ready", outcome: state.outcome, failure: state.failure, openFailed: state.openFailed }
    }

    return state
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

    if (!allowed) return state

    if (
      (event.action === "replace" && outcome !== "pendingReplace") ||
      (event.action === "restore" && outcome === "replaced")
    ) {
      return { ...state, kind: "confirming", action: event.action }
    }

    return { kind: "working", outcome: state.outcome, action: event.action, openFailed: state.openFailed }
  }

  if (state.kind !== "working") return state
  const ready = { kind: "ready" as const, outcome: state.outcome, openFailed: state.openFailed }

  if (event.kind === "success") return state.refreshOnCompletion ? initial : { ...ready, outcome: event.outcome }

  if (event.kind === "failure") {
    let outcome = state.outcome

    if (event.failure === "originalRecovered") outcome = { kind: "stale" }

    if (event.failure === "unconfirmed") {
      if (state.action === "save")
        outcome = { kind: "pendingSave", ...(event.saveFingerprint && { fingerprint: event.saveFingerprint }) }

      if (state.action === "discard" && outcome.kind !== "pendingDiscard") outcome = { kind: "pendingDiscard", recorded: false }

      if (state.action === "undo" && outcome.kind === "saved")
        outcome = { kind: "pendingUndo", path: outcome.path, recordID: outcome.recordID }
    }

    return { ...ready, outcome, failure: event.failure }
  }

  return event.kind === "cancel" ? ready : state
}
