import { Option, Schema } from "effect"
import { createMemo, For, Match, Show, Switch, type Accessor } from "solid-js"
import { Dynamic } from "solid-js/web"
import type { SessionMessageAssistant } from "@opencode/client/promise"
import { timelinePreset, type TimelineDetail } from "@opencode/session-ui/timeline/detail"
import { TimelineRow } from "@opencode/session-ui/timeline/projection"
import { createTurnPresentationProjection } from "@opencode/session-ui/timeline/turn-presentation"
import {
  TurnPresentation,
  type TurnPresentationFooterProps,
  type TurnPresentationInput,
  type TurnPresentationValue,
} from "@opencode/plugin/gui/builtin"
import { Icon } from "@opencode/ui/icon"
import { SessionTurn } from "@opencode/util/session-turn"
import { followsPlan } from "@/composer/planning"
import { usePluginHost } from "@/runtime/plugin/host"
import { sessionTodos } from "@opencode/session-ui/todos"
import type { TimelineSessionSource } from "./controller"
import type { createTimelineProjection } from "./projection"

type Summary = Extract<TurnPresentationValue, { kind: "summary" }>

const decodeExecutionStart = Schema.decodeUnknownOption(Schema.Number.check(Schema.isFinite()))

export type TurnDisclosure = {
  open: (id: string) => boolean
  setOpen: (id: string, open: boolean) => void
}

export function createTurnPresentation(
  base: ReturnType<typeof createTimelineProjection>,
  disclosure: TurnDisclosure,
  detail: Accessor<TimelineDetail>,
  session: Pick<TimelineSessionSource["data"], "status" | "info">,
  sessionKey: Accessor<string>,
  pending: Accessor<ReadonlySet<string>>,
) {
  const host = usePluginHost()

  const forcedOpen = createMemo(() => {
    const preset = timelinePreset(detail())?.id

    return preset === "detailed" || preset === "everything"
  })

  const open = (id: string) => forcedOpen() || disclosure.open(id)

  const descriptions = createMemo(() => {
    const entries = host.items(TurnPresentation)
    const views = new Map<string, TurnPresentationValue>()
    const summaryOwners = new Map<string, string>()
    const footers = new Map<string, {
      value: Summary
      prompts: readonly string[]
      messages: readonly SessionMessageAssistant[]
    }>()
    const completedByPrompt = new Map<string, Summary>()

    if (!entries.length) return { views, summaryOwners, footers, completedByPrompt }

    const key = sessionKey()

    const describe = (input: TurnPresentationInput) => {
      for (const entry of entries) {
        try {
          const value = entry.value.describe(input)

          if (value) return value
        } catch (error) {
          queueMicrotask(() => host.fail(entry.plugin, error))
        }
      }
    }

    const complete = (
      prompts: readonly string[],
      messages: readonly SessionMessageAssistant[],
      durationMs: number,
      succeeded: boolean,
    ) => {
      const first = prompts[0]
      const last = prompts.at(-1)

      if (!first || !last) return

      const value = describe({ sessionKey: key, phase: "completed", messages, durationMs })
      if (value?.kind !== "summary") return

      if (value.footer) footers.set(last, { value, prompts, messages })
      for (const id of prompts) completedByPrompt.set(id, value)

      if (!succeeded || !value.label) return

      views.set(first, value)
      for (const id of prompts) summaryOwners.set(id, first)
    }

    const plan = (id: string, messages: readonly SessionMessageAssistant[]) => {
      const value = describe({
        sessionKey: key,
        phase: "working",
        messages,
        todos: sessionTodos(messages),
        planned: followsPlan([...base.messageByID().values()], messages),
      })
      if (value) views.set(id, value)
    }

    const waiting = pending()
    const transcript = [...base.messageByID().values()]
    const idleIndex = transcript.findIndex((message) => message.type === "idle")
    const firstIdle = transcript[idleIndex]
    const recordedStart = Option.getOrUndefined(decodeExecutionStart(firstIdle?.metadata?.executionStartedAt))
    const busy = session.info()?.time.busy

    // A session only keeps its latest start, which may be from an execution after the first idle marker.
    const start = recordedStart ?? (firstIdle && busy !== undefined && busy > firstIdle.time.created ? undefined : busy)

    const firstModern = start === undefined ? -1 : transcript.findIndex((message) => message.time.created >= start)
    const legacyEnd = firstModern >= 0 ? firstModern : firstIdle ? 0 : transcript.length

    // Without a start, prompts before the first idle may be corrections or independent legacy turns.
    // Leave those rows visible. The idle marker still bounds the executions that follow it.
    const executionStart = firstIdle && start === undefined ? idleIndex + 1 : legacyEnd
    const legacySteps = new Map(transcript.slice(0, legacyEnd).map((message, index) => [message.id, index]))
    const phases = base.turnPhaseByID()

    const working = (id: string) => {
      const phase = phases.get(id)?.status

      return phase === "working" || phase === "thinking" || phase === "retrying"
    }

    for (const [id, messages] of base.assistantMessagesByParent()) {
      if (base.messageByID().get(id)?.type !== "user" || waiting.has(id)) continue

      const last = messages.at(-1)
      const index = last && legacySteps.get(last.id)

      if (index === undefined) continue

      if (!firstIdle && start === undefined && working(id)) {
        plan(id, messages)
        continue
      }

      const phase = phases.get(id)?.status

      if (start === undefined && !firstIdle && session.status().type !== "idle") continue

      if (phase === "idle" && last?.time.completed !== undefined) {
        complete([id], messages, SessionTurn.duration(transcript, last, { legacy: true, index }), true)
      } else if (phase === "failed" || phase === "interrupted") {
        complete([id], messages, 0, false)
      }
    }

    // Display segments are still anchored to their own prompts. A successful idle settles all segments since
    // the execution began, so one summary and its disclosure own the steps before and after a steer.
    let inputTime: number | undefined
    let users: string[] = []
    let messages: SessionMessageAssistant[] = []

    for (const message of transcript.slice(executionStart)) {
      if (message.type === "user" && waiting.has(message.id)) continue

      if (message.type === "user" || message.type === "synthetic") inputTime ??= message.time.created

      if (message.type === "user") users.push(message.id)

      if (message.type === "assistant") messages.push(message)

      if (message.type !== "idle") continue

      const completed = messages.at(-1)?.time.completed

      if (inputTime !== undefined && messages.length) {
        complete(
          users,
          messages,
          Math.max(0, (completed ?? message.time.created) - inputTime),
          message.outcome === "succeeded" && completed !== undefined,
        )
      }

      inputTime = undefined
      users = []
      messages = []
    }

    const active = users.findLast(working)

    if (active) plan(active, messages)

    return { views, summaryOwners, footers, completedByPrompt }
  })

  const description = (id: string) => descriptions().views.get(id)
  const summaryOwner = (id: string) => descriptions().summaryOwners.get(id) ?? id

  const footer = (id: string) => descriptions().footers.get(id)

  return {
    description,
    summaryOwner,
    footer,
    keepToolVisible: (id: string, toolID: string) =>
      descriptions().completedByPrompt.get(id)?.visibleToolIDs?.includes(toolID) === true,
    hasSummary: (id: string) => description(summaryOwner(id))?.kind === "summary",
    open,
    forcedOpen,
    projection: createTurnPresentationProjection({
      base,
      presentation: description,
      summaryOwner,
      footer: (id) => footer(id) !== undefined,
      open,
      setOpen: disclosure.setOpen,
    }),
  }
}

const marker = { completed: "✓", in_progress: "●", pending: "○" }

export function TurnPresentationRow(props: {
  row: TimelineRow.TurnPresentation
  value: TurnPresentationValue
  turn?: TurnPresentationFooterProps
  open: boolean
  forcedOpen: boolean
  toggle: () => void
  padding: Accessor<string>
  centered: boolean
}) {
  return (
    <div
      data-message-id={props.row.userMessageID}
      data-timeline-row={props.row._tag}
      class={`w-full min-w-0 pt-2 empty:hidden text-13-regular leading-text-compact text-v2-text-text-muted ${props.padding()}`}
      classList={{ "md:max-w-session md:mx-auto": props.centered }}
    >
      <Switch>
        <Match when={props.row.placement === "footer" && props.value.kind === "summary" && props.value.footer}>
          {(footer) => <Dynamic component={footer()} {...props.turn!} />}
        </Match>
        <Match when={props.value.kind === "plan" && props.value}>
          {(value) => (
            <>
              <Show when={value().titled}>
                <p aria-hidden="true" class="pb-1.5 text-[15px] font-[600] text-v2-text-text-base">
                  {value().label}
                </p>
              </Show>
              <ol
                aria-label={value().label}
                class="grid pb-2"
                classList={{ "gap-1": !value().titled, "divide-y divide-v2-border-border-base": value().titled }}
              >
                <For each={value().items}>
                  {(item) => (
                    <li
                      class="flex items-baseline gap-2"
                      classList={{ "py-2 text-[14px] text-v2-text-text-base": value().titled }}
                    >
                      <span
                        aria-hidden="true"
                        class="w-4 shrink-0 text-center"
                        classList={{
                          "text-v2-state-fg-success": value().titled && item.status === "completed",
                          "text-v2-text-text-accent": value().titled && item.status === "in_progress",
                        }}
                      >
                        {marker[item.status]}
                      </span>
                      <Show when={!value().titled}>
                        <span class="sr-only">{item.statusLabel} </span>
                      </Show>
                      <span
                        aria-current={item.status === "in_progress" ? "step" : undefined}
                        class="min-w-0 wrap-break-word"
                      >
                        {item.text}
                      </span>
                      <Show when={value().titled}>
                        <span
                          class="ms-auto shrink-0 ps-3 text-v2-text-text-muted"
                          classList={{ "sr-only": item.status === "pending" }}
                        >
                          {item.statusLabel}
                        </span>
                      </Show>
                    </li>
                  )}
                </For>
              </ol>
            </>
          )}
        </Match>
        <Match when={props.value.label}>
          {(label) => (
            <button
              type="button"
              aria-expanded={props.open}
              disabled={props.forcedOpen}
              class="flex min-w-0 max-w-full items-baseline gap-1.5 rounded py-1 text-start enabled:cursor-pointer enabled:hover:text-text-strong"
              onClick={props.toggle}
            >
              <Icon
                name={props.open ? "outline-chevron-down" : "outline-chevron-right"}
                size="small"
                class="relative top-0.5 shrink-0 self-start"
              />
              <span class="min-w-0 wrap-break-word">{label()}</span>
            </button>
          )}
        </Match>
      </Switch>
    </div>
  )
}
