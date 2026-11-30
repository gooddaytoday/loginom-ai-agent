import type { OpenCodeClient, SessionMessageInfo } from "@opencode/client/promise"
import type { OriginCall, RecoveryMessage, RetryOrigin } from "./machine"

async function* assistantPages(client: OpenCodeClient, sessionID: string, lifetime: AbortSignal) {
  const seen = new Set<string>()
  let cursor: string | undefined

  while (!lifetime.aborted) {
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(12_000)])

    const page = await client.message
      .list({ sessionID, limit: 50, cursor, type: "assistant" }, { signal })
      .catch(() => undefined)

    if (!page || signal.aborted) return

    yield page.data
    cursor = page.cursor.next ?? undefined

    if (!cursor || seen.has(cursor)) return

    seen.add(cursor)
  }
}

export async function readRecoveryHistory(client: OpenCodeClient, sessionID: string, lifetime: AbortSignal) {
  const history: RecoveryMessage[] = []

  for await (const page of assistantPages(client, sessionID, lifetime)) {
    for (const message of page) {
      if (message.type !== "assistant") continue

      const content = message.content.filter(
        (part) =>
          part.type === "tool" &&
          part.name.startsWith("loginom_") &&
          part.state.status !== "streaming" &&
          part.state.metadata?.loginom !== undefined,
      )

      if (content.length) history.push({ type: "assistant", id: message.id, content })
    }
  }

  return history.reverse()
}

export async function readRetryOrigins(
  client: OpenCodeClient,
  sessionID: string,
  origins: readonly RetryOrigin[],
  lifetime: AbortSignal,
) {
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(12_000)])
  const result = new Map<string, OriginCall>()

  const remember = (message: SessionMessageInfo, origin: RetryOrigin) => {
    if (message.type !== "assistant" || message.time.created > origin.before) return

    const call = message.content.find(
      (part) => part.type === "tool" && part.id === origin.callID && part.name.startsWith("loginom_"),
    )

    if (call?.type === "tool") result.set(origin.callID, { messageID: message.id, call })
  }

  for (const origin of origins) {
    if (!origin.messageID || signal.aborted) continue

    const message = await client.session.message
      .get({ sessionID, messageID: origin.messageID }, { signal })
      .catch(() => undefined)

    if (message?.id === origin.messageID) remember(message, origin)
  }

  const legacy = origins.filter((origin) => !origin.messageID)

  if (!legacy.length) return result

  for await (const page of assistantPages(client, sessionID, signal)) {
    for (const message of page) {
      for (const origin of legacy) {
        if (!result.has(origin.callID)) remember(message, origin)
      }
    }

    if (legacy.every((origin) => result.has(origin.callID))) break
  }

  return result
}
