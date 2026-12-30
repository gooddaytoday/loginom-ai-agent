import { createKeyed } from "@opencode/plugin/gui"
import { createMemo, createSignal, onCleanup } from "solid-js"
import type { Report } from "@loginom-ai-agent/loginom-agent/app-verified-contract"
import {
  initialVerification,
  transitionVerification,
  verificationAttempt,
  verificationView,
  type Event,
  type State,
} from "./app-verified-machine"

export function createAppVerification(load: (signal: AbortSignal) => Promise<typeof Report.Type>) {
  const [state, setState] = createSignal<State>(initialVerification)
  const dispatch = (event: Event) => setState((current) => transitionVerification(current, event))

  onCleanup(() => dispatch({ type: "disposed" }))
  createKeyed(
    () => verificationAttempt(state()),
    (attempt) => {
      const controller = new AbortController()

      onCleanup(() => controller.abort())
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)])

      void Promise.try(() => load(signal)).then(
        (report) => dispatch({ type: "loaded", attempt, report }),
        () => dispatch({ type: "failed", attempt }),
      )
    },
  )

  return {
    view: createMemo(() => verificationView(state())),
    retry: () => dispatch({ type: "retry" }),
  }
}
