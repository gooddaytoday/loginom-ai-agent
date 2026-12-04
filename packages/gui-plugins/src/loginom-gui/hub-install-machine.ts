import type { HubInstallation, HubPreview } from "@loginom-ai-agent/loginom-agent/hub-catalog"

type Reviewed = { preview: HubPreview; accepted: boolean }

export type HubInstall =
  | { type: "idle" | "loading" | "failed" | "disposed" }
  | ({ type: "review" | "installing" } & Reviewed)
  | { type: "done"; installation: HubInstallation }

type HubInstallEvent =
  | { type: "load" | "install" | "failed" | "dispose" }
  | { type: "preview"; preview: HubPreview }
  | { type: "consent"; accepted: boolean }
  | { type: "installed"; installation: HubInstallation }

export function transitionHubInstall(state: HubInstall, event: HubInstallEvent): HubInstall {
  if (event.type === "dispose") return { type: "disposed" }

  if (event.type === "load" && (state.type === "idle" || state.type === "failed")) return { type: "loading" }

  if (event.type === "preview" && state.type === "loading")
    return { type: "review", preview: event.preview, accepted: false }

  if (event.type === "consent" && state.type === "review") return { ...state, accepted: event.accepted }

  if (event.type === "install" && state.type === "review" && canInstall(state)) return { ...state, type: "installing" }

  if (event.type === "installed" && state.type === "installing")
    return { type: "done", installation: event.installation }

  if (event.type === "failed" && (state.type === "loading" || state.type === "installing")) return { type: "failed" }

  return state
}

export function canInstall(state: HubInstall) {
  return state.type === "review" && (state.preview.card.tier !== "community" || state.accepted)
}
