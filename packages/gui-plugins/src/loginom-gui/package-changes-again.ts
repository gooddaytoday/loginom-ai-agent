import type { CopyComparison } from "@loginom-ai-agent/loginom-host/package-copy"
import { createKeyed, type MountedSession, type Plugin } from "@opencode/plugin/gui"
import { createSignal } from "solid-js"
import type definition from "./index"
import { decodeComparison, packageCopy } from "./package-changes-rpc"

type Comparison =
  | { kind: "comparing" | "failed" }
  /** `seen`: the last answer of the conversation when the person asked. */
  | { kind: "compared"; answer: typeof CopyComparison.Type; seen: string }

/** The comparisons that the person asked for again, by the Save each of them is about. They are gone with the tab. */
export function createCopyComparisons(ctx: Parameters<Plugin.Setup<typeof definition>>[0]) {
  type Entry = { sessionKey: string; state: Comparison; controller: AbortController }

  const [entries, setEntries] = createSignal<ReadonlyMap<string, Entry>>(new Map())
  const put = (key: string, entry: Entry) => setEntries((current) => new Map(current).set(key, entry))

  // A result outlives its row, which the timeline unmounts offscreen, and the diagram. A request ends with the visit.
  createKeyed(
    () => ({ sessions: ctx.sessions.list(), current: ctx.sessions.current()?.key }),
    ({ sessions, current }) => {
      const open = new Set(sessions.map((session) => session.key))

      const kept = [...entries()].filter(([, { sessionKey, state, controller }]) => {
        if (sessionKey === current || (open.has(sessionKey) && state.kind !== "comparing")) return true
        controller.abort()

        return false
      })

      if (kept.length < entries().size) setEntries(new Map(kept))
    },
  )

  return {
    state: (key: string) => entries().get(key)?.state,
    async compare(session: MountedSession, key: string, copyPath: string) {
      if (entries().get(key)?.state.kind === "comparing") return

      const controller = new AbortController()
      const { id, directory, server } = session
      const seen = server.data.session.message.list(id).findLast((message) => message.type === "assistant")?.id ?? ""
      const entry = { sessionKey: session.key, controller }
      put(key, { ...entry, state: { kind: "comparing" } })

      const state = await server.client.rpc(packageCopy).compare({ sessionID: id, copyPath }, {
        location: { directory },
        // The service gives up by itself after 255 seconds and then tells it.
        signal: AbortSignal.any([controller.signal, ctx.signal, AbortSignal.timeout(260_000)]),
      }).then(decodeComparison).then(
        (answer): Comparison => ({ kind: "compared", answer, seen }),
        (): Comparison => ({ kind: "failed" }),
      )

      if (!controller.signal.aborted && !ctx.signal.aborted) put(key, { ...entry, state })
    },
  }
}
