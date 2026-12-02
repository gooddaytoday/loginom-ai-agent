type State = { type: "ready" } | { type: "saving" } | { type: "failed" } | { type: "disposed" }

type Event = { type: "submit" } | { type: "settled"; saved: boolean } | { type: "dispose" }

type SaveTransition = { state: State; close?: true }

export const initialSave: State = { type: "ready" }

export function saveView(state: State) {
  return {
    canSubmit: state.type === "ready" || state.type === "failed",
    saving: state.type === "saving",
    failed: state.type === "failed",
  }
}

export function transitionSave(state: State, event: Event): SaveTransition {
  if (state.type === "disposed") return { state }

  if (event.type === "dispose") return { state: { type: "disposed" } }

  if (event.type === "submit" && saveView(state).canSubmit) return { state: { type: "saving" } }

  if (event.type !== "settled" || state.type !== "saving") return { state }

  return event.saved ? { state: initialSave, close: true } : { state: { type: "failed" } }
}
