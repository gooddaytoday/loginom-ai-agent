import type { CopyAnswer } from "./package-changes-again"
import type { GapReason } from "./package-changes-gap"

export const lineText = {
  unchanged: "changes.unchanged",
  deferred: "changes.reviewDeferred",
  unrecorded: "changes.reviewUnrecorded",
  original_changed: "changes.skipped.originalChanged",
  original_missing: "changes.skipped.originalMissing",
  copy_missing: "changes.skipped.copyMissing",
  copy_unsaved: "changes.skipped.copyUnsaved",
  copy_not_open: "changes.skipped.copyNotOpen",
  too_large: "changes.skipped.tooLarge",
  busy: "changes.skipped.busy",
  closed: "changes.skipped.closed",
  other_connection: "changes.skipped.otherConnection",
  unreadable: "changes.skipped.failed",
  failed: "changes.skipped.failed",
  comparing: "changes.again.comparing",
  unanswered: "changes.again.unanswered",
  originalEdits: "changes.again.originalEdits",
  viewOnly: "changes.again.viewOnly",
  unsaved: "changes.again.unsaved",
  unsavedLeft: "changes.again.unsavedLeft",
  notCompared: "changes.notCompared",
  earlierBelow: "changes.earlierBelow",
} as const satisfies Record<GapReason | "unrecorded", string> & Record<string, string>

export type Line = keyof typeof lineText

// Equal files need no second look, a large file stays large, a finished copy is compared with nothing, and an original
// that somebody changed stays changed.
const settled: ReadonlySet<Line> = new Set(["unchanged", "too_large", "closed", "originalEdits"])

export const canCompare = (line: readonly Line[]) => line.length > 0 && !line.some((part) => settled.has(part))

/**
 * What stands under the answer about a Save that has no card of its own. `below`: the card of the Save before it, by
 * what it has found out about the files since: they are the very same, they are other ones and it shows them (`changed`), it
 * could not tell and says so (`unavailable`), or nothing yet (`earlier`).
 */
export function copyLine(
  reason: GapReason | "unrecorded" | undefined,
  answer?: CopyAnswer,
  below?: "earlier" | "same" | "changed" | "unavailable",
): readonly Line[] {
  if (!reason) return []

  if (answer?.kind === "comparing") return ["comparing"]
  const earlier: Line[] = below === "earlier" ? ["earlierBelow"] : []

  if (answer?.kind === "failed") return ["unanswered", ...earlier]

  if (answer?.kind === "compared" && answer.found.kind !== "skipped") {
    const { found } = answer
    // Only the saved files were compared. What the runtime saw in the window can still be there, unless the service has looked.
    const left: Line[] = found.unsaved ?? reason === "copy_unsaved" ? ["unsavedLeft"] : []

    if (found.kind === "unchanged") return ["unchanged", ...left]

    if (found.originalChanged) return ["originalEdits", ...left]

    if (found.unsaved) return ["unsaved"]

    return [...(found.viewOnly ? ["viewOnly" as const] : []), ...left]
  }

  const why = answer?.kind === "compared" && answer.found.kind === "skipped" ? answer.found.reason : reason

  // The card tells these reasons beside the buttons that they take away. Other files of the copy mean that the original is back.
  if (below && below !== "changed" && (why === "original_changed" || why === "original_missing")) return ["notCompared", "earlierBelow"]

  if (below === "changed" || below === "same") return why === "copy_unsaved" ? ["unsavedLeft"] : []

  return [why, ...earlier]
}
