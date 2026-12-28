import type { CopyStatus } from "@loginom-ai-agent/loginom-host/package-copy"
import { createSignal } from "solid-js"
import { initial, transition, type Event } from "./package-changes-machine"

type Status = typeof CopyStatus.Type

/** One check, told from another by identity. */
type Check = { revision: string }

export function createPackageChangeActions() {
  const [state, setState] = createSignal(initial)
  const [draftStatus, setDraftStatus] = createSignal<{ key: Check; value: Status }>()
  const [files, setFiles] = createSignal<{ kind: "same" } | NonNullable<Extract<Status, { kind: "draft" }>["review"]>>()

  return {
    state,
    /** The latest check of the draft, by the card and the connection that made it. */
    draftStatus,
    /** The files of the copy against the ones that its card compared: a check without a review found the very same. */
    files,
    checked(key: Check, value: Status) {
      setDraftStatus({ key, value })

      if (value.kind === "draft") setFiles(value.review ?? { kind: "same" })
    },
    /** The check ends with its card. An action leaves the files as the person saw them; what was not read is not kept. */
    forget(key: Check, acted: boolean) {
      if (draftStatus()?.key !== key) return
      setDraftStatus(undefined)

      if (!acted || files()?.kind === "unavailable") setFiles(undefined)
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
