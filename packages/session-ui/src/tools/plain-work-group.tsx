import type { SessionMessageAssistantTool } from "@opencode/client/promise"
import { useI18n } from "@opencode/ui/context/i18n"
import { Icon } from "@opencode/ui/icon"
import { createMemo, For, Show, type JSX } from "solid-js"
import { ToolErrorCard } from "../components/tool-error-card"
import { useData } from "../context/data"
import { currentToolMetadata } from "../message/current-tool-state"
import { plainWork } from "./plain-work"

/** The host's plain-words stand-in for a group of calls and thoughts. */
export function PlainWorkGroup(props: {
  parts: readonly (
    | SessionMessageAssistantTool
    | { type: "reasoning"; id: string }
    | { type: "notice" | "shell" | "text"; id: string; render: () => JSX.Element }
  )[]
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const i18n = useI18n()
  const data = useData()
  const work = createMemo(() =>
    plainWork(props.parts, data.toolRenderers?.activity, (key) => i18n.t(key), data.toolRenderers?.separate()?.quiet),
  )
  const extras = createMemo(() => props.parts.flatMap((part) => ("render" in part ? [part] : [])))
  // A group of nothing but failures the agent got past says just that, not what was tried.
  const retried = createMemo(() => {
    const separate = data.toolRenderers?.separate()
    const kinds = work().lines.map((line) =>
      line.error === undefined ? undefined : separate?.retried?.(currentToolMetadata(line.tool)),
    )

    if (kinds.length === 0 || kinds.includes(undefined)) return

    return i18n.t(kinds.includes("now") ? "ui.timeline.plain.retrying" : "ui.timeline.plain.retried")
  })
  // One step that went well is all said by the title.
  const expandable = () =>
    work().lines.length > 1 || extras().length > 0 || work().lines.some((line) => line.error !== undefined)

  return (
    <Show
      when={work().title}
      // Notes with no step to head them stand by themselves.
      fallback={<For each={extras()}>{(part) => <div data-slot="context-tool-group-item">{part.render()}</div>}</For>}
    >
      {(title) => (
        <div
          data-component="collapsed-tool-group"
          data-timeline-part-ids={props.parts.map((part) => part.id).join(",")}
        >
          <button
            type="button"
            class="flex w-full min-w-0 items-start gap-2 text-start text-13-regular leading-5 text-v2-text-text-muted"
            aria-expanded={expandable() ? props.open : undefined}
            disabled={!expandable()}
            onClick={() => props.onOpenChange(!props.open)}
          >
            <span class="flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
              <Icon name={!retried() && work().lines.every((line) => line.error !== undefined) && work().lines.length ? "outline-hexagonal-warning" : "check"} size="small" />
            </span>
            <span class="min-w-0 break-words">{retried() ?? title()}</span>
            <Show when={expandable()}>
              <Icon
                name="outline-chevron-right"
                size="small"
                class="mt-0.5 shrink-0"
                classList={{ "rotate-90": props.open }}
                aria-hidden="true"
              />
            </Show>
          </button>
          <Show when={props.open && expandable()}>
            <div data-component="context-tool-group-list" class="ps-7 text-13-regular text-v2-text-text-muted">
              <For each={work().lines}>
                {(line) => (
                  <div data-slot="context-tool-group-item">
                    <Show when={line.error} fallback={<div data-slot="context-tool-group-prefix">{line.text}</div>}>
                      {(error) => (
                        <ToolErrorCard
                          tool={line.tool.name}
                          title={line.text}
                          summary={i18n.t("ui.timeline.plain.failed")}
                          error={error()}
                        />
                      )}
                    </Show>
                  </div>
                )}
              </For>
              <For each={extras()}>{(part) => <div data-slot="context-tool-group-item">{part.render()}</div>}</For>
            </div>
          </Show>
        </div>
      )}
    </Show>
  )
}
