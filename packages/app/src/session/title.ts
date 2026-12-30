import type { SessionInfo } from "@opencode/client/promise"
import { displayLabel, isFallbackTitle } from "@opencode/util/session-title-fallback"

const pattern = /^(New session|Child session) - \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

/** A list's name for a conversation; `untitled` replaces the English default while it has no name of its own. */
export function sessionLabel(session: Pick<SessionInfo, "title" | "parentID">, untitled?: string) {
  if (untitled && (!session.title || isFallbackTitle(session.title))) return untitled

  return displayLabel(session)
}

export function sessionTitle(title?: string) {
  if (!title) return title
  const match = title.match(pattern)

  return match?.[1] ?? title
}
