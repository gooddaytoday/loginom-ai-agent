import { TurnResultRenderer } from "@opencode/plugin/gui/builtin"
import { createLatest, type Plugin } from "@opencode/plugin/gui"
import { Button } from "@opencode/ui/button"
import { Collapsible } from "@opencode/ui/collapsible"
import { preserveFocusOnUnmount } from "@opencode/ui/focus"
import { createMemo, createSignal, lazy, Show, Suspense } from "solid-js"
import type definition from "./index"
import { repeatsCopy } from "./conversation-skill-repeat"
import { latestChanges, type PackageChanges } from "./package-changes-data"
import type { CopyComparisons } from "./package-changes-again"
import { copyGap, makesCopy, namesOutcome, silentCopy } from "./package-changes-gap"
import { canCompare, copyLine, lineText } from "./package-changes-line"
import type { ReplacementRequests } from "./package-changes-replacements"
import type { PackageViewConnection } from "./package-view"
import type { PackageSchemaNavigation } from "./package-schema/renderer"
import { messagePages } from "./step-failure/retry-origin"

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
  comparisons: CopyComparisons,
) {
  ctx.add(TurnResultRenderer, {
    render(props) {
      const data = () => props.session.server.data.session
      const history = () => data().message.list(props.session.id)

      const silent = createMemo(() => silentCopy(history(), props.messages))

      // The older messages can hold the step that made the copy, or an outcome: then the card there still stands.
      const older = createLatest(
        () => (data().message.more(props.session.id) ? silent()?.copyPath : undefined),
        async (copy, lifetime) => {
          const { id, server } = props.session
          const loaded = new Set(history().map((message) => message.id))
          const signal = AbortSignal.any([lifetime, AbortSignal.timeout(30_000)])
          let made = !!silent()?.made

          for await (const page of messagePages(server.client, id, signal, { limit: 100, type: "assistant" })) {
            const unread = page.filter((message) => !loaded.has(message.id))

            if (namesOutcome(unread, copy)) return
            made ||= makesCopy(unread, copy)
          }

          return made && !signal.aborted ? copy : undefined
        },
      )

      const gap = createMemo(() => {
        const save = silent()
        const sure = save && (data().message.more(props.session.id) ? older.latest === save.copyPath : save.made)

        return copyGap(props.messages) ?? (sure ? { reason: "unrecorded" as const, ...save } : undefined)
      }, undefined, {
        // The conversation is read again with every message: the same word about the same Save is no news for the card.
        equals: (prior, next) => prior?.partID === next?.partID && prior?.messageID === next?.messageID &&
          prior?.reason === next?.reason && prior?.copyPath === next?.copyPath,
      })

      // The comparison asked for again belongs to that Save: a newer one has its own word.
      const answer = createMemo(() => {
        const save = gap()

        return save && comparisons.answer(props.session, save)
      })

      const again = createMemo(() => {
        const save = gap()

        return save && comparisons.card(props.session, save)
      })

      const recorded = createMemo(() => latestChanges(props.session, props.messages))
      const changes = () => again() ?? recorded()

      const actions = createMemo(() => {
        const key = changes().key

        return key ? schema.changeActions(props.session, key) : undefined
      })

      const line = createMemo(() => {
        const below = !again() && recorded().review ? (actions()?.files()?.kind ?? "earlier") : undefined

        return copyLine(gap()?.reason, answer(), below)
      }, undefined, { equals: (prior, next) => prior.join() === next.join() })

      const comparing = () => answer()?.kind === "comparing"
      const compareDisabled = () => !connection(props.session.server.id) || data().status(props.session.id) === "running"

      // A repeat saved its own copy and asks nothing: one line, the whole card a press away.
      const repeat = createMemo(() => {
        const review = changes().review

        return !!review && !review.again && repeatsCopy(props.promptID, history(), props.messages, review)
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
            superseded={!again() && recorded().deferred}
            openStoredSchema={schema.openPackage}
            actions={actions()}
            openSchema={(session, changes, actions, button) => schema.openChanges(session, { key, changes, actions }, button)}
          />
        </Suspense>
      )

      return (
        <>
          <Show when={line().length}>
            {/* The new timeline hangs the answer's copy actions 28 px below it: without a section before it, the line starts
                under them. */}
            <div class="mt-3 mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 [[data-timeline=next]_&]:mt-7 [[data-timeline=next]_section+&]:mt-3">
              <p role="status" class="min-w-0 break-words text-13-regular text-text-weak">
                {line().map((part) => ctx.t(lineText[part])).join(" ")}
              </p>
              <Show when={canCompare(line()) && gap()?.copyPath}>
                {(copyPath) => (
                  <div ref={preserveFocusOnUnmount}>
                    {/* While it compares, only aria-disabled: a keyboard user keeps the focus on the button. */}
                    <Button
                      size="small"
                      disabled={!comparing() && compareDisabled()}
                      aria-disabled={comparing() || undefined}
                      aria-busy={comparing() || undefined}
                      data-state={comparing() ? "disabled" : undefined}
                      onClick={() => {
                        const save = gap()

                        if (save && !compareDisabled()) void comparisons.compare(props.session, save, copyPath())
                      }}
                    >
                      {ctx.t("changes.again.compare")}
                    </Button>
                  </div>
                )}
              </Show>
            </div>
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
