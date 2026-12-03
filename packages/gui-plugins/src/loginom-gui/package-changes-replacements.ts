import type { MountedSession } from "@opencode/plugin/gui"
import { createSignal } from "solid-js"
import type { PackageChanges } from "./package-changes-data"
import type { Outcome } from "./package-changes-machine"
import type { PackageChangeActions } from "./package-changes-model"

function receiptKey(session: MountedSession, changes: PackageChanges) {
  return JSON.stringify([session.key, session.directory, changes.copyPath, changes.revision])
}

export function createReplacementRequests() {
  type Request = { key: string; client: MountedSession["server"]["client"]; actions: PackageChangeActions }

  const [requests, setRequests] = createSignal<Request[]>([])

  return {
    pending(session: MountedSession, changes: PackageChanges) {
      const key = receiptKey(session, changes)
      const client = session.server.client

      return requests().find((request) => request.key === key && request.client === client)?.actions
    },
    track(session: MountedSession, changes: PackageChanges, actions: PackageChangeActions, result: Promise<Outcome>) {
      const request = { key: receiptKey(session, changes), client: session.server.client, actions }
      const finish = () => setRequests((current) => current.filter((entry) => entry !== request))

      setRequests((current) => [...current, request])
      void result.then(finish, finish)
    },
  }
}

export type ReplacementRequests = ReturnType<typeof createReplacementRequests>
