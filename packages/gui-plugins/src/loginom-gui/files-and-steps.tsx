import { Panel, Slot, useDrawer, usePlugin, type PanelProps, type PanelTab, type Plugin } from "@opencode/plugin/gui"
import { toolTitle } from "@opencode/session-ui/message"
import { createMediaQuery } from "@solid-primitives/media"
import { Button } from "@opencode/ui/button"
import { useI18n } from "@opencode/ui/context/i18n"
import { Icon } from "@opencode/ui/icon"
import { Tooltip } from "@opencode/ui/tooltip"
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import type definition from "./index"
import { turnReview } from "./turn-review"

const panelID = "files-and-steps"

const sections = ["plan", "files", "journal"] as const

function Files(props: { title: string; items: ReturnType<typeof turnReview>["attached"] }) {
  return (
    <Show when={props.items.length}>
      <h3 class="mt-2 text-12-medium text-v2-text-text-muted">{props.title}</h3>
      <ul aria-label={props.title} class="space-y-2">
        <For each={props.items}>
          {(file) => (
            <li title={file.path} class="flex items-start gap-2 break-all">
              <Icon name="file-document" size="small" class="shrink-0" />
              {file.name}
            </li>
          )}
        </For>
      </ul>
    </Show>
  )
}

function FilesAndSteps(props: Pick<PanelProps, "session"> & { dialog?: true }) {
  const ctx = usePlugin<typeof definition>()
  const i18n = useI18n()
  const drawer = useDrawer()
  const [section, setSection] = createSignal<(typeof sections)[number]>("plan")

  const review = createMemo(() => {
    const server = props.session.server.data
    const data = server.session
    const id = props.session.id
    const session = data.get(id)
    const project = session && server.project.get(session.projectID)

    return turnReview({ t: ctx.t, toolTitle: (tool) => toolTitle(tool, i18n) }, data.message.list(id), {
      revert: session?.revert?.messageID,
      project: !!project && !project.experimental?.hidden,
    })
  })

  return (
    <section
      aria-label={ctx.t("turnReview.title")}
      class="min-h-0 p-3 text-13-regular"
      classList={{ "overflow-y-auto": !drawer && !props.dialog }}
      data-scrollable={drawer || props.dialog ? undefined : ""}
    >
      <Show when={drawer}>
        {(mobile) => (
          <div class="mb-2 flex items-center justify-between gap-2">
            <h2 class="text-14-medium">{ctx.t("turnReview.title")}</h2>
            <Button
              type="button"
              size="small"
              variant="ghost"
              aria-label={ctx.t("turnReview.close")}
              onClick={() => mobile().close()}
            >
              <Icon name="outline-xmark" size="small" />
            </Button>
          </div>
        )}
      </Show>
      <div role="group" aria-label={ctx.t("turnReview.sections")} class="mb-3 flex flex-wrap gap-1">
        <For each={sections}>
          {(item) => (
            <Button
              type="button"
              size="small"
              variant={section() === item ? "neutral" : "ghost"}
              aria-pressed={section() === item}
              onClick={() => setSection(item)}
            >
              {ctx.t(`turnReview.${item}`)}
            </Button>
          )}
        </For>
      </div>

      <Switch>
        <Match when={section() === "plan"}>
          <Show when={review().plan.length} fallback={<p>{ctx.t("turnReview.noPlan")}</p>}>
            <ol aria-label={ctx.t("turnReview.plan")} class="list-decimal space-y-2 ps-5">
              <For each={review().plan}>
                {(todo) => (
                  <li class="break-words">
                    <span class="block">{todo.content}</span>
                    <span class="text-12-regular text-v2-text-text-muted">
                      {ctx.t(`turnReview.status.${todo.status}`)}
                    </span>
                  </li>
                )}
              </For>
            </ol>
          </Show>
        </Match>
        <Match when={section() === "files"}>
          <Show when={review().attached.length || review().created.length} fallback={<p>{ctx.t("turnReview.noFiles")}</p>}>
            <Files title={ctx.t("turnReview.attached")} items={review().attached} />
            <Files title={ctx.t("turnReview.created")} items={review().created} />
          </Show>
        </Match>
        <Match when={section() === "journal"}>
          <Show when={review().journal.length} fallback={<p>{ctx.t("turnReview.noSteps")}</p>}>
            <ol aria-label={ctx.t("turnReview.journal")} class="list-decimal space-y-2 break-words ps-5">
              <For each={review().journal}>{(step) => <li>{step}</li>}</For>
            </ol>
          </Show>
        </Match>
      </Switch>

      <Show when={review().instructions.length}>
        <h3 class="mt-3 text-12-medium text-v2-text-text-muted">{ctx.t("turnReview.instructions")}</h3>
        <ul class="space-y-1 break-words">
          <For each={review().instructions}>{(instruction) => <li>{instruction}</li>}</For>
        </ul>
      </Show>
    </section>
  )
}

export function registerFilesAndSteps(ctx: Parameters<Plugin.Setup<typeof definition>>[0]) {
  const key = `${ctx.id}:${panelID}`
  const overlay = createMediaQuery("(max-width: 639px)")

  const tab: PanelTab = {
    id: panelID,
    get title() {
      return ctx.t("turnReview.title")
    },
  }

  ctx.add(Panel, {
    id: panelID,
    region: "side",
    width: 265,
    mobile: {
      get title() {
        return ctx.t("turnReview.title")
      },
      kind: "drawer",
      order: 35,
      icon: "file-document",
    },
    list: (input) => (!overlay() && input.open.includes(panelID) ? [tab] : []),
    render: (props) => <FilesAndSteps session={props.session} />,
  })

  ctx.add(Slot, {
    at: "session.header",
    order: 6,
    render: (input) => {
      const showLabel = () => !input.compact && !ctx.layout.side.opened(input.session)

      return (
        <Tooltip value={ctx.t("turnReview.title")} placement="bottom" disabled={showLabel()}>
          <Button
            type="button"
            variant="ghost-muted"
            size="small"
            class="shrink-0 whitespace-nowrap"
            aria-label={ctx.t("turnReview.title")}
            aria-haspopup={overlay() ? "dialog" : undefined}
            aria-expanded={overlay() ? undefined : ctx.layout.state(key, input.session) === "visible"}
            onClick={() => {
              if (!overlay()) return ctx.layout.toggle(key, input.session)

              ctx.dialogs.open(() => (
                <ctx.ui.Dialog title={ctx.t("turnReview.title")}>
                  <FilesAndSteps session={input.session} dialog />
                </ctx.ui.Dialog>
              ))
            }}
          >
            <Icon name="file-document" size="small" />
            <Show when={showLabel()}>{ctx.t("turnReview.title")}</Show>
          </Button>
        </Tooltip>
      )
    },
  })
}
