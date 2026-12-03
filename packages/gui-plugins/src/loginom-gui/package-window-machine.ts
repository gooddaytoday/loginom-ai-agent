import type { PackageSnapshot } from "@loginom-ai-agent/loginom-agent/package-state-contract"

type Snapshot = typeof PackageSnapshot.Type

type State =
  | { type: "loading" | "unavailable" }
  | { type: "fresh"; snapshot: Snapshot; observedAt: number }
  | { type: "stale"; snapshot: Snapshot; observedAt: number }

export const initial: State = { type: "loading" }

export function updatePackage(state: State, value: Snapshot | undefined, now: number): State {
  if (value && value.open !== null) {
    return value.staleForSeconds === null
      ? { type: "fresh", snapshot: value, observedAt: now }
      : { type: "stale", snapshot: value, observedAt: now - value.staleForSeconds * 1000 }
  }

  if ("snapshot" in state)
    return {
      ...state,
      type: "stale",
      snapshot: value?.lastSave ? { ...state.snapshot, lastSave: value.lastSave } : state.snapshot,
    }

  return { type: "unavailable" }
}

export function savedState(snapshot: Snapshot) {
  if (snapshot.modified === true || !snapshot.path) return "package.unsaved"

  if (snapshot.modified === false) return "package.saved"

  return "package.unknown"
}

export function lastSave(snapshot: Snapshot) {
  if (snapshot.lastSave && (!snapshot.open || snapshot.lastSave.path === snapshot.path)) return snapshot.lastSave
}

type CopyState = { type: "idle" } | { type: "copying"; attempt: object } | { type: "disposed" }

type CopyEvent =
  | { type: "start" | "settled"; attempt: object }
  | { type: "disposed" }

export const initialCopy: CopyState = { type: "idle" }

export function copyAttempt(state: CopyState) {
  if (state.type === "copying") return state.attempt
}

export function transitionCopy(state: CopyState, event: CopyEvent): CopyState {
  if (event.type === "disposed" && state.type !== "disposed") return { type: "disposed" }

  if (event.type === "start" && state.type === "idle") return { type: "copying", attempt: event.attempt }

  if (event.type === "settled" && copyAttempt(state) === event.attempt) return initialCopy

  return state
}
