import { createSignal } from "solid-js"
import { initial, transition, type Event } from "./package-changes-machine"

export function createPackageChangeActions() {
  const [state, setState] = createSignal(initial)

  return {
    state,
    setState,
    send: (event: Event) => setState((value) => transition(value, event)),
  }
}

export type PackageChangeActions = ReturnType<typeof createPackageChangeActions>
