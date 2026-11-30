import { TurnResultRenderer } from "@opencode/plugin/gui/builtin"
import type { Plugin } from "@opencode/plugin/gui"
import { Option } from "effect"
import { createMemo, lazy, Show, Suspense } from "solid-js"
import type definition from "./index"
import { decodePackageChanges } from "./package-changes-data"

const Card = lazy(async () => {
  const { PackageChangesCard } = await import("./package-changes")
  return { default: PackageChangesCard }
})

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  ctx.add(TurnResultRenderer, {
    render(props) {
      const changes = createMemo(() => {
        for (const message of props.messages.toReversed()) {
          for (const part of message.content.toReversed()) {
            if (part.type !== "tool" || part.state.status !== "completed") continue
            const review = Option.getOrUndefined(decodePackageChanges(part.state.metadata))?.loginomPackageChanges
            if (review?.sessionID === props.session.id && review.turnID === message.id && review.edits.length) return review
          }
        }
      })

      return (
        <Show when={changes()} keyed>
          {(review) => <Suspense><Card changes={review} session={props.session} /></Suspense>}
        </Show>
      )
    },
  })
}

export default setup
