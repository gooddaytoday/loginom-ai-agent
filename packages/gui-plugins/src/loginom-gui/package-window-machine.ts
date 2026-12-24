import type { PackageSnapshot } from "@loginom-ai-agent/loginom-agent/package-state-contract"
import { getFilename } from "@opencode/util/path"
import type { ListedWindow } from "./package-window-rpc"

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

/**
 * Whether the person could be editing the conversation's scenario by hand. An unread window list counts as yes, so a
 * warning stays when nothing is known.
 */
export function windowInSight(
  windows: readonly { sessionID: string; state: "open" | "minimized" | "busy" }[] | undefined,
  sessionID: string,
) {
  return !windows || windows.some((window) => window.sessionID === sessionID && window.state !== "minimized")
}

/**
 * What a person calls a package: its file without folder and extension. Loginom's own name for an open package is an
 * identifier made from the file name, so it serves only until a path is known.
 */
export function packageTitle(path: string | null | undefined, name?: string | null) {
  if (path) return getFilename(path).replace(/\.lgp$/i, "")

  return name || undefined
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

/** One opening of a conversation's window; a window opened later is another one. */
export const windowOpening = (window: ListedWindow) => `${window.sessionID}:${window.generation}:${window.openedAt}`

/** The next window that has to go with unsaved changes and that the person was not asked about yet. */
export function nextLeavingWindow(windows: readonly ListedWindow[] | undefined, asked: ReadonlySet<string>) {
  return windows?.find((window) => window.leaving && !asked.has(windowOpening(window)))
}
