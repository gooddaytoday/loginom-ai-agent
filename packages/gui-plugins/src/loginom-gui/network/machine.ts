import type { Mode, SaveModeResult, SaveResult, Status } from "@loginom-ai-agent/loginom-host/network-settings-rpc"

type Issue = Exclude<SaveResult, "saved"> | "unconfirmed"

type ModeIssue = Exclude<SaveModeResult, "saved">

type Form = { status: Status; draft: string; modeIssue?: ModeIssue }

export type State = { attempt: number } & (
  | { type: "loading" | "unavailable" | "disposed" }
  | ({ type: "ready"; issue?: Issue } & Form)
  | ({ type: "saving" | "reconciling"; port: number } & Form)
  | ({ type: "saving-mode" | "reconciling-mode"; mode: Mode } & Form)
)

type Event =
  | { type: "target"; available: boolean }
  | { type: "dispose" }
  | { type: "loaded"; attempt: number; status?: Status }
  | { type: "edit"; draft: string }
  | { type: "save" }
  | { type: "saved"; attempt: number; result?: SaveResult }
  | { type: "save-mode"; mode: Mode }
  | { type: "mode-saved"; attempt: number; result?: SaveModeResult }

export type Command =
  | { type: "status"; attempt: number }
  | { type: "save"; attempt: number; port: number }
  | { type: "save-mode"; attempt: number; mode: Mode }
  | { type: "cancel" }

export const initial: State = { type: "loading", attempt: 0 }

type Transition = { state: State; command?: Command }

export function transition(state: State, event: Event): Transition {
  if (state.type === "disposed") return { state }
  const { attempt } = state

  switch (event.type) {
    case "dispose":
      return { state: { type: "disposed", attempt }, command: { type: "cancel" } }
    case "target":
      return event.available
        ? { state: { type: "loading", attempt: attempt + 1 }, command: { type: "status", attempt: attempt + 1 } }
        : { state: { type: "unavailable", attempt: attempt + 1 }, command: { type: "cancel" } }
    case "loaded": {
      if (event.attempt !== attempt) return { state }
      const { status } = event

      if (state.type === "reconciling") {
        if (status?.port?.saved === state.port) {
          return { state: { type: "ready", attempt, status, draft: String(state.port) } }
        }

        return {
          state: { type: "ready", attempt, status: status ?? state.status, draft: state.draft, issue: "unconfirmed" },
        }
      }

      if (state.type === "reconciling-mode") {
        const observed = status ?? state.status
        const failure = observed.network?.locked ? "managed" : "unavailable"
        const modeIssue = observed.network?.preference === state.mode ? undefined : failure

        return { state: { type: "ready", attempt, status: observed, draft: state.draft, modeIssue } }
      }

      if (state.type !== "loading") return { state }

      return event.status
        ? { state: { type: "ready", attempt, status: event.status, draft: String(event.status.port?.saved ?? "") } }
        : { state: { type: "unavailable", attempt } }
    }

    case "edit":
      return state.type === "ready" ? { state: { ...state, draft: event.draft, issue: undefined } } : { state }
    case "save": {
      if (state.type !== "ready" || !state.status.port?.editable) return { state }
      const port = Number(state.draft)

      if (!/^\d+$/.test(state.draft) || port < 1 || port > state.status.port.maximum)
        return { state: { ...state, issue: "invalid" } }

      if (port === state.status.port.saved) return { state }

      return {
        state: { type: "saving", attempt: attempt + 1, status: state.status, draft: state.draft, port },
        command: { type: "save", attempt: attempt + 1, port },
      }
    }

    case "save-mode": {
      if (state.type !== "ready") return { state }
      const { network } = state.status

      if (!network || network.locked || event.mode === (network.preference ?? network.mode)) return { state }

      const next = attempt + 1
      return {
        state: { ...state, type: "saving-mode", attempt: next, mode: event.mode, modeIssue: undefined },
        command: { type: "save-mode", attempt: next, mode: event.mode },
      }
    }

    case "mode-saved": {
      if (state.type !== "saving-mode" || event.attempt !== attempt) return { state }
      const { draft, mode, status } = state

      if (!event.result || event.result === "managed") {
        const next = attempt + 1
        return {
          state: { ...state, type: "reconciling-mode", attempt: next },
          command: { type: "status", attempt: next },
        }
      }

      if (event.result !== "saved") return { state: { type: "ready", attempt, draft, status, modeIssue: event.result } }

      const network = status.network && { ...status.network, mode, preference: mode }

      return { state: { type: "ready", attempt, draft, status: { ...status, network } } }
    }

    case "saved": {
      if (state.type !== "saving" || event.attempt !== attempt) return { state }
      const { status, draft } = state

      if (event.result === undefined) {
        return {
          state: { ...state, type: "reconciling", attempt: attempt + 1 },
          command: { type: "status", attempt: attempt + 1 },
        }
      }

      if (event.result !== "saved") return { state: { type: "ready", attempt, status, draft, issue: event.result } }

      return {
        state: {
          type: "ready",
          attempt,
          draft: String(state.port),
          status: { ...status, port: status.port && { ...status.port, saved: state.port } },
        },
      }
    }
  }
}
