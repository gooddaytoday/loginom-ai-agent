import type { SessionMessageAssistant, SessionMessageUser } from "@opencode/client/promise"
import { Schema } from "effect"
import { TimelineRow } from "./timeline-row"
import { isInterruptedError } from "./turn-phase-machine"

const isSourceKey = Schema.is(Schema.String)

export function instructionWorkedRow(
  turnID: string,
  steps: readonly SessionMessageAssistant[],
  sources?: ReadonlySet<string>,
) {
  if (!sources?.size) return

  const used = steps.some((step) => {
    const delivered: unknown = step.metadata?.instructionSources

    return Array.isArray(delivered) && delivered.some((key) => isSourceKey(key) && sources.has(key))
  })

  if (used) return new TimelineRow.Worked({ userMessageID: turnID, instructions: true })
}

export function workedDuration(
  user: SessionMessageUser | undefined,
  steps: readonly SessionMessageAssistant[],
  includeCompleted = false,
) {
  const start = user?.time.created ?? steps[0]?.time.created

  const stopped =
    steps.find((step) => isInterruptedError(step.error)) ??
    (includeCompleted ? steps.findLast((step) => step.time.completed !== undefined) : undefined)

  if (start === undefined || !stopped) return undefined

  const end =
    stopped.time.completed ??
    Math.max(
      stopped.time.created,
      ...stopped.content.flatMap((content) =>
        content.type === "text" ? [] : [content.time?.completed ?? content.time?.created ?? stopped.time.created],
      ),
    )

  return Math.max(0, end - start)
}
