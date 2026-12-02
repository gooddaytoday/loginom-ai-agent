import type { SessionMessageInfo } from "@opencode/client/promise"
import { Timeline, TimelineRow } from "@opencode/session-ui/timeline/projection"
import { Predicate } from "effect"

function isStep(row: TimelineRow.TimelineRow, messages: ReadonlyMap<string, SessionMessageInfo>) {
  if (Predicate.isTagged(row, "Notice")) {
    const message = messages.get(row.messageID)

    return (
      message?.type === "skill" || (message?.type === "system" && message.metadata?.notice === "permission-replied")
    )
  }

  if (!Predicate.isTagged(row, "AssistantPart")) return false

  if (row.group.type !== "part") return true

  const part = Timeline.resolveContent(messages.get(row.group.ref.messageID), row.group.ref.partID)

  return part?.type === "tool" || part?.type === "reasoning"
}

export function groupWorkedSteps(
  rows: TimelineRow.TimelineRow[],
  messages: ReadonlyMap<string, SessionMessageInfo>,
  liveTurn: string | undefined,
) {
  const turns = new Map<string, { key: string; steps: TimelineRow.TimelineRow[] }>()
  const parents = new Map<string, string>()

  const visible = rows.filter((row) => {
    if (Predicate.isTagged(row, "Worked") && row.instructions && row.userMessageID !== liveTurn) {
      turns.set(row.userMessageID, { key: TimelineRow.key(row), steps: [] })
    }

    const group = turns.get(row.userMessageID)

    if (!group || !isStep(row, messages)) return true
    group.steps.push(row)
    parents.set(TimelineRow.key(row), group.key)

    return false
  })

  return { rows: parents.size ? visible : rows, turns, parents }
}
