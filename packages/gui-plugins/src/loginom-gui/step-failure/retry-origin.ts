import type { OpenCodeClient, SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"
import type { RetryOrigin } from "./machine"

export async function readRetryOrigins(
  client: OpenCodeClient,
  sessionID: string,
  origins: readonly RetryOrigin[],
  lifetime: AbortSignal,
) {
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(12_000)])
  const result = new Map<string, SessionMessageAssistantTool>()

  const remember = (message: SessionMessageInfo, origin: RetryOrigin) => {
    if (message.type !== "assistant" || message.time.created > origin.before) return

    const call = message.content.find(
      (part) => part.type === "tool" && part.id === origin.callID && part.name.startsWith("loginom_"),
    )

    if (call?.type === "tool") result.set(origin.callID, call)
  }

  for (const origin of origins) {
    if (!origin.messageID || signal.aborted) continue

    const message = await client.session.message
      .get({ sessionID, messageID: origin.messageID }, { signal })
      .catch(() => undefined)

    if (message?.id === origin.messageID) remember(message, origin)
  }

  const legacy = origins.filter((origin) => !origin.messageID)
  const seen = new Set<string>()
  let cursor: string | undefined

  while (!signal.aborted && legacy.some((origin) => !result.has(origin.callID))) {
    const page = await client.message
      .list({ sessionID, limit: 50, cursor, type: "assistant" }, { signal })
      .catch(() => undefined)

    if (!page || signal.aborted) break

    for (const message of page.data) {
      for (const origin of legacy) {
        if (!result.has(origin.callID)) remember(message, origin)
      }
    }

    cursor = page.cursor.next ?? undefined

    if (!cursor || seen.has(cursor)) break

    seen.add(cursor)
  }

  return result
}
