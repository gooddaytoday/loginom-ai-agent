import {
  packageReviewMarker,
  packageReviewReportTool,
  readPackageReviewReport,
  type PackageReviewReport,
} from "@loginom-ai-agent/loginom-agent/package-review"
import { createKeyed, type Plugin } from "@opencode/plugin/gui"
import { onIdle, TurnResultRenderer } from "@opencode/plugin/gui/builtin"
import { createMemo, createSignal, lazy, onCleanup, Show, Suspense } from "solid-js"
import type definition from "./index"
import type { PackageReviewDraft } from "./package-review"
import { findSubmittedPlan, initialReviewSelectionState } from "./package-review-machine"
import type { PackageSchemaNavigation } from "./package-schema/renderer"
import type { PackageViewConnection } from "./package-view"

const Card = lazy(async () => {
  const { PackageReviewCard } = await import("./package-review")

  return { default: PackageReviewCard }
})

export function setupPackageReview(
  ctx: Parameters<Plugin.Setup<typeof definition>>[0],
  schema: PackageSchemaNavigation,
  connection: PackageViewConnection,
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

  function draftFor(key: string, sessionKey: string, report: PackageReviewReport) {
    const existing = drafts.get(key)

    if (existing) return existing.draft

    const lifetime = new AbortController()

    const draft: PackageReviewDraft = {
      state: createSignal({ selection: initialReviewSelectionState(report) }),
      signal: lifetime.signal,
    }

    drafts.set(key, { sessionKey, draft, lifetime })

    return draft
  }

  onCleanup(onIdle(() => void Card.preload()))
  ctx.add(TurnResultRenderer, {
    render(props) {
      const review = createMemo(() => {
        for (const message of props.messages.toReversed()) {
          for (const part of message.content.toReversed()) {
            if (part.type !== "tool" || part.name !== packageReviewReportTool || part.state.status !== "completed")
              continue

            const report = readPackageReviewReport(part.state.metadata?.[packageReviewMarker])

            if (report) {
              return {
                key: JSON.stringify([props.session.key, message.id, part.id]),
                turnID: message.id,
                report,
              }
            }
          }
        }
      })

      const turnID = createMemo(() => review()?.turnID)

      const submittedPlan = createMemo(() => {
        const id = turnID()

        if (!id) return

        // The turn result receives assistant rows only. A submitted plan lives in the session transcript.
        const session = props.session

        return findSubmittedPlan(session.server.data.session.message.list(session.id), id)
      })

      return (
        <Show when={review()?.key} keyed>
          {(key) => (
            <Show when={review()?.key === key && review()}>
              {(current) => (
                <Suspense>
                  <Card
                    report={current().report}
                    turnID={current().turnID}
                    session={props.session}
                    submittedPlan={submittedPlan()}
                    openStoredSchema={connection(props.session.server.id) ? schema.openPackage : undefined}
                    draft={draftFor(key, props.session.key, current().report)}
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
