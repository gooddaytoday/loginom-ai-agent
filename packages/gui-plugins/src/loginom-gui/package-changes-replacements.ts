import type { MountedSession } from "@opencode/plugin/gui"
import { createSignal } from "solid-js"
import type { PackageChanges } from "./package-changes-data"
import type { Outcome, State } from "./package-changes-machine"

function receiptKey(session: MountedSession, changes: PackageChanges) {
  return JSON.stringify([session.key, session.directory, changes.copyPath, changes.revision])
}

export function createReplacementRequests() {
  type Request = {
    key: string
    client: MountedSession["server"]["client"]
    result: () => State | undefined
    publish: (result: State) => void
  }

  const [requests, setRequests] = createSignal<Request[]>([])

  function settle(request: Request, result: State) {
    if (!requests().includes(request)) return

    // A confirmed journal outcome can settle this request before its RPC returns.
    const previous = request.result()

    if (previous && previous.outcome.kind !== "pendingReplace") return

    request.publish(result)

    // Keep an uncertain receipt, including its exact retry selection, across mounts.
    if (result.outcome.kind === "pendingReplace") return
    queueMicrotask(() => setRequests((current) => current.filter((entry) => entry !== request)))
  }

  return {
    request(session: MountedSession, changes: PackageChanges) {
      const key = receiptKey(session, changes)
      const client = session.server.client

      return requests().find((request) => request.key === key && request.client === client)
    },
    track(session: MountedSession, changes: PackageChanges) {
      const [result, publish] = createSignal<State>()
      const request = { key: receiptKey(session, changes), client: session.server.client, result, publish }

      setRequests((current) =>
        [...current.filter((entry) => entry.key !== request.key || entry.client !== request.client), request],
      )

      return (result: State) => settle(request, result)
    },
    reconcile(request: Request | undefined, outcome: Outcome) {
      if (!request) return

      if (outcome.kind === "replaced" || outcome.kind === "restored") settle(request, { kind: "ready", outcome })
    },
  }
}

export type ReplacementRequests = ReturnType<typeof createReplacementRequests>
