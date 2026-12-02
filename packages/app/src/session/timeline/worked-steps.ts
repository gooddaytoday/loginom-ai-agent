import type { SessionMessageInfo } from "@opencode/client/promise"
import { Timeline, TimelineRow } from "@opencode/session-ui/timeline/projection"
import { Predicate } from "effect"

function isStep(
  row: TimelineRow.TimelineRow,
  messages: ReadonlyMap<string, SessionMessageInfo>,
  keepToolVisible?: (turnID: string, toolID: string) => boolean,
) {
  if (Predicate.isTagged(row, "Notice")) {
    const message = messages.get(row.messageID)

    return (
      message?.type === "skill" || (message?.type === "system" && message.metadata?.notice === "permission-replied")
    )
  }

  if (!Predicate.isTagged(row, "AssistantPart")) return false

  const refs = row.group.type === "part" ? [row.group.ref] : row.group.refs
  const parts = refs.map((ref) => Timeline.resolveContent(messages.get(ref.messageID), ref.partID))

  if (parts.some((part) => part?.type === "tool" && keepToolVisible?.(row.userMessageID, part.id))) return false

  const [part] = parts
  return row.group.type !== "part" || part?.type === "tool" || part?.type === "reasoning"
}

export function groupWorkedSteps(
  rows: TimelineRow.TimelineRow[],
  messages: ReadonlyMap<string, SessionMessageInfo>,
  liveTurn: string | undefined,
  keepToolVisible?: (turnID: string, toolID: string) => boolean,
  workedTurn?: (turnID: string) => string,
) {
  const turns = new Map<string, { key: string; steps: TimelineRow.TimelineRow[] }>()
  const parents = new Map<string, string>()

  const visible = rows.filter((row) => {
    if (Predicate.isTagged(row, "Worked") && row.instructions && row.userMessageID !== liveTurn) {
      turns.set(row.userMessageID, { key: TimelineRow.key(row), steps: [] })
    }

    const group = turns.get(workedTurn?.(row.userMessageID) ?? row.userMessageID)

    if (!group || !isStep(row, messages, keepToolVisible)) return true
    group.steps.push(row)
    parents.set(TimelineRow.key(row), group.key)

    return false
  })

  return { rows: parents.size ? visible : rows, turns, parents }
}
