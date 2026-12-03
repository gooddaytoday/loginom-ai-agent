export type RevealRequest = { readonly path: string }

export type RevealState =
  | { readonly type: "idle" }
  | { readonly type: "opening"; readonly request: RevealRequest }
  | { readonly type: "disposed" }

export type RevealEvent =
  | { readonly type: "open"; readonly request: RevealRequest }
  | { readonly type: "settled"; readonly request: RevealRequest }
  | { readonly type: "dispose" }

export function transition(state: RevealState, event: RevealEvent): RevealState {
  if (state.type === "disposed") return state

  if (event.type === "dispose") return { type: "disposed" }

  if (event.type === "open" && state.type === "idle") return { type: "opening", request: event.request }

  if (event.type === "settled" && state.type === "opening" && event.request === state.request) return { type: "idle" }

  return state
}

export function canReveal(state: RevealState) {
  return state.type === "idle"
}
