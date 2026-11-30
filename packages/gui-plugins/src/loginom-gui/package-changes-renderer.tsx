import { ToolRenderer } from "@opencode/plugin/gui/builtin"
import type { Plugin } from "@opencode/plugin/gui"
import { Option } from "effect"
import { createMemo, lazy, Show, Suspense } from "solid-js"
import type definition from "./index"
import { decodePackageChanges, packageChangesTools } from "./package-changes-data"

const Card = lazy(async () => {
  const { PackageChangesCard } = await import("./package-changes")
  return { default: PackageChangesCard }
})

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  for (const tool of packageChangesTools)
    ctx.add(ToolRenderer, {
      tool,
      separate: true,
      matches: (status, metadata) => status === "completed" && Option.isSome(decodePackageChanges(metadata)),
      get title() {
        return ctx.t("changes.title")
      },
      render(props) {
        const changes = createMemo(() =>
          props.status === "completed"
            ? Option.getOrUndefined(decodePackageChanges(props.metadata))?.loginomPackageChanges
            : undefined,
        )
        return (
          <Show
            when={
              changes()?.edits.length &&
              ctx.sessions.current()?.server.data.session.status(changes()?.sessionID ?? "") !== "running"
                ? changes()
                : undefined
            }
            keyed
          >
            {(value) => (
              <Suspense>
                <Card changes={value} />
              </Suspense>
            )}
          </Show>
        )
      },
    })
}

export default setup
