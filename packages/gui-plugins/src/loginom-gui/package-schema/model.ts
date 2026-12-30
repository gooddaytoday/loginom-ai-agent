import type { ServerRef } from "@opencode/plugin/gui"
import { createSignal, onCleanup, untrack } from "solid-js"
import { profileDirectory } from "../profile-service"
import { PackageSchema } from "./contract"
import { transition, type Event, type LoadResult, type Request, type State, type StoredRequest } from "./machine"

export async function readStoredSchema(getServer: () => ServerRef | undefined, request: StoredRequest, lifetime: AbortSignal) {
  const server = getServer()

  if (!server) throw Error("Server unavailable")
  const client = server.client
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(145_000)])
  const directory = await profileDirectory(server, signal)

  if (!directory) throw Error("Loginom location unavailable")

  const result = await client.rpc(PackageSchema)
    .storedSchema({ path: request.path, generation: request.generation }, { location: { directory }, signal })

  return getServer()?.client === client ? result : { snapshot: null }
}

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

  const refresh = () => {
    const current = untrack(state)

    // A read already under way answers for itself.
    if (current.status === "closed" || current.status === "loading") return

    if (current.status !== "ready") return load({ ...current.request })
    controller?.abort()
    const attempt = new AbortController()
    controller = attempt
    const request = current.request
    void Promise.try(() => read(request, attempt.signal)).then(
      (result) => dispatch({ type: "refreshed", request, ...result }),
      () => {},
    )
  }

  return {
    refresh,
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
