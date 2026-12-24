import type { Mode, SaveModeResult, SaveResult, Status } from "@loginom-ai-agent/loginom-host/network-settings-rpc"

type Issue = Exclude<SaveResult, "saved"> | "unconfirmed"

type ModeIssue = Exclude<SaveModeResult, "saved">

type Form = { status: Status; draft: string; modeIssue?: ModeIssue }

/** Writing the administrator's file waits for the system's window. */
export type LockState = "idle" | "waiting" | "failed"

export type State = { attempt: number } & (
  | { type: "loading" | "unavailable" | "disposed" }
  | ({ type: "ready"; issue?: Issue } & Form)
  | ({ type: "saving" | "reconciling"; port: number } & Form)
  | ({ type: "choosing"; mode: Mode } & Form)
  // The status decides whether the choice of `mode` counts; without one it is a plain reload under the open form.
  | ({ type: "refreshing"; mode?: Mode } & Form)
)

type Event =
  | { type: "target"; available: boolean }
  | { type: "dispose" }
  | { type: "loaded"; attempt: number; status?: Status }
  | { type: "edit"; draft: string }
  | { type: "save" }
  | { type: "saved"; attempt: number; result?: SaveResult }
  | { type: "choose"; mode: Mode }
  | { type: "mode-saved"; attempt: number }
  | { type: "refresh" }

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

      if (state.type === "refreshing") {
        const confirmed = state.mode === undefined || (status?.network?.saved === state.mode && !status.network.managed)
        const modeIssue = confirmed ? undefined : status?.network?.managed ? "managed" : "unavailable"

        return {
          state: {
            type: "ready",
            attempt,
            status: status ?? state.status,
            draft: state.draft,
            ...(modeIssue && { modeIssue }),
          },
        }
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

    case "choose": {
      const network = state.type === "ready" ? state.status.network : undefined

      if (state.type !== "ready" || !network?.selectable || network.managed || network.saved === event.mode)
        return { state }

      const { status, draft } = state

      return {
        state: { type: "choosing", attempt: attempt + 1, status, draft, mode: event.mode },
        command: { type: "save-mode", attempt: attempt + 1, mode: event.mode },
      }
    }

    // Whatever the reply says, or without one, the service's own status tells which mode counts.
    case "mode-saved": {
      if (state.type !== "choosing" || event.attempt !== attempt) return { state }

      return reload(state, state.mode)
    }

    case "refresh":
      return state.type === "ready" ? reload(state) : { state }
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

function reload({ attempt, status, draft }: Form & { attempt: number }, mode?: Mode): Transition {
  return {
    state: { type: "refreshing", attempt: attempt + 1, status, draft, ...(mode && { mode }) },
    command: { type: "status", attempt: attempt + 1 },
  }
}
