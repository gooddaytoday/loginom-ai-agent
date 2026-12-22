import type { NavigationSession } from "@opencode/plugin/gui/builtin"

type Conversation = Pick<NavigationSession, "id" | "title" | "updated" | "activity">

/** Which start screen to show; undefined while the conversations are still loading. */
export function startCase(conversations: readonly Conversation[] | undefined) {
  if (!conversations) return

  return conversations.length ? ("day" as const) : ("first" as const)
}

/** The conversations offered under «Continue», latest first. */
export function recentRows(conversations: readonly Conversation[], now: number) {
  const today = new Date(now)
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).toDateString()

  return conversations
    .toSorted((a, b) => b.updated - a.updated)
    .slice(0, 3)
    .map((conversation) => {
      const day = new Date(conversation.updated).toDateString()

      return {
        id: conversation.id,
        title: conversation.title,
        updated: conversation.updated,
        when:
          day === today.toDateString()
            ? ("today" as const)
            : day === yesterday
              ? ("yesterday" as const)
              : ("earlier" as const),
        waits: conversation.activity === "input",
      }
    })
}
