import type { MountedSession } from "@opencode/plugin/gui"
import { createSignal } from "solid-js"
import type { PackageChanges } from "./package-changes-data"
import type { Outcome, State } from "./package-changes-machine"

function receiptKey(session: MountedSession, changes: PackageChanges) {
  return JSON.stringify([session.key, session.directory, changes.copyPath, changes.revision])
}

function confirmsReplacement(outcome: Outcome) {
  return outcome.kind === "replaced" || outcome.kind === "restored" || outcome.kind === "pendingRestore"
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

    request.publish(result)

    // Keep an uncertain receipt, including its exact retry selection, across mounts.
    if (result.outcome.kind !== "pendingReplace")
      queueMicrotask(() => setRequests((current) => current.filter((entry) => entry !== request)))

    return result
  }

  return {
    request(session: MountedSession, changes: PackageChanges) {
      const key = receiptKey(session, changes)
      const client = session.server.client

      return requests().find((request) => request.key === key && request.client === client)
    },
    track(session: MountedSession, changes: PackageChanges, readStatus: () => Promise<Outcome>) {
      const [result, publish] = createSignal<State>()
      const request = { key: receiptKey(session, changes), client: session.server.client, result, publish }

      setRequests((current) =>
        [...current.filter((entry) => entry.key !== request.key || entry.client !== request.client), request],
      )

      return async (result: State) => {
        if (result.outcome.kind !== "replaced" && result.outcome.kind !== "pendingReplace") return settle(request, result)

        // The reply can outlive a restore in another tab. Read the journal after the reply arrives.
        const outcome = await readStatus().catch((): Outcome => ({ kind: "unavailable" }))

        // A draft alone cannot resolve a write whose response was lost.
        return settle(request, result.outcome.kind === "replaced" || confirmsReplacement(outcome)
          ? { kind: "ready", outcome }
          : result)
      }
    },
    reconcile(request: Request | undefined, outcome: Outcome) {
      if (request?.result()?.outcome.kind === "pendingReplace" && confirmsReplacement(outcome))
        settle(request, { kind: "ready", outcome })
    },
  }
}

export type ReplacementRequests = ReturnType<typeof createReplacementRequests>
