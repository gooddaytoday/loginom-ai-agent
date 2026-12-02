import { createSignal, onCleanup, untrack } from "solid-js"
import { transition, type Event, type LoadResult, type Request, type State } from "./machine"

export function createSchemaModel(read: (request: Request, signal: AbortSignal) => Promise<LoadResult>) {
  const [state, setState] = createSignal<State>({ status: "closed" })
  const dispatch = (event: Event) => setState((current) => transition(current, event))
  let controller: AbortController | undefined

  const close = () => {
    controller?.abort()
    dispatch({ type: "close" })
  }

  onCleanup(close)

  const load = (request: Request) => {
    controller?.abort()
    const attempt = new AbortController()
    controller = attempt
    dispatch({ type: "open", request })
    void Promise.try(() => read(request, attempt.signal)).then(
      (result) => dispatch({ type: "loaded", request, ...result }),
      () => dispatch({ type: "failed", request }),
    )
  }

  return {
    state,
    dispatch,
    load,
    close,
    retry() {
      const current = untrack(state)

      if (current.status !== "closed") load({ ...current.request })
    },
  }
}
