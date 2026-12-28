import type { CopyStatus } from "@loginom-ai-agent/loginom-host/package-copy"
import { createSignal } from "solid-js"
import { initial, transition, type Event } from "./package-changes-machine"

export function createPackageChangeActions() {
  const [state, setState] = createSignal(initial)
  const [draftStatus, setDraftStatus] = createSignal<{ key: object; value: typeof CopyStatus.Type }>()

  return {
    state,
    draftStatus,
    setDraftStatus,
    /** What the mounted card has found out about the files of the draft by itself. */
    savedReview() {
      const status = draftStatus()?.value

      if (status?.kind === "draft") return status.review
    },
    /** The files of the draft against the ones that its card compared: a status without a review found the very same. */
    draftFiles() {
      const status = draftStatus()?.value

      if (status?.kind === "draft") return status.review?.kind ?? "same"
    },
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
