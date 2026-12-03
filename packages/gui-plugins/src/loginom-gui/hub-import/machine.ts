import type { HubBundlePreview, HubInstallation } from "@loginom-ai-agent/loginom-agent/hub-catalog"

export type ImportFailure = "size" | "read" | "invalid" | "expired" | "preview" | "revoked" | "blocked" | "installed"

type Review = { filename: string; preview: HubBundlePreview; accepted: boolean }

export type HubImport =
  | { type: "choose" }
  | { type: "reading" | "checking"; filename: string }
  | ({ type: "review" | "installing" } & Review)
  | { type: "done"; installations: readonly HubInstallation[] }
  | { type: "failed"; filename: string; reason: ImportFailure }

export type ImportEvent =
  | { type: "choose" }
  | { type: "read"; filename: string }
  | { type: "check" }
  | { type: "preview"; preview: HubBundlePreview }
  | { type: "accept"; accepted: boolean }
  | { type: "install" }
  | { type: "done"; installations: readonly HubInstallation[] }
  | { type: "fail"; reason: ImportFailure }

export function requiresAcceptance(preview: HubBundlePreview) {
  return preview.items.some((item) => item.status === "new" && item.card.tier === "community")
}

export function canImport(state: HubImport) {
  return state.type === "review" && !!state.preview.ticket && (state.accepted || !requiresAcceptance(state.preview))
}

export function transitionImport(state: HubImport, event: ImportEvent): HubImport {
  switch (event.type) {
    case "choose":
      return state.type === "review" || state.type === "failed" ? { type: "choose" } : state
    case "read":
      return state.type === "choose" ? { type: "reading", filename: event.filename } : state
    case "check":
      return state.type === "reading" ? { ...state, type: "checking" } : state
    case "preview":
      return state.type === "checking"
        ? { type: "review", filename: state.filename, preview: event.preview, accepted: false }
        : state
    case "accept":
      return state.type === "review" ? { ...state, accepted: event.accepted } : state
    case "install":
      return state.type === "review" && canImport(state) ? { ...state, type: "installing" } : state
    case "done":
      return state.type === "installing" ? { type: "done", installations: event.installations } : state
    case "fail":
      return state.type === "reading" || state.type === "checking" || state.type === "installing"
        ? { type: "failed", filename: state.filename, reason: event.reason }
        : state
  }
}

export function expiresSoon(expires: number, now = Date.now()) {
  return expires - now <= 30 * 86_400_000
}

export function bundleDate(time: number, locale: string) {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(time)
}
