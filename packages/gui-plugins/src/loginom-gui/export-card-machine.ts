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

export type DownloadState =
  | { readonly type: "idle" }
  | { readonly type: "downloading"; readonly request: object }
  | { readonly type: "saved"; readonly path: string }
  | { readonly type: "failed" }

export type DownloadEvent =
  | { readonly type: "start"; readonly request: object }
  | { readonly type: "saved"; readonly request: object; readonly path: string }
  | { readonly type: "failed"; readonly request: object }
  | { readonly type: "missing" }

export function download(state: DownloadState, event: DownloadEvent): DownloadState {
  if (event.type === "start") return canDownload(state) ? { type: "downloading", request: event.request } : state

  if (event.type === "missing") return state.type === "saved" ? { type: "idle" } : state

  if (state.type !== "downloading" || state.request !== event.request) return state

  return event.type === "saved" ? { type: "saved", path: event.path } : { type: "failed" }
}

export function canDownload(state: DownloadState) {
  return state.type === "idle" || state.type === "failed"
}
