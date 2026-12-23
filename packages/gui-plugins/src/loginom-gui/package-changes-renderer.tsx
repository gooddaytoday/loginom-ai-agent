import { TurnResultRenderer } from "@opencode/plugin/gui/builtin"
import type { Plugin } from "@opencode/plugin/gui"
import { Collapsible } from "@opencode/ui/collapsible"
import { Option } from "effect"
import { createMemo, createSignal, lazy, Show, Suspense } from "solid-js"
import type definition from "./index"
import { repeatsCopy } from "./conversation-skill-repeat"
import { decodePackageChanges, type PackageChanges } from "./package-changes-data"
import type { ReplacementRequests } from "./package-changes-replacements"
import type { PackageViewConnection } from "./package-view"
import type { PackageSchemaNavigation } from "./package-schema/renderer"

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
      const changes = createMemo(() => {
        let deferred = false

        for (const message of props.messages.toReversed()) {
          for (const part of message.content.toReversed()) {
            if (part.type !== "tool" || part.state.status !== "completed") continue
            const review = Option.getOrUndefined(decodePackageChanges(part.state.metadata))?.loginomPackageChanges

            if (review?.sessionID === props.session.id && review.turnID === message.id &&
                (review.edits.length || review.summary)) {
              return {
                key: JSON.stringify([props.session.key, props.session.directory, message.id, part.id, review.revision]),
                review,
                deferred,
              }
            }

            if (part.state.metadata?.loginomCopyReviewDeferred === true) deferred = true
          }
        }

        return { deferred }
      })

      // A repeat saved its own copy and asks nothing: one line, the whole card a press away.
      const repeat = createMemo(() => {
        const review = changes().review

        return (
          !!review &&
          repeatsCopy(props.promptID, props.session.server.data.session.message.list(props.session.id), props.messages, review)
        )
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
          <Show when={changes().deferred}>
            <p role="status" class="break-words text-13-regular text-text-weak">{ctx.t("changes.reviewDeferred")}</p>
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
