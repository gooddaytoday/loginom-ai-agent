import {
  type PackageReviewReport,
} from "@loginom-ai-agent/loginom-agent/package-review"
import type { SessionMessageInfo } from "@opencode/client/promise"
import { createKeyed, type MountedSession, type Plugin } from "@opencode/plugin/gui"
import { onIdle, TurnResultRenderer } from "@opencode/plugin/gui/builtin"
import { createMemo, createSignal, lazy, onCleanup, Show, Suspense } from "solid-js"
import type definition from "./index"
import type { PackageReviewDraft, ShownReviewChanges } from "./package-review"
import type { CopyComparisons } from "./package-changes-again"
import { reviewChanges } from "./package-review-changes"
import { findReview, kept, reviewDraftState, reviewOf, reviewRounds, samePackage, type ReviewRound } from "./package-review-machine"
import type { PackageSchemaNavigation } from "./package-schema/renderer"
import type { PackageViewConnection } from "./package-view"

const Card = lazy(async () => {
  const { PackageReviewCard } = await import("./package-review")

  return { default: PackageReviewCard }
})

/** The end of a conversation, back to and with this message. */
async function messagesSince(client: MountedSession["server"]["client"], sessionID: string, messageID: string, signal: AbortSignal) {
  const found: SessionMessageInfo[] = []
  let cursor: string | undefined

  do {
    const page = await client.message.list(cursor ? { sessionID, cursor } : { sessionID, limit: 200, order: "desc" }, { signal })

    for (const message of page.data) {
      found.unshift(message)

      if (message.id === messageID) return found
    }

    cursor = page.cursor.next ?? undefined
  } while (cursor)

  return found
}

export function setupPackageReview(
  ctx: Parameters<Plugin.Setup<typeof definition>>[0],
  schema: PackageSchemaNavigation,
  connection: PackageViewConnection,
  comparisons: CopyComparisons,
) {
  const drafts = new Map<string, { sessionKey: string; draft: PackageReviewDraft; lifetime: AbortController }>()

  // The timeline can unmount a card while its tab remains open, including when showing the package diagram.
  createKeyed(
    () => ({ sessions: ctx.sessions.list(), current: ctx.sessions.current()?.key }),
    ({ sessions, current }) => {
      const open = new Set(sessions.map((session) => session.key))

      for (const [key, entry] of drafts) {
        if (entry.sessionKey === current || open.has(entry.sessionKey)) continue
        entry.lifetime.abort()
        drafts.delete(key)
      }
    },
  )

  function draftFor(key: string, sessionKey: string, report: PackageReviewReport, rounds: readonly ReviewRound[]) {
    const existing = drafts.get(key)

    if (existing) return existing.draft

    const lifetime = new AbortController()
    const draft: PackageReviewDraft = { state: createSignal(reviewDraftState(report, rounds)), signal: lifetime.signal }

    drafts.set(key, { sessionKey, draft, lifetime })

    return draft
  }

  onCleanup(onIdle(() => void Card.preload()))
  ctx.add(TurnResultRenderer, {
    render(props) {
      const data = () => props.session.server.data.session
      const [earlier, setEarlier] = createSignal<readonly SessionMessageInfo[]>([])

      const history = createMemo(() => {
        const loaded = data().message.list(props.session.id)
        const known = new Set(loaded.map((message) => message.id))

        return [...earlier().filter((message) => !known.has(message.id)), ...loaded]
      })

      const reverted = () => data().get(props.session.id)?.revert?.messageID
      const own = createMemo(() => findReview(props.messages))
      const fixed = createMemo(() => (own() ? undefined : reviewOf(history(), props.promptID, props.messages)))
      // The conversation is loaded from its end, and the review may be further back.
      createKeyed(
        () => {
          const id = fixed()

          return id && !history().some((message) => message.id === id) ? id : undefined
        },
        (id) => {
          const abort = new AbortController()
          onCleanup(() => abort.abort())
          const { client } = props.session.server
          void messagesSince(client, props.session.id, id, abort.signal).then(setEarlier, () => undefined)
        },
      )

      // The review this turn made, or the one it was asked to fix.
      const review = createMemo(() => {
        const made = own()

        if (made) return { ...made, fix: false }

        const message = history().find((message) => message.id === fixed())
        const found = message?.type === "assistant" && findReview([message])

        return found ? { ...found, fix: true } : undefined
      })

      const rounds = createMemo(() => {
        const found = review()

        return found ? reviewRounds(history(), found.messageID, reverted()) : []
      })

      const last = () => rounds().at(-1)
      const running = () => !!last()?.last && data().status(props.session.id) === "running"

      // The news of a review is in one place: under it while nothing has come of it, then under the latest fix.
      const current = () => {
        if (!last()?.begun || running()) return !review()?.fix

        return last()?.promptID === props.promptID
      }

      /** The last Save of these fixes, with what the page compared again itself. */
      const lastSave = (packagePath: string) => {
        const prompts = new Set(rounds().map((round) => round.promptID))
        let fixing = false

        const save = comparisons.latest(props.session, kept(history(), reverted()).filter((message) => {
          if (message.type === "user") fixing = prompts.has(message.id)

          return fixing
        }))

        // Another package of this conversation has comparisons of its own.
        if (save?.card?.review && !samePackage(packagePath, save.card.review.originalPath)) return { ...save, card: undefined }

        return save
      }

      // The conversation is read again with every message: only another comparison is news for the card.
      const reviewed = createMemo<ShownReviewChanges | undefined>(
        () => {
          const found = review()

          if (!found || !last()?.begun || running()) return
          const recorded = reviewChanges(props.session, history(), { turnID: found.messageID, report: found.report }, reverted())
          const save = lastSave(found.report.packagePath)
          const again = save?.card
          // The line of that Save is under this very answer, beside its button.
          const told = props.messages.some((message) => message.id === save?.messageID)
          const changes = again ? { ...recorded, ...again, apart: recorded.apartAgain, deferred: false, unchanged: !again.review } : recorded
          const copyPath = changes.copyPath ?? changes.review?.copyPath
          // The copy's card reads its files again by itself, and both cards tell the same.
          const actions = changes.key ? schema.changeActions(props.session, changes.key) : undefined
          const fresh = actions?.savedReview()

          if (changes.review && fresh?.kind === "changed")
            return { ...changes, copyPath, told, review: { ...changes.review, fresh: fresh.value }, deferred: false }
          const same = actions?.draftFiles() === "same" && !changes.review?.originalChanged

          return { ...changes, copyPath, told, deferred: changes.deferred && !same }
        },
        undefined,
        {
          equals: (a, b) =>
            a?.key === b?.key && a?.deferred === b?.deferred && a?.unchanged === b?.unchanged && a?.copyPath === b?.copyPath &&
            a?.told === b?.told && [...(a?.apart ?? [])].join() === [...(b?.apart ?? [])].join() &&
            a?.review?.fresh?.revision === b?.review?.fresh?.revision,
        },
      )

      const card = createMemo(() => {
        const found = review()

        if (!found || (found.fix && !rounds().some((round) => round.promptID === props.promptID))) return

        return {
          key: JSON.stringify([props.session.key, found.messageID, found.partID, found.fix && props.promptID, !!last()?.record]),
          turnID: found.messageID,
          report: found.report,
        }
      })

      return (
        <Show when={card()?.key} keyed>
          {(key) => (
            <Show when={card()?.key === key && card()}>
              {(found) => (
                <Suspense>
                  <Card
                    report={found().report}
                    turnID={found().turnID}
                    session={props.session}
                    rounds={rounds()}
                    current={current()}
                    running={running()}
                    changes={reviewed()}
                    openerID={`loginom-review-schema-${props.promptID}`}
                    openComparison={(changes, button) => {
                      const comparison = reviewed()?.key

                      if (comparison)
                        schema.openChanges(props.session, { key: comparison, changes, actions: schema.changeActions(props.session, comparison) }, button)
                    }}
                    openStoredSchema={connection(props.session.server.id) ? schema.openPackage : undefined}
                    draft={draftFor(key, props.session.key, found().report, rounds())}
                  />
                </Suspense>
              )}
            </Show>
          )}
        </Show>
      )
    },
  })
}
