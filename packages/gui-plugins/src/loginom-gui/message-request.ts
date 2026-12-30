import type { Plugin } from "@opencode/plugin/gui"
import { createSignal } from "solid-js"
import type { MessageRequest } from "./contract"
import type definition from "./index"

export type MessageRequests = ReturnType<typeof createMessageRequests>

/** Holds a request until the field that should send it is on screen. Shows an error if none takes it. */
export function createMessageRequests(ctx: Parameters<Plugin.Setup<typeof definition>>[0]) {
  const [pending, setPending] = createSignal<MessageRequest>()

  const send = (request: MessageRequest) => {
    setPending(request)
    setTimeout(() => {
      if (pending() !== request) return
      setPending(undefined)
      ctx.toast.show({ variant: "error", title: ctx.t("composerRequestFailed") })
    }, 15_000)
  }

  return { pending, send, taken: () => setPending(undefined) }
}
