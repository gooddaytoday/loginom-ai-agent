import type { MountedSession } from "@opencode/plugin/gui"
import { Option } from "effect"
import { createSignal } from "solid-js"
import type { PackageChanges } from "./package-changes-data"
import type { Outcome } from "./package-changes-machine"
import { decodeRpcError, rpcFailure } from "./package-changes-rpc"

export type JournalCheck = { outcome: Outcome; failure?: ReturnType<typeof rpcFailure> }

function receiptKey(session: MountedSession, changes: PackageChanges) {
  return JSON.stringify([session.key, session.directory, changes.copyPath, changes.revision])
}

export function createReplacementRequests() {
  type Request = {
    key: string
    client: MountedSession["server"]["client"]
    check: () => Promise<JournalCheck> | undefined
  }

  const [requests, setRequests] = createSignal<Request[]>([])

  return {
    request(session: MountedSession, changes: PackageChanges) {
      const key = receiptKey(session, changes)
      const client = session.server.client

      return requests().find((request) => request.key === key && request.client === client)
    },
    async track(session: MountedSession, changes: PackageChanges, write: () => Promise<unknown>, readStatus: () => Promise<Outcome>) {
      const [check, setCheck] = createSignal<Promise<JournalCheck>>()
      const request = { key: receiptKey(session, changes), client: session.server.client, check }

      setRequests((current) => [...current, request])

      try {
        const failure = await write().then(
          () => undefined,
          (error: unknown) => rpcFailure(Option.getOrUndefined(decodeRpcError(error))),
        )

        // The write may have finished even if its reply was lost.
        const checked = readStatus().then(
          (outcome): JournalCheck => ({ outcome, failure }),
          (): JournalCheck => ({ outcome: { kind: "unavailable" } }),
        )

        setCheck(checked)
        await checked
      } finally {
        setRequests((current) => current.filter((entry) => entry !== request))
      }
    },
  }
}

export type ReplacementRequests = ReturnType<typeof createReplacementRequests>
