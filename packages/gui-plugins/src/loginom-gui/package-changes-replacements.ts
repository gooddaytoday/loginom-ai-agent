import type { MountedSession } from "@opencode/plugin/gui"
import { createSignal } from "solid-js"
import type { PackageChanges } from "./package-changes-data"
import type { State } from "./package-changes-machine"

function receiptKey(session: MountedSession, changes: PackageChanges) {
  return JSON.stringify([session.key, session.directory, changes.copyPath, changes.revision])
}

export function createReplacementRequests() {
  type Request = { key: string; client: MountedSession["server"]["client"]; result: Promise<State> }

  const [requests, setRequests] = createSignal<Request[]>([])

  return {
    pending(session: MountedSession, changes: PackageChanges) {
      const key = receiptKey(session, changes)
      const client = session.server.client

      return requests().find((request) => request.key === key && request.client === client)?.result
    },
    track(session: MountedSession, changes: PackageChanges, result: Promise<State>) {
      const request = { key: receiptKey(session, changes), client: session.server.client, result }
      const finish = () => setRequests((current) => current.filter((entry) => entry !== request))

      setRequests((current) => [...current, request])
      void result.then(finish, finish)
    },
  }
}

export type ReplacementRequests = ReturnType<typeof createReplacementRequests>
