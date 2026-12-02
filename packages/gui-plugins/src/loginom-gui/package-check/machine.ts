import type { CheckReport } from "@loginom-ai-agent/loginom-host/package-check-rpc"
import type { MountedSession } from "@opencode/plugin/gui"

export type CheckConversation = Pick<MountedSession, "id" | "server" | "directory">

type Progress =
  | { kind: "preparing" }
  | { kind: "admitting" | "waiting"; conversation: CheckConversation }

export type State =
  | { kind: "parameters" | "access" | "disposed" }
  | { kind: "running"; attempt: AbortController; progress: Progress }
  | { kind: "stopping"; attempt: AbortController; conversation?: CheckConversation }
  | { kind: "stopped" | "failed" | "unconfirmed"; conversation?: CheckConversation }
  | { kind: "result"; conversation: CheckConversation; report: CheckReport }

export type Event =
  | { type: "next" | "back" | "stop" | "dispose" }
  | { type: "start"; controller: AbortController }
  | { type: "created"; attempt: AbortController; conversation: CheckConversation }
  | { type: "admitted" | "failed"; attempt: AbortController }
  | { type: "finished"; attempt: AbortController; report?: CheckReport }
  | { type: "interrupted"; attempt: AbortController; confirmed: boolean }

export function transition(state: State, event: Event): State {
  if ("attempt" in event && (!("attempt" in state) || state.attempt !== event.attempt)) return state

  switch (event.type) {
    case "next":
      return state.kind === "parameters" ? { kind: "access" } : state
    case "back":
      return state.kind === "access" || notice(state) ? { kind: "parameters" } : state
    case "start":
      return state.kind === "access"
        ? { kind: "running", attempt: event.controller, progress: { kind: "preparing" } }
        : state
    case "created":
      return state.kind === "running" && state.progress.kind === "preparing"
        ? { ...state, progress: { kind: "admitting", conversation: event.conversation } }
        : state
    case "admitted":
      return state.kind === "running" && state.progress.kind === "admitting"
        ? { ...state, progress: { ...state.progress, kind: "waiting" } }
        : state
    case "finished": {
      if (state.kind !== "running" || state.progress.kind !== "waiting") return state
      const { conversation } = state.progress

      return event.report ? { kind: "result", conversation, report: event.report } : { kind: "unconfirmed", conversation }
    }

    case "failed":
      return state.kind === "running"
        ? { kind: "failed", conversation: runningConversation(state) }
        : state
    case "stop":
      return state.kind === "running"
        ? { kind: "stopping", attempt: state.attempt, conversation: runningConversation(state) }
        : state
    case "interrupted":
      return state.kind === "stopping"
        ? { kind: event.confirmed ? "stopped" : "unconfirmed", conversation: state.conversation }
        : state
    case "dispose":
      return { kind: "disposed" }
  }
}

function runningConversation(state: Extract<State, { kind: "running" }>) {
  return state.progress.kind === "preparing" ? undefined : state.progress.conversation
}

export function runningChat(state: State) {
  return state.kind === "running" && state.progress.kind === "waiting" ? state.progress.conversation : undefined
}

export function notice(state: State) {
  if (state.kind === "failed" || state.kind === "stopped" || state.kind === "unconfirmed") {
    return state
  }
}

export function result(state: State) {
  return state.kind === "result" ? state : undefined
}

export function step(state: State) {
  switch (state.kind) {
    case "parameters":
      return 0
    case "access":
      return 1
    case "running":
    case "stopping":
      return 2
    default:
      return 3
  }
}
