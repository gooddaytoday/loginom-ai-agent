import type { Issue } from "@loginom-ai-agent/loginom-host/model-server-rpc"
import { Match } from "effect"

type Input = {
  address: string
  key: string
  /** Models of a server that is connected already: it can be saved without finding them again. */
  known?: readonly string[]
}

type Catalog = { models: readonly string[]; selected: string }

export type Failure = {
  /** `modelServerMoved`: the service answered with a fault, but the server works at its new address already. */
  issue?: typeof Issue.Type | "modelServerMoved"
  allowed?: readonly string[]
}

export type State =
  | ({ status: "editing" } & Input & Failure)
  | ({ status: "discovering"; attempt: symbol } & Input)
  | ({ status: "ready" } & Input & Catalog & Failure)
  | ({ status: "saving"; attempt: symbol } & Input & Catalog)
  | { status: "disposed" }

export type Event =
  | { type: "opened"; address: string; models: readonly string[] }
  | { type: "edited"; field: "address" | "key"; value: string }
  | { type: "selected"; model: string }
  | { type: "requested"; action: "discover" | "save"; attempt: symbol }
  | ({ type: "discovered"; attempt: symbol } & Catalog)
  | { type: "stored"; attempt: symbol }
  | ({ type: "settled"; attempt: symbol } & Failure)
  | { type: "disposed" }

export const initial: State = { status: "editing", address: "", key: "" }

export function transition(state: State, event: Event): State {
  if (state.status === "disposed") return state

  if (event.type === "disposed") return { status: "disposed" }
  const { address, key, known } = state
  const input = { address, key, ...(known && { known }) }

  if (state.status === "editing" || state.status === "ready") {
    if (event.type === "opened") return { status: "editing", address: event.address, key, known: event.models }

    if (event.type === "edited") return { status: "editing", ...input, [event.field]: event.value }

    if (event.type === "selected" && state.status === "ready" && state.models.includes(event.model))
      return { ...state, selected: event.model }

    if (event.type !== "requested" || !address.trim()) return state

    if (event.action === "discover") return { status: "discovering", ...input, attempt: event.attempt }

    if (state.status === "ready")
      return { status: "saving", ...input, models: state.models, selected: state.selected, attempt: event.attempt }

    if (known?.[0])
      return { status: "saving", ...input, models: known, selected: known[0], attempt: event.attempt }

    return state
  }

  if (!("attempt" in event) || state.attempt !== event.attempt) return state

  if (state.status === "discovering" && event.type === "discovered")
    return { status: "ready", ...input, models: event.models, selected: event.selected }

  if (state.status === "saving" && event.type === "stored") return { ...state, key: "" }

  if (event.type !== "settled") return state

  const failure: Failure = { issue: event.issue, ...(event.allowed && { allowed: event.allowed }) }

  if (state.status === "saving")
    return { status: "ready", ...input, models: state.models, selected: state.selected, ...failure }

  return { status: "editing", ...input, ...failure }
}

export function view(state: State) {
  return {
    address: state.status === "disposed" ? "" : state.address,
    key: state.status === "disposed" ? "" : state.key,
    models: "models" in state ? state.models : [],
    selected: "selected" in state ? state.selected : "",
    known: "known" in state && !!state.known,
    canSave:
      (state.status === "ready" || (state.status === "editing" && !!state.known?.length)) && !!state.address.trim(),
    busy: Match.value(state.status).pipe(
      Match.when("discovering", () => "discover" as const),
      Match.when("saving", () => "save" as const),
      Match.orElse(() => undefined),
    ),
    issue: "issue" in state ? state.issue : undefined,
    allowed: "allowed" in state ? state.allowed : undefined,
  }
}
