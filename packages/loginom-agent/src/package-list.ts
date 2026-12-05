import { randomUUID } from "node:crypto"
import type { FolderReadResult } from "@loginom-ai-agent/loginom-host/package-folder"
import type { RpcHandlers } from "@opencode/plugin/promise/rpc"
import { ServiceHost } from "./host"
import type { Definition, Search } from "./package-list-contract"
import { packageList as en } from "./en"
import { packageList as ru } from "./ru"

type Continuation = {
  folder: string
  text: string
  generation: number
  read: FolderReadResult
  index: number
  expires: number
}

const normalize = (text: string) => text.normalize("NFC").toLocaleLowerCase("ru")
const messages = { en, ru }
const isCode = (error: unknown, code: string) => error instanceof Error && error.message === code

function readError(cause: unknown, pinned: boolean, text: Record<keyof typeof ru, string>) {
  if (pinned && isCode(cause, "LOGINOM_GENERATION_UNAVAILABLE"))
    return ["connection_changed", text.connectionChanged] as const
  if (isCode(cause, "LOGINOM_SESSION_LIMIT")) return ["session_limit", text.sessionLimit] as const
  if (isCode(cause, "LOGINOM_CONFIG_REQUIRED")) return ["not_connected", text.notConnected] as const
  if (isCode(cause, "LOGINOM_RECOVERY_REQUIRED")) return ["recovering", text.recovering] as const
  if (isCode(cause, "LOGINOM_CONNECTION_NOT_READY")) return ["connecting", text.connecting] as const
  if (isCode(cause, "LOGINOM_RUNTIME_START_FAILED") || isCode(cause, "LOGINOM_STORE_READ_FAILED"))
    return ["connection_failed", text.connectionFailed] as const
  if (isCode(cause, "LOGINOM_LOGOUT_UNCONFIRMED") || isCode(cause, "LOGINOM_RUNTIME_CLEANUP_FAILED"))
    return ["unavailable", text.cleanupFailed] as const
  if (isCode(cause, "LOGINOM_PACKAGE_FOLDER_CANCELLED")) return ["cancelled", text.cancelled] as const
  return ["unavailable", text.unavailable] as const
}

export function packageListHandlers(host = ServiceHost.packageFolders): RpcHandlers<typeof Definition> {
  const continuations = new Map<string, Continuation>()
  async function checkGeneration(signal: AbortSignal, expected?: number) {
    signal.throwIfAborted()
    const generation = await host.generation()
    signal.throwIfAborted()
    if (expected !== undefined && expected !== generation) throw Error("LOGINOM_GENERATION_UNAVAILABLE")
    return generation
  }

  return {
    async list({ folder, generation: expected, locale = "ru" }, { signal, error }) {
      try {
        const generation = await checkGeneration(signal, expected)
        const { listings: [listing] } = await host.read({ folder, generation }, signal)
        if (expected !== undefined) await checkGeneration(signal, expected)
        if (!listing) throw Error("LOGINOM_REPLY_INVALID")
        return listing
      } catch (cause) {
        signal.throwIfAborted()
        const [type, message] = readError(cause, expected !== undefined, messages[locale])
        return error(type, message)
      }
    },
    async search({ folder, text, recursive, cursor, generation: expected, locale = "ru" }: Search, { signal, error }) {
      const query = normalize(text.trim())
      const continuation = cursor ? continuations.get(cursor) : undefined
      if (cursor && (!recursive || !continuation || continuation.folder !== folder || continuation.text !== query ||
        continuation.expires <= Date.now())) return error("search_expired", messages[locale].searchExpired)
      if (cursor) continuations.delete(cursor)
      try {
        const generation = await checkGeneration(signal, expected)
        if (continuation && continuation.generation !== generation) throw Error("LOGINOM_GENERATION_UNAVAILABLE")
        const read = continuation?.read ?? await host.read({ folder, generation, ...(recursive ? { query: text } : {}) }, signal)
        if (!continuation && expected !== undefined) await checkGeneration(signal, expected)
        signal.throwIfAborted()
        const index = continuation?.index ?? 0
        const result = read.listings[index]
        if (!result) throw Error("LOGINOM_REPLY_INVALID")
        const entries = result.entries.filter((entry) => entry.kind === "package").filter((entry) => normalize(entry.name).includes(query))
        const page = {
          folder: result.folder, entries, slow: result.slow,
          ...(read.truncated ? { truncated: true as const } : {}),
          ...(read.skippedFolders.length ? { skippedFolders: read.skippedFolders } : {}),
        }
        if (index + 1 >= read.listings.length) return page

        const next = randomUUID()
        continuations.set(next, { folder, text: query, generation, read, index: index + 1, expires: Date.now() + 5 * 60_000 })
        if (continuations.size > 64) {
          const oldest = continuations.keys().next().value
          if (oldest) continuations.delete(oldest)
        }
        return { ...page, cursor: next }
      } catch (cause) {
        signal.throwIfAborted()
        if (expected === undefined && continuation && isCode(cause, "LOGINOM_GENERATION_UNAVAILABLE"))
          return error("search_expired", messages[locale].searchExpired)
        const [type, message] = readError(cause, expected !== undefined, messages[locale])
        return error(type, message)
      }
    },
  }
}
