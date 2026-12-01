import type { SessionMessageAssistant, SessionMessageUser } from "@opencode/client/promise"
import { TimelineRow } from "./timeline-row"
import { isInterruptedError } from "./turn-phase-machine"

export function instructionWorkedRow(turnID: string, steps: readonly SessionMessageAssistant[], source?: string) {
  if (!source) return

  const used = steps.some((step) => {
    const sources: unknown = step.metadata?.instructionSources

    return Array.isArray(sources) && sources.includes(source)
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
