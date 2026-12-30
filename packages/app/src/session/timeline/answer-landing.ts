import type { SessionMessageInfo } from "@opencode/client/promise"
import { Timeline, TimelineRow } from "@opencode/session-ui/timeline/projection"
import { Predicate } from "effect"
import { createEffect, createMemo, onCleanup, untrack, type Accessor } from "solid-js"
import type { TimelineFollow } from "./follow"

/** Where the last turn's answer begins: its last text. None for a turn that was stopped or failed. */
export function answerAnchor(
  rows: readonly TimelineRow.TimelineRow[],
  messages: ReadonlyMap<string, SessionMessageInfo>,
) {
  const turn = rows.at(-1)?.userMessageID
  const own = rows.filter((row) => row.userMessageID === turn)

  if (own.some((row) => Predicate.isTagged(row, "Error") || Predicate.isTagged(row, "TurnDivider"))) return

  const parts = own.flatMap((row) =>
    Predicate.isTagged(row, "AssistantPart") && row.group.type === "part"
      ? [{ key: TimelineRow.key(row), ref: row.group.ref }]
      : [],
  )

  if (
    parts.some((part) => {
      const message = messages.get(part.ref.messageID)

      return message?.type === "assistant" && !!message.error
    })
  )
    return

  const text = parts.findLast(
    (part) => Timeline.resolveContent(messages.get(part.ref.messageID), part.ref.partID)?.type === "text",
  )

  return text && { key: text.key, partID: text.ref.partID }
}

/**
 * Puts the start of a finished answer at the top, when a turn ends or a finished conversation opens, for a reader who
 * was following the end. Blocks that arrive below it then leave the view alone. A new turn follows the end again.
 */
export function createAnswerLanding(input: {
  sessionKey: Accessor<string>
  enabled: Accessor<boolean>
  /** The route points at a message: that view wins, and a turn that ends meanwhile is not landed on later. */
  linked: Accessor<boolean>
  working: Accessor<boolean>
  /** The rows are mounted and shown. */
  ready: Accessor<boolean>
  rows: Accessor<readonly TimelineRow.TimelineRow[]>
  messages: Accessor<ReadonlyMap<string, SessionMessageInfo>>
  follow: TimelineFollow
  pin: () => void
  toEnd: () => void
}) {
  const answer = createMemo(
    () => (input.ready() && !input.working() ? answerAnchor(input.rows(), input.messages()) : undefined),
    undefined,
    { equals: (left, right) => left?.partID === right?.partID && left?.key === right?.key },
  )
  let session: string | undefined
  let pending = true
  let frame: number | undefined
  const cancel = () => {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
  }
  const held = () => input.follow.anchor()?.answer && input.follow.anchor()

  createEffect(() => {
    const key = input.sessionKey()
    const enabled = input.enabled()
    const working = input.working()
    const ready = input.ready()
    const next = answer()
    const linked = input.linked()

    untrack(() => {
      if (key !== session) {
        session = key
        pending = true
        cancel()
      }

      if (working) {
        pending = true
        cancel()

        if (!held()) return
        input.follow.dispatch({ type: "follow" })
        input.toEnd()

        return
      }

      if (!enabled || !ready) return
      // The transcript caught up with a newer turn after the conversation opened.
      const moved = !!held() && !!next && held()!.partID !== next.partID

      if (!pending && !moved) return
      pending = false
      cancel()

      if (!next || linked) return
      // A frame later: the ended turn is laid out and a session switch has finished its own scroll to the end.
      frame = requestAnimationFrame(() => {
        frame = undefined

        if (moved) input.follow.dispatch({ type: "follow" })
        input.follow.dispatch({ type: "answer", anchor: next })

        if (held()) input.pin()
      })
    })
  })

  onCleanup(cancel)
}
