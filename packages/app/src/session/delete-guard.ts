import { useDialogLayer } from "@opencode/ui/context/dialog"
import { createRenderEffect, onCleanup } from "solid-js"
import type { SessionCloseOptions } from "@/runtime/plugin/session-close"
import type { SessionDeleteEffect, SessionDeleteEvent } from "./delete-machine"

export function createSessionDeleteGuard(dispatch: (event: SessionDeleteEvent) => void) {
  const layer = useDialogLayer()
  const controller = new AbortController()

  const dispose = () => {
    controller.abort()
    dispatch({ type: "disposed" })
  }

  createRenderEffect(() => {
    if (layer?.closing()) dispose()
  })
  onCleanup(dispose)

  return (
    effect: Extract<SessionDeleteEffect, { type: "guard.run" }>,
    check: (sessionID: string, options: SessionCloseOptions) => Promise<false | (() => Promise<void>)> | undefined,
  ) => {
    const { attempt, sessionID } = effect
    const { signal } = controller

    const beginCommit = () => {
      if (signal.aborted || layer?.closing()) return false
      dispatch({ type: "guard.committing", attempt })

      return true
    }

    void Promise.try(() => check(sessionID, { signal, beginCommit }))
      .then(
        (remove) => remove ?? false,
        () => false as const,
      )
      .then((remove) => dispatch({ type: "guard.checked", attempt, remove }))
  }
}
