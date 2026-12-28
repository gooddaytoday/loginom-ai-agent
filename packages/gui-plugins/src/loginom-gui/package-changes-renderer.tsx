import { TurnResultRenderer } from "@opencode/plugin/gui/builtin"
import { createLatest, type Plugin } from "@opencode/plugin/gui"
import { Collapsible } from "@opencode/ui/collapsible"
import { createMemo, createSignal, lazy, Show, Suspense } from "solid-js"
import type definition from "./index"
import { repeatsCopy } from "./conversation-skill-repeat"
import { latestChanges, type PackageChanges } from "./package-changes-data"
import { copyGap, namesOutcome, silentCopy, type CopyGap } from "./package-changes-gap"
import type { ReplacementRequests } from "./package-changes-replacements"
import type { PackageViewConnection } from "./package-view"
import type { PackageSchemaNavigation } from "./package-schema/renderer"
import { messagePages } from "./step-failure/retry-origin"

const gapText = {
  unchanged: "changes.unchanged",
  deferred: "changes.reviewDeferred",
  unrecorded: "changes.reviewUnrecorded",
  original_changed: "changes.skipped.originalChanged",
  original_missing: "changes.skipped.originalMissing",
  copy_missing: "changes.skipped.copyMissing",
  copy_unsaved: "changes.skipped.copyUnsaved",
  copy_not_open: "changes.skipped.copyNotOpen",
  too_large: "changes.skipped.tooLarge",
  busy: "changes.skipped.busy",
  closed: "changes.skipped.closed",
  unreadable: "changes.skipped.failed",
  failed: "changes.skipped.failed",
} as const satisfies Record<CopyGap | "unrecorded", string>

const Card = lazy(async () => {
  const { PackageChangesCard } = await import("./package-changes")

  return { default: PackageChangesCard }
})

function setup(
  ctx: Parameters<Plugin.Setup<typeof definition>>[0],
  schema: PackageSchemaNavigation,
  replacements: ReplacementRequests,
  connection: PackageViewConnection,
  connectionPending: (serverID: string) => boolean,
) {
  ctx.add(TurnResultRenderer, {
    render(props) {
      const changes = createMemo(() => latestChanges(props.session, props.messages))
      const data = () => props.session.server.data.session
      const history = () => data().message.list(props.session.id)

      // A repeat saved its own copy and asks nothing: one line, the whole card a press away.
      const repeat = createMemo(() => {
        const review = changes().review

        return !!review && repeatsCopy(props.promptID, history(), props.messages, review)
      })

      const silent = createMemo(() => silentCopy(history(), props.messages))

      // An outcome from before the loaded messages means that the card there still stands.
      const older = createLatest(
        () => (data().message.more(props.session.id) ? silent() : undefined),
        async (copy, lifetime) => {
          const { id, server } = props.session
          const loaded = new Set(history().map((message) => message.id))
          const signal = AbortSignal.any([lifetime, AbortSignal.timeout(30_000)])

          for await (const page of messagePages(server.client, id, signal, { limit: 100, type: "assistant" }))
            if (namesOutcome(page.filter((message) => !loaded.has(message.id)), copy)) return

          return signal.aborted ? undefined : copy
        },
      )

      const gap = createMemo((): CopyGap | "unrecorded" | undefined => {
        const copy = silent()

        return copyGap(props.messages) ??
          (copy && (!data().message.more(props.session.id) || older.latest === copy) ? "unrecorded" : undefined)
      })

      const [opened, setOpened] = createSignal(false)

      const card = (review: () => PackageChanges, key: string) => (
        <Suspense>
          <Card
            changes={review()}
            session={props.session}
            replacements={replacements}
            connection={connection}
            connectionPending={connectionPending}
            openStoredSchema={schema.openPackage}
            actions={schema.changeActions(props.session, key)}
            openSchema={(session, changes, actions, button) => schema.openChanges(session, { key, changes, actions }, button)}
          />
        </Suspense>
      )

      return (
        <>
          <Show when={gap()}>
            {(reason) => (
              // The new timeline hangs the answer's copy actions 28 px below it: without a section before it, the line starts
              // under them. A button that compares again goes beside the reason, outside of the status text.
              <div class="mt-3 mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 [[data-timeline=next]_&]:mt-7 [[data-timeline=next]_section+&]:mt-3">
                <p role="status" class="min-w-0 break-words text-13-regular text-text-weak">
                  {ctx.t(gapText[reason()])}
                  {changes().review && ` ${ctx.t("changes.earlierBelow")}`}
                </p>
              </div>
            )}
          </Show>
          <Show when={changes().key} keyed>
            {(key) => (
              <Show when={changes().key === key && changes().review}>
                {(review) => (
                  <Show when={repeat()} fallback={card(review, key)}>
                    <Collapsible variant="ghost" open={opened()} onOpenChange={setOpened}>
                      <Collapsible.Trigger class="gap-1 text-13-regular text-text-weak">
                        <Collapsible.Arrow class="!opacity-100" />
                        {ctx.t("changes.repeatSaved")}
                      </Collapsible.Trigger>
                      <Collapsible.Content>{card(review, key)}</Collapsible.Content>
                    </Collapsible>
                  </Show>
                )}
              </Show>
            )}
          </Show>
        </>
      )
    },
  })
}

export default setup
