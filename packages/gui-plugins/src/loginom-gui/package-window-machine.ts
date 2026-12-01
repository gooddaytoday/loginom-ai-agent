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
