import type { FileSummary } from "@loginom-ai-agent/loginom-agent/file-summary"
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
        works: conversation.activity === "running",
      }
    })
}

/** Whether a file is a table by its name. Only such a file is read before the task is sent. */
export const isTable = (filename: string) => /\.(csv|tsv|txt|xlsx)$/i.test(filename)

/** The attached files the card names. A package has a card of its own above the field. */
export const describedFiles = <File extends { filename: string }>(files: readonly File[]) =>
  files.filter((file) => !/\.lgp$/i.test(file.filename))

/** What the card offers, the main action first: only what these columns allow. */
export function fileActions(columns: Extract<FileSummary, { status: "table" }>["columns"]) {
  const numbers = columns.filter((column) => column.kind === "number")

  if (!numbers.length) return ["errors" as const]

  if (!columns.some((column) => column.kind === "date")) return ["totals" as const, "dashboard" as const, "errors" as const]

  // A column's name does not say what it means: a payment's amount is not revenue.
  return ["months" as const, "dashboard" as const, "forecast" as const, "errors" as const]
}
