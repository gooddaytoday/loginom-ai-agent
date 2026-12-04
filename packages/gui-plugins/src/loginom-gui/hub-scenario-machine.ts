import type { HubScenarioPreview } from "@loginom-ai-agent/loginom-agent/hub-catalog"
import { Option, Schema } from "effect"
import type { RemotePackageSelection } from "./contract"
import type { Connection } from "./package-rpc"

export type ScenarioReview = { preview: HubScenarioPreview; connection: Connection }

type Failure = "preview" | "connection" | "changed" | "withdrawn" | "nameTaken" | "sessionLimit" | "agentIncompatible"

export type ScenarioState =
  | { type: "idle" | "disposed" }
  | { type: "loading"; attempt: symbol }
  | { type: "review"; review: ScenarioReview; confirmed: boolean }
  | { type: "opening" | "checking"; review: ScenarioReview; attempt: symbol }
  | { type: "uncertain"; review: ScenarioReview; checkFailed: boolean }
  | { type: "checked"; review: ScenarioReview; occupied: boolean }
  | { type: "failed"; reason: Failure; review?: ScenarioReview }
  | { type: "opened"; selection: RemotePackageSelection }

type ScenarioEvent =
  | { type: "load" | "open" | "check"; attempt: symbol }
  | { type: "loaded"; attempt: symbol; review: ScenarioReview; pending: boolean }
  | { type: "confirmed"; confirmed: boolean }
  | { type: "failed"; attempt: symbol; reason: Failure | "uncertain" }
  | { type: "opened"; attempt: symbol; selection: RemotePackageSelection }
  | { type: "checked"; attempt: symbol; occupied: boolean }
  | { type: "checkFailed"; attempt: symbol }
  | { type: "dispose" }

export function scenarioView(state: ScenarioState) {
  const review = "review" in state ? state.review : undefined

  const confirmation = state.type === "review" && review?.preview.compatibility?.supported !== false
    ? state.confirmed
    : state.type === "opening" ? true : undefined

  const status: "loading" | "checking" | "absent" | undefined = state.type === "loading" ? "loading"
    : state.type === "checking" ? "checking"
    : state.type === "checked" && !state.occupied ? "absent" : undefined

  const error: Failure | "uncertain" | "checkFailed" | "occupied" | undefined = state.type === "failed" ? state.reason
    : state.type === "uncertain" ? state.checkFailed ? "checkFailed" : "uncertain"
    : state.type === "checked" && state.occupied ? "occupied" : undefined

  return {
    review,
    confirmation,
    canOpen: state.type === "review" && confirmation === true,
    canCheck: state.type === "uncertain",
    canRetry: (state.type === "failed" && state.reason !== "agentIncompatible") || (state.type === "checked" && !state.occupied),
    busy: state.type === "opening",
    status,
    error,
  }
}

export function transitionScenario(state: ScenarioState, event: ScenarioEvent): ScenarioState {
  switch (event.type) {
    case "dispose":
      return { type: "disposed" }
    case "load":
      return state.type === "idle" || scenarioView(state).canRetry ? { type: "loading", attempt: event.attempt } : state
    case "loaded":
      if (state.type !== "loading" || state.attempt !== event.attempt) return state

      return event.pending
        ? { type: "uncertain", review: event.review, checkFailed: false }
        : { type: "review", review: event.review, confirmed: false }
    case "confirmed":
      return state.type === "review" ? { ...state, confirmed: event.confirmed } : state
    case "open":
      return state.type === "review" && scenarioView(state).canOpen
        ? { type: "opening", review: state.review, attempt: event.attempt }
        : state
    case "failed":
      if ((state.type !== "loading" && state.type !== "opening") || state.attempt !== event.attempt) return state

      if (event.reason === "uncertain")
        return state.type === "opening" ? { type: "uncertain", review: state.review, checkFailed: false } : state

      return { type: "failed", reason: event.reason, ...(state.type === "opening" && { review: state.review }) }
    case "opened":
      return state.type === "opening" && state.attempt === event.attempt
        ? { type: "opened", selection: event.selection }
        : state
    case "check":
      return state.type === "uncertain" ? { type: "checking", review: state.review, attempt: event.attempt } : state
    case "checkFailed":
      return state.type === "checking" && state.attempt === event.attempt
        ? { type: "uncertain", review: state.review, checkFailed: true }
        : state
    case "checked":
      return state.type === "checking" && state.attempt === event.attempt
        ? { type: "checked", review: state.review, occupied: event.occupied }
        : state
  }
}

const decodeError = Schema.decodeUnknownOption(Schema.Struct({ type: Schema.String, data: Schema.optionalKey(Schema.Unknown) }))

// SAFETY: Validate the caught RPC error before inspecting its fields.
// oxlint-disable-next-line anti-slop/no-unknown-parameters
export function scenarioOpenFailure(input: unknown): Failure | "uncertain" {
  const error = Option.getOrUndefined(decodeError(input))

  switch (error?.type) {
    case "revoked": return "withdrawn"
    case "connection_changed": return "changed"
    case "name_taken": return "nameTaken"
    case "session_limit": return "sessionLimit"
    case "incompatible": return error.data === "agent" ? "agentIncompatible" : "preview"
    case "preview":
    case "invalid":
    case "blocked": return "preview"
    default: return "uncertain"
  }
}
