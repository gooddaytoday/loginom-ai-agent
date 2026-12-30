import { Predicate } from "effect"
import { createMemo } from "solid-js"
import { Timeline, type createReactiveTimelineProjection } from "./projection"
import { TimelineRow, type PartRef } from "./timeline-row"

type Projection = ReturnType<typeof createReactiveTimelineProjection>

type Presentation = { kind: "plan" } | { kind: "summary"; summarizedParts: readonly PartRef[] }

export function createTurnPresentationProjection(input: {
  base: Projection
  presentation: (id: string) => Presentation | undefined
  summaryOwner: (id: string) => string
  footer: (id: string) => boolean
  open: (id: string) => boolean
  setOpen: (id: string, open: boolean) => void
}) {
  const base = input.base

  const hiddenRefs = (row: TimelineRow.AssistantPart) => {
    const owner = input.summaryOwner(row.userMessageID)
    const presentation = input.presentation(owner)

    if (presentation?.kind !== "summary" || input.open(owner) || row.group.type === "file") return []

    const refs = row.group.type === "part" ? [row.group.ref] : row.group.refs

    return refs.filter((ref) => {
      const content = Timeline.resolveContent(base.messageByID().get(ref.messageID), ref.partID)

      return (
        content?.type === "reasoning" ||
        (presentation.summarizedParts.some((part) => part.messageID === ref.messageID && part.partID === ref.partID) &&
          content?.type === "tool" &&
          (content.state.status === "completed" || content.state.status === "error") &&
          (content.state.content ?? []).every((item) => item.type === "text"))
      )
    })
  }

  const rows = createMemo(() => {
    const native = base.rows()

    const project = (row: TimelineRow.TimelineRow): TimelineRow.TimelineRow[] => {
      if (Predicate.isTagged(row, "UserMessage") && input.presentation(row.userMessageID))
        return [row, new TimelineRow.TurnPresentation({ userMessageID: row.userMessageID, placement: "header" })]

      if (Predicate.isTagged(row, "Worked") && row.instructions) {
        const owner = input.summaryOwner(row.userMessageID)

        if (input.presentation(owner)?.kind === "summary")
          return [new TimelineRow.Worked({ ...row, summarized: true })]
      }

      if (!Predicate.isTagged(row, "AssistantPart")) return [row]

      const hidden = hiddenRefs(row)

      if (!hidden.length) return [row]

      if (row.group.type === "part" || hidden.length === row.group.refs.length) {
        // Keep the result beneath the turn when its last activity is folded.
        return base.lastAssistantGroupKey().get(row.userMessageID) === row.group.key
          ? [new TimelineRow.AssistantPart({ ...row, resultOnly: true })]
          : []
      }

      const folded = new Set(hidden)

      return [
        new TimelineRow.AssistantPart({
          ...row,
          // The remaining steps have their own disclosure, so closing them cannot close the whole group.
          group: {
            ...row.group,
            key: `${row.group.key}:turn-summary`,
            refs: row.group.refs.filter((ref) => !folded.has(ref)),
          },
        }),
      ]
    }

    const displayed = native.flatMap((row, index) => {
      const projected = project(row)
      const id = row.userMessageID

      if (native[index + 1]?.userMessageID !== id && input.footer(id))
        projected.push(new TimelineRow.TurnPresentation({ userMessageID: id, placement: "footer" }))

      return projected
    })

    return displayed.length === native.length && displayed.every((row, index) => row === native[index])
      ? native
      : displayed
  })

  const index = createMemo(() => {
    const native = rows() === base.rows()

    if (native)
      return {
        byKey: base.rowByKey(),
        first: base.messageRowIndex(),
        last: base.messageLastRowIndex(),
        assistant: base.lastAssistantGroupKey(),
      }

    const byKey = new Map<string, TimelineRow.TimelineRow>()
    const first = new Map<string, number>()
    const last = new Map<string, number>()
    const assistant = new Map<string, string>()

    rows().forEach((row, index) => {
      byKey.set(TimelineRow.key(row), row)

      if (!first.has(row.userMessageID)) first.set(row.userMessageID, index)
      last.set(row.userMessageID, index)
      if (Predicate.isTagged(row, "AssistantPart")) assistant.set(row.userMessageID, row.group.key)
    })

    return { byKey, first, last, assistant }
  })

  return {
    ...base,
    rows,
    rowByKey: () => index().byKey,
    messageRowIndex: () => index().first,
    messageLastRowIndex: () => index().last,
    lastAssistantGroupKey: () => index().assistant,
    revealActivity(matches: (ref: PartRef) => boolean) {
      const row = base.rows().find((row) => Predicate.isTagged(row, "AssistantPart") && hiddenRefs(row).some(matches))

      if (row) input.setOpen(input.summaryOwner(row.userMessageID), true)
    },
  }
}
