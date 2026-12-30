import type { WriteCallRef } from "@loginom-ai-agent/loginom-host/step-state"
import type { SessionMessage } from "@opencode/schema/session-message"

type BlockingFile = typeof WriteCallRef.Type

type Attempt = { attempt: string; requestID: SessionMessage.ID }

export type State =
  | { kind: "ready"; requestID?: SessionMessage.ID; error?: "check" | "send"; blockingFile?: BlockingFile }
  | ({ kind: "checking" | "sending" } & Attempt)
  | { kind: "submitted" | "disposed" }

export type Event =
  | ({ type: "start" } & Attempt)
  | { type: "checked"; attempt: string; result: "ready" | "blocked" | "cancelled"; blockingFile?: BlockingFile }
  | { type: "sent"; attempt: string; ok: boolean }
  | { type: "disposed" }

export function transition(state: State, event: Event): State {
  switch (event.type) {
    case "start":
      return state.kind === "ready"
        ? { kind: "checking", attempt: event.attempt, requestID: state.requestID ?? event.requestID }
        : state
    case "checked":
      if (state.kind !== "checking" || state.attempt !== event.attempt) return state

      if (event.result === "ready") return { ...state, kind: "sending" }

      return {
        kind: "ready",
        requestID: state.requestID,
        error: event.result === "blocked" ? "check" : undefined,
        ...(event.result === "blocked" && event.blockingFile && { blockingFile: event.blockingFile }),
      }
    case "sent":
      if (state.kind !== "sending" || state.attempt !== event.attempt) return state

      return event.ok ? { kind: "submitted" } : { kind: "ready", requestID: state.requestID, error: "send" }
    case "disposed":
      return { kind: "disposed" }
  }
}

export function interruptionView(state: State) {
  return {
    enabled: state.kind === "ready",
    error: state.kind === "ready" ? state.error : undefined,
    checking: state.kind === "checking",
    ...(state.kind === "ready" && state.blockingFile && { blockingFile: state.blockingFile }),
  }
}
