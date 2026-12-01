import { ToolRenderer } from "@opencode/plugin/gui/builtin"
import type { Plugin } from "@opencode/plugin/gui"
import { Option } from "effect"
import { createMemo, lazy, Show, Suspense } from "solid-js"
import type definition from "./index"
import { decodePackageChanges, packageChangesTool } from "./package-changes-data"
import type setupPackageSchema from "./package-schema/renderer"
import { decodeFacts } from "./step-phrase"
import type setupSteps from "./step-renderer"

const Card = lazy(async () => {
  const { PackageChangesCard } = await import("./package-changes")

  return { default: PackageChangesCard }
})

export function registerPackageChanges(
  ctx: Parameters<Plugin.Setup<typeof definition>>[0],
  Step: ReturnType<typeof setupSteps>,
  openSchema: ReturnType<typeof setupPackageSchema>,
) {
  ctx.add(ToolRenderer, {
    tool: packageChangesTool,
    separate: true,
    get title() {
      return ctx.t("changes.title")
    },
    matches: (status, metadata) => status === "completed" && !!decodePackageChanges(metadata),
    render(props) {
      const changes = createMemo(() =>
        props.status === "completed" ? decodePackageChanges(props.metadata) : undefined,
      )

      const target = createMemo(() => {
        const session = ctx.sessions.current()

        if (session && session.id === changes()?.sessionID && !session.pending) {
          return { sessionID: session.id, serverID: session.server.id, directory: session.directory }
        }
      })

      return (
        <>
          <Show when={Option.isSome(decodeFacts(props.metadata.loginom))}>
            <Step {...props} title={ctx.t("step.label")} />
          </Show>
          <Show when={target()} keyed>
            {(request) => (
              <Show
                when={
                  changes()?.edits.length || changes()?.schemas || changes()?.schemaPair || changes()?.summary
                    ? changes()
                    : undefined
                }
                keyed
              >
                {(value) => (
                  <Suspense>
                    <Card changes={value} target={request} openSchema={openSchema} />
                  </Suspense>
                )}
              </Show>
            )}
          </Show>
        </>
      )
    },
  })
}
