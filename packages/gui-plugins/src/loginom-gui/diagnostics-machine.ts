import type { Network } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
import type { Status } from "@loginom-ai-agent/loginom-host/settings-rpc"

export type Reading = {
  network: Network | undefined
  loginom: { address: string | null; state: Status["state"] } | undefined
}

export type Check = { visit: symbol; key: symbol | undefined; reading: Reading }

export type State =
  | { kind: "idle"; last?: Check }
  | { kind: "check" | "save"; attempt: symbol; last?: Check }

type Event =
  | { type: "start"; action: "check" | "save"; attempt: symbol }
  | { type: "finish"; attempt: symbol; checked?: Check }

export function transition(state: State, event: Event): State {
  if (event.type === "start") {
    if (state.kind !== "idle") return state
    return { kind: event.action, attempt: event.attempt, last: state.last }
  }

  if (state.kind === "idle" || state.attempt !== event.attempt) return state
  return { kind: "idle", last: event.checked ?? state.last }
}

export function diagnosticsView(state: State) {
  return { last: state.last, busy: state.kind !== "idle", checking: state.kind === "check" }
}
