import type { SessionMessageAssistantTool } from "@opencode/client/promise"
import { useI18n } from "@opencode/ui/context/i18n"
import { TextShimmer } from "@opencode/ui/text-shimmer"
import { createMemo, For, Show, type JSX } from "solid-js"
import { BasicTool } from "../components/basic-tool"
import { ToolErrorCard } from "../components/tool-error-card"
import { useData } from "../context/data"
import { plainWork } from "./plain-work"

/** The host's plain-words stand-in for a group of calls and thoughts. */
export function PlainWorkGroup(props: {
  parts: readonly (
    | SessionMessageAssistantTool
    | { type: "reasoning"; id: string }
    | { type: "notice" | "shell" | "text"; id: string; render: () => JSX.Element }
  )[]
  busy: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const i18n = useI18n()
  const data = useData()
  const running = () =>
    props.busy ||
    props.parts.some(
      (part) => part.type === "tool" && (part.state.status === "running" || part.state.status === "streaming"),
    )
  const work = createMemo(() => plainWork(props.parts, running(), data.toolRenderers?.activity, (key) => i18n.t(key)))
  const extras = createMemo(() => props.parts.flatMap((part) => ("render" in part ? [part] : [])))
  // One step that went well is all said by the title.
  const expandable = () =>
    work().lines.length > 1 || extras().length > 0 || work().lines.some((line) => line.error !== undefined)

  return (
    <Show when={work().title}>
      {(title) => (
        <div
          data-component="collapsed-tool-group"
          data-timeline-part-ids={props.parts.map((part) => part.id).join(",")}
        >
          <BasicTool
            icon="glasses"
            status={running() ? "running" : "completed"}
            compact
            hasContent
            hideDetails={!expandable()}
            allowOpenWhilePending
            open={props.open && expandable()}
            onOpenChange={props.onOpenChange}
            trigger={
              <div data-component="context-tool-group-trigger" aria-label={title()}>
                <span data-slot="context-tool-group-title">
                  <span data-slot="basic-tool-tool-title">
                    <Show when={running()} fallback={title()}>
                      <TextShimmer text={title()} active />
                    </Show>
                  </span>
                </span>
              </div>
            }
          >
            <div data-component="context-tool-group-list">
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
          </BasicTool>
        </div>
      )}
    </Show>
  )
}
