import type { UpdaterState } from "@opencode/plugin/gui/updater"
import type { WindowUpdaterState } from "./window-machine"

/**
 * The one update action the settings row and the titlebar pill offer for a state. The window's own check or install
 * shows as running at once, before main reports it, so a second click has nothing to start.
 */
export function updaterAction(state: UpdaterState | undefined, windowState?: WindowUpdaterState) {
  const action = mainAction(state)

  if (windowState?.status === "checking" && action.run === "check") return { label: "action.checking" as const }

  if (windowState?.status === "installing" && action.run === "install") return { label: "action.installing" as const }

  return action
}

function mainAction(state: UpdaterState | undefined) {
  if (!state) return { label: "action.checkNow" as const }

  switch (state.status) {
    case "checking":
      return { label: "action.checking" as const }
    case "downloading":
      return { label: "action.downloading" as const }
    case "ready":
      return { label: "action.installRestart" as const, run: "install" as const }
    case "download-required":
      return { label: "action.download" as const, run: "install" as const }
    case "installing":
      return { label: "action.installing" as const }
    case "disabled":
      return { label: "action.unavailable" as const }
    default:
      return { label: "action.checkNow" as const, run: "check" as const }
  }
}

export function updateStatus(state: UpdaterState | undefined) {
  switch (state?.status) {
    case "disabled":
      return { key: `check.blocked.${state.reason ?? "unavailable"}` as const }
    case "error":
      return { key: state.message === "LOGINOM_UPDATE_SIGNATURE_INVALID" ? "check.signature" as const : "check.failed" as const }
    case "ready":
      return { key: "check.ready" as const, version: state.version }
    case "download-required":
      return { key: "check.manual" as const, version: state.version }
    case "up-to-date":
      return { key: "check.latest" as const }
    default:
      return { key: "check.description" as const }
  }
}
