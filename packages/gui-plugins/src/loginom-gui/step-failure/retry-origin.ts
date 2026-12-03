import { ClientError, isUnknownError, type OpenCodeClient, type SessionMessageInfo } from "@opencode/client/promise"
import { Effect, Predicate, Schedule } from "effect"
import type { OriginCall, RecoveryMessage, RetryOrigin } from "./machine"

export async function* messagePages(
  client: OpenCodeClient,
  sessionID: string,
  lifetime: AbortSignal,
  { limit, type }: { limit: number; type?: "assistant" },
) {
  const seen = new Set<string>()
  let cursor: string | undefined

  while (!lifetime.aborted) {
    const page = await Effect.runPromise(
      Effect.tryPromise({
        try: (signal) =>
          client.message.list(
            { sessionID, limit, cursor, type },
            { signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) },
          ),
        catch: (error) => error,
      }).pipe(
        Effect.retry({
          schedule: Schedule.min([Schedule.exponential("250 millis"), Schedule.spaced("5 seconds")]),
          while: (error) => {
            if (isUnknownError(error)) return true

            if (!(error instanceof ClientError)) return false

            if (error.reason === "Transport") return true

            const status = Predicate.isObject(error.cause) ? error.cause.status : undefined

            return (
              error.reason === "UnexpectedStatus" &&
              Predicate.isNumber(status) &&
              (status === 408 || status === 429 || (status >= 500 && status < 600))
            )
          },
        }),
      ),
      { signal: lifetime },
    )

    if (lifetime.aborted) return

    yield page.data
    cursor = page.cursor.next ?? undefined

    if (page.data.length < limit || !cursor) return

    if (seen.has(cursor)) throw new Error("Repeated message history cursor")

    seen.add(cursor)
  }
}

export async function readRecoveryHistory(client: OpenCodeClient, sessionID: string, lifetime: AbortSignal) {
  const history: RecoveryMessage[] = []

  for await (const page of messagePages(client, sessionID, lifetime, { limit: 100 })) {
    for (const message of page) {
      if (message.type === "user") {
        history.push({
          type: "user",
          id: message.id,
          time: message.time,
          metadata: {
            loginomRetry: message.metadata?.loginomRetry ?? null,
            loginomRetryMessage: message.metadata?.loginomRetryMessage ?? null,
          },
        })
        continue
      }

      if (message.type !== "assistant") continue

      const content = message.content.filter(
        (part) =>
          part.type === "tool" &&
          part.name.startsWith("loginom_") &&
          part.state.status !== "streaming" &&
          part.state.metadata?.loginom !== undefined,
      )

      if (content.length)
        history.push({ type: "assistant", id: message.id, content, time: message.time, finish: message.finish })
    }
  }

  return history.some((message) => message.type === "assistant") ? history.reverse() : []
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

  for await (const page of messagePages(client, sessionID, signal, { limit: 50, type: "assistant" })) {
    for (const message of page) {
      for (const origin of legacy) {
        if (!result.has(origin.callID)) remember(message, origin)
      }
    }

    if (legacy.every((origin) => result.has(origin.callID))) break
  }

  return result
}
