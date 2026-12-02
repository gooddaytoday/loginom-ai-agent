import { Predicate } from "effect"
import { createMemo, For, type Accessor } from "solid-js"
import { Dynamic } from "solid-js/web"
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
import type { SessionMessageAssistant, SessionMessageIdle } from "@opencode/client/promise"
import { SessionTurn } from "@opencode/util/session-turn"
import { usePluginHost } from "@/runtime/plugin/host"
import { sessionTodos } from "../composer/todos"
import type { createTimelineProjection } from "./projection"

export type TurnDisclosure = {
  open: (id: string) => boolean
  setOpen: (id: string, open: boolean) => void
}

export function createTurnPresentation(
  base: ReturnType<typeof createTimelineProjection>,
  disclosure: TurnDisclosure,
  detail: Accessor<TimelineDetail>,
  sessionKey: Accessor<string>,
  working: Accessor<boolean>,
  pending: Accessor<ReadonlySet<string>>,
) {
  const host = usePluginHost()

  const forcedOpen = createMemo(() => {
    const preset = timelinePreset(detail())?.id

    return preset === "detailed" || preset === "everything"
  })

  const instructionTurns = createMemo(() => new Set(
    base.rows().flatMap((row) => Predicate.isTagged(row, "Worked") && row.instructions ? [row.userMessageID] : []),
  ))

  const turns = createMemo(() => {
    const entries = host.items(TurnPresentation)
    type Turn = {
      prompts: string[]
      messages: SessionMessageAssistant[]
      marker?: SessionMessageIdle
      view?: TurnPresentationValue
      phase?: TurnPresentationInput["phase"]
      instructions?: boolean
    }
    const byPrompt = new Map<string, Turn>()
    if (!entries.length) return byPrompt

    const transcript = [...base.messageByID().values()]
    const active = base.activeMessageID()
    const live = working()
    const waiting = pending()
    const instructions = instructionTurns()
    // Modern executions end at idle. A markerless live transcript can be the first execution with steers.
    const perPrompt = !live && SessionTurn.legacy(transcript)
    const phases = base.turnPhaseByID()
    const key = sessionKey()
    const groups: Turn[] = []
    let turn: Turn | undefined

    for (const message of transcript) {
      if (message.type === "idle") {
        if (turn) turn.marker = message
        turn = undefined
      } else if (message.type === "user" && !waiting.has(message.id)) {
        if (!turn || perPrompt) {
          turn = { prompts: [], messages: [] }
          groups.push(turn)
        }
        turn.prompts.push(message.id)
        turn.instructions ||= instructions.has(message.id)
        byPrompt.set(message.id, turn)
      } else if (message.type === "assistant") {
        turn?.messages.push(message)
      }
    }

    for (const group of groups) {
      const first = group.prompts[0]
      const last = group.prompts.at(-1)
      if (!first || !last) continue

      const phase = phases.get(last)?.status
      const terminal = phase === "failed" || phase === "interrupted"
      const step = group.messages.findLast((message) => message.time.completed !== undefined)
      const started = base.messageByID().get(first)?.time.created
      const ending =
        group.marker?.time.created ?? step?.time.completed ?? (terminal ? group.messages.at(-1)?.time.created : undefined)
      let input: TurnPresentationInput

      if (!group.marker && active === last && live && !terminal) {
        input = { phase: "working", sessionKey: key, messages: group.messages, todos: sessionTodos(group.messages) }
      } else if (ending !== undefined && started !== undefined && group.messages.length) {
        input = {
          phase: "completed",
          sessionKey: key,
          messages: group.messages,
          durationMs: Math.max(0, ending - started),
        }
      } else {
        continue
      }

      group.phase = input.phase
      for (const entry of entries) {
        try {
          const value = entry.value.describe(input)

          if (!value) continue
          group.view = value
          break
        } catch (error) {
          queueMicrotask(() => host.fail(entry.plugin, error))
        }
      }
    }

    return byPrompt
  })

  const description = (id: string) => turns().get(id)?.view
  const opener = (id: string) => turns().get(id)?.prompts[0] ?? id
  const open = (id: string) => forcedOpen() || disclosure.open(opener(id))

  const keepToolVisible = (id: string, toolID: string) => {
    const value = description(id)

    return value?.kind === "summary" && value.visibleToolIDs?.includes(toolID) === true
  }

  return {
    keepToolVisible,
    opener,
    prompts: (id: string) => turns().get(id)?.prompts ?? [id],
    messages: (id: string) => turns().get(id)?.messages ?? base.assistantMessagesByParent().get(id) ?? [],
    description,
    open,
    forcedOpen,
    projection: createTurnPresentationProjection({
      base,
      presentation: (id) => {
        if (opener(id) !== id) return
        const turn = turns().get(id)
        if (turn?.phase === "completed" && turn.instructions) return "instructions"
        return turn?.view?.label ? turn.view.kind : undefined
      },
      replacesInstructions: (id) => turns().get(id)?.phase !== undefined,
      collapse: (id) => {
        const turn = turns().get(id)
        return turn?.view?.kind === "summary" && !!turn.view.label && !turn.instructions && !open(id)
      },
      footer: (id) => {
        const turn = turns().get(id)
        return turn?.prompts.at(-1) === id && turn.view?.kind === "summary" && !!turn.view.footer
      },
      keepToolVisible,
      reveal: (id) => disclosure.setOpen(opener(id), true),
    }),
  }
}

const marker = { completed: "✓", in_progress: "●", pending: "○" }

export function TurnPresentationRow(props: {
  row: TimelineRow.TurnPresentation
  value: TurnPresentationValue
  turn: TurnPresentationFooterProps
  open: boolean
  forcedOpen: boolean
  toggle: () => void
  padding: Accessor<string>
  centered: boolean
}) {
  const footer = () => (props.value.kind === "summary" ? props.value.footer : undefined)

  return (
    <div
      data-message-id={props.row.userMessageID}
      data-timeline-row={props.row._tag}
      class={`w-full min-w-0 pt-2 empty:hidden text-13-regular leading-text-compact text-v2-text-text-muted ${props.padding()}`}
      classList={{ "md:max-w-session md:mx-auto": props.centered }}
    >
      {(() => {
        if (props.row.placement === "footer") return <Dynamic component={footer()} {...props.turn} />

        const value = props.value

        if (value.kind === "plan")
          return (
            <ol aria-label={value.label} class="grid gap-1 pb-2">
              <For each={value.items}>
                {(item) => (
                  <li class="flex items-baseline gap-2">
                    <span aria-hidden="true" class="w-4 shrink-0 text-center">
                      {marker[item.status]}
                    </span>
                    <span class="sr-only">{item.statusLabel} </span>
                    <span
                      aria-current={item.status === "in_progress" ? "step" : undefined}
                      class="min-w-0 wrap-break-word"
                    >
                      {item.text}
                    </span>
                  </li>
                )}
              </For>
            </ol>
          )

        return (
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
            <span class="min-w-0 wrap-break-word">{value.label}</span>
          </button>
        )
      })()}
    </div>
  )
}
