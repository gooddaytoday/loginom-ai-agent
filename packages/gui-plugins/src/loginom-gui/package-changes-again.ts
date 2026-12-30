import type { CopyComparison } from "@loginom-ai-agent/loginom-host/package-copy"
import type { SessionMessageInfo } from "@opencode/client/promise"
import { createKeyed, type MountedSession, type Plugin } from "@opencode/plugin/gui"
import { createSignal } from "solid-js"
import type definition from "./index"
import type { PackageChanges } from "./package-changes-data"
import { outcome, steps } from "./package-changes-gap"
import { decodeComparison, packageCopy } from "./package-changes-rpc"

/** `seen`: the last answer of the conversation when the person asked. */
type Compared = { kind: "compared"; found: typeof CopyComparison.Type; seen: string }

/** `prior`: the card of the time before, which stands until there is another answer. */
export type CopyAnswer = { kind: "comparing" | "failed"; prior?: Compared } | Compared

/** The step of a Save. */
type Step = { messageID: string; partID: string }

const stepKey = (session: MountedSession, { messageID, partID }: Step) =>
  JSON.stringify([session.key, session.directory, messageID, partID, "again"])

/** The comparisons that the person asked for again, by the Save each of them is about. They are gone with the tab. */
export function createCopyComparisons(ctx: Parameters<Plugin.Setup<typeof definition>>[0]) {
  type Entry = { sessionKey: string; state: CopyAnswer; controller: AbortController }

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

  const answer = (session: MountedSession, step: Step) => entries().get(stepKey(session, step))?.state

  function card(session: MountedSession, step: Step) {
    const last = answer(session, step)
    const state = last?.kind === "compared" ? last : last?.prior

    if (!state || state.found.kind === "skipped") return

    if (state.found.kind === "unchanged") return { key: undefined, review: undefined }
    const { value, review = value.revision, viewOnly, originalChanged, unsaved } = state.found

    return {
      key: JSON.stringify([stepKey(session, step), value.revision]),
      review: {
        ...value, revision: review, v: 1, sessionID: session.id, turnID: step.messageID,
        // Until the unsaved changes are saved too, the runtime refuses every action.
        again: { seen: state.seen, ...((viewOnly || unsaved) && { viewOnly: true }) },
        ...(review !== value.revision && { fresh: value }), ...(originalChanged && { original: "changed" as const }),
      } satisfies PackageChanges,
    }
  }

  return {
    answer,
    /** The card of the copy as its files are now, or none where they are the same. Undefined while there is no such answer. */
    card,
    /** The last Save that these messages tell something of, with that card. A later Save has its own word. */
    latest(session: MountedSession, messages: readonly SessionMessageInfo[]) {
      const last = steps(messages).findLast((step) => card(session, step) || outcome(step.metadata))

      return last && { messageID: last.messageID, card: card(session, last) }
    },
    async compare(session: MountedSession, step: Step, copyPath: string) {
      const key = stepKey(session, step)

      const last = entries().get(key)?.state

      if (last?.kind === "comparing") return

      const prior = last?.kind === "compared" ? last : last?.prior
      const controller = new AbortController()
      const { id, directory, server } = session
      const seen = server.data.session.message.list(id).findLast((message) => message.type === "assistant")?.id ?? ""
      const entry = { sessionKey: session.key, controller }
      put(key, { ...entry, state: { kind: "comparing", prior } })

      const state = await server.client.rpc(packageCopy).compare({ sessionID: id, copyPath }, {
        location: { directory },
        // The service gives up by itself after 255 seconds and then tells it.
        signal: AbortSignal.any([controller.signal, ctx.signal, AbortSignal.timeout(260_000)]),
      }).then(decodeComparison).then(
        (found): CopyAnswer => ({ kind: "compared", found, seen }),
        (): CopyAnswer => ({ kind: "failed", prior }),
      )

      if (!controller.signal.aborted && !ctx.signal.aborted) put(key, { ...entry, state })
    },
  }
}

export type CopyComparisons = ReturnType<typeof createCopyComparisons>
