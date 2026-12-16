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

// D42: the draft check reads the copy, so it starts on a visible page. A focus is the user's return even when window
// occlusion leaves document.hidden set (the connection card handles the same case); otherwise Save stays disabled.
export function watchDraftReview(refresh: () => void) {
  const visible = () => {
    if (!document.hidden) refresh()
  }

  visible()
  window.addEventListener("focus", refresh)
  document.addEventListener("visibilitychange", visible)

  return () => {
    window.removeEventListener("focus", refresh)
    document.removeEventListener("visibilitychange", visible)
  }
}
