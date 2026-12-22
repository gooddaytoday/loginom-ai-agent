import type { OpenCodeClient } from "@opencode/client/promise"
import { reviewAction } from "./catalog"

/** «Проверить пакет» starts the check itself: nothing is put into the message field. */
export function sendPackageReview(
  client: OpenCodeClient,
  sessionID: string,
  texts: { prompt: string; display: string },
  signal: AbortSignal,
) {
  return client.session.prompt(
    {
      sessionID,
      text: texts.prompt,
      skills: [{ id: reviewAction.id }],
      metadata: { displayText: texts.display, comments: [], attachments: [] },
    },
    { signal },
  )
}
