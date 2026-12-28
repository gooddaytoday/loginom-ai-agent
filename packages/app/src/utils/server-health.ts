import { usePlatform } from "@/context/platform"
import { ServerConnection } from "@/context/server"
import { authTokenFromCredentials, createSdkForServer } from "./server"
import { ClientError, OpenCode } from "@opencode-ai/client"
import { Accessor, createEffect, onCleanup } from "solid-js"
import { createStore, reconcile } from "solid-js/store"

export type ServerHealth = { healthy: boolean; version?: string }

interface CheckServerHealthOptions {
  timeoutMs?: number
  signal?: AbortSignal
  retryCount?: number
  retryDelayMs?: number
}

const defaultTimeoutMs = 30_000
const defaultRetryCount = 2
const defaultRetryDelayMs = 100
const cacheMs = 750
const MAX_CACHE_ENTRIES = 64

type HealthCacheEntry = {
  url: string
  at: number
  done: boolean
  fetch: typeof globalThis.fetch
  promise: Promise<ServerHealth>
  timer?: ReturnType<typeof setTimeout>
}

const healthCache = new Map<string, HealthCacheEntry>()

const credentialSalt = (() => {
  const bytes = new Uint32Array(2)
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes)
    return bytes
  }
  bytes[0] = Math.floor(Math.random() * 0xffffffff)
  bytes[1] = Math.floor(Math.random() * 0xffffffff)
  return bytes
})()

function credentialFingerprint(password?: string) {
  if (!password) return ""
  const bytes = new TextEncoder().encode(password)
  let h1 = (0x811c9dc5 ^ credentialSalt[0]) >>> 0
  let h2 = (0x01000193 ^ credentialSalt[1]) >>> 0
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!
    h1 = Math.imul(h1 ^ byte, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ (byte + i), 0x85ebca6b) >>> 0
  }
  return `${bytes.length.toString(36)}:${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`
}

export function serverCredentialKey(server: Pick<ServerConnection.HttpBase, "username" | "password">) {
  return `${server.username ?? ""}\0${credentialFingerprint(server.password)}`
}

export function serverCredentialFingerprint(server: Pick<ServerConnection.HttpBase, "username" | "password">) {
  if (!server.username && !server.password) return ""
  return credentialFingerprint(`${server.username ?? ""}\0${server.password ?? ""}`)
}

export function serverRequiresAuth(conn: ServerConnection.Any) {
  if (conn.http.username || conn.http.password) return true
  return conn.type === "http" && (conn.authToken === true || conn.requiresAuth === true)
}

export function serverAuthIsolationKey(conn: ServerConnection.Any) {
  const fingerprint = serverCredentialFingerprint(conn.http)
  if (fingerprint) return fingerprint
  return serverRequiresAuth(conn) ? "requires-auth" : ""
}

export function serverIdentityKey(conn: ServerConnection.Any) {
  return `${ServerConnection.key(conn)}\0${serverRequiresAuth(conn) ? "1" : "0"}\0${serverCredentialKey(conn.http)}`
}

export function healthCacheKey(server: ServerConnection.HttpBase) {
  return `${server.url}\0${serverCredentialKey(server)}`
}

function deleteCacheEntry(key: string) {
  const entry = healthCache.get(key)
  if (!entry) return
  if (entry.timer !== undefined) clearTimeout(entry.timer)
  healthCache.delete(key)
}

function pruneHealthCache(now: number, ttl: number, maxEntries: number) {
  for (const [key, entry] of healthCache) {
    if (entry.done && now - entry.at >= ttl) deleteCacheEntry(key)
  }
  while (healthCache.size >= maxEntries) {
    const oldest = healthCache.keys().next().value as string | undefined
    if (!oldest) return
    deleteCacheEntry(oldest)
  }
}

export function invalidateServerHealthCache(url?: string) {
  for (const [key, entry] of healthCache) {
    if (url === undefined || entry.url === url) deleteCacheEntry(key)
  }
}

function timeoutSignal(timeoutMs: number) {
  const timeout = (AbortSignal as unknown as { timeout?: (ms: number) => AbortSignal }).timeout
  if (timeout) {
    try {
      return {
        signal: timeout.call(AbortSignal, timeoutMs),
        clear: undefined as (() => void) | undefined,
      }
    } catch {}
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return { signal: controller.signal, clear: () => clearTimeout(timer) }
}

function wait(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException("Aborted", "AbortError"))
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

function retryable(error: unknown, signal?: AbortSignal) {
  if (signal?.aborted) return false
  if (error instanceof ClientError) return error.reason === "Transport"
  if (!(error instanceof Error)) return false
  if (error.name === "AbortError" || error.name === "TimeoutError") return false
  if (error instanceof TypeError) return true
  return /network|fetch|econnreset|econnrefused|enotfound|timedout/i.test(error.message)
}

export async function checkServerHealth(
  server: ServerConnection.HttpBase,
  fetch: typeof globalThis.fetch,
  opts?: CheckServerHealthOptions,
): Promise<ServerHealth> {
  const timeout = opts?.signal ? undefined : timeoutSignal(opts?.timeoutMs ?? defaultTimeoutMs)
  const signal = opts?.signal ?? timeout?.signal
  const retryCount = opts?.retryCount ?? defaultRetryCount
  const retryDelayMs = opts?.retryDelayMs ?? defaultRetryDelayMs
  const next = (count: number, error: unknown) => {
    if (count >= retryCount || !retryable(error, signal)) return Promise.resolve({ healthy: false } as const)
    return wait(retryDelayMs * (count + 1), signal)
      .then(() => attempt(count + 1))
      .catch(() => ({ healthy: false }))
  }
  const attempt = async (count: number): Promise<ServerHealth> => {
    const current = await OpenCode.make({
      baseUrl: server.url,
      fetch,
      headers: server.password
        ? {
            Authorization: `Basic ${authTokenFromCredentials({ username: server.username, password: server.password })}`,
          }
        : undefined,
    })
      .health.get({ signal })
      .then((x) =>
        typeof x.healthy === "boolean"
          ? { data: { healthy: x.healthy, version: x.version } }
          : { error: new Error("Invalid health response") },
      )
      .catch((error) => ({ error }))
    if ("data" in current && current.data) return current.data
    if (signal?.aborted) return { healthy: false }

    return createSdkForServer({ server, fetch, signal })
      .global.health()
      .then((x) => (x.error ? next(count, x.error) : { healthy: x.data?.healthy === true, version: x.data?.version }))
      .catch((error) => next(count, error))
  }
  return attempt(0).finally(() => timeout?.clear?.())
}

const pollMs = 10_000

export function createServerHealthChecker(
  fetcher: typeof globalThis.fetch,
  opts?: {
    cacheMs?: number
    maxEntries?: number
    now?: () => number
    check?: typeof checkServerHealth
  },
) {
  const ttl = opts?.cacheMs ?? cacheMs
  const maxEntries = opts?.maxEntries ?? MAX_CACHE_ENTRIES
  const now = opts?.now ?? Date.now
  const check = opts?.check ?? checkServerHealth

  return (http: ServerConnection.HttpBase) => {
    const key = healthCacheKey(http)
    const timestamp = now()
    const hit = healthCache.get(key)
    if (hit && hit.fetch === fetcher && (!hit.done || timestamp - hit.at < ttl)) return hit.promise
    if (hit) deleteCacheEntry(key)
    pruneHealthCache(timestamp, ttl, maxEntries)
    const promise = check(http, fetcher).finally(() => {
      const next = healthCache.get(key)
      if (!next || next.promise !== promise) return
      next.done = true
      next.at = now()
      const timer = setTimeout(() => {
        if (healthCache.get(key)?.promise === promise) deleteCacheEntry(key)
      }, ttl)
      if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") {
        timer.unref()
      }
      next.timer = timer
    })
    healthCache.set(key, { url: http.url, at: timestamp, done: false, fetch: fetcher, promise })
    return promise
  }
}

export function useCheckServerHealth() {
  const platform = usePlatform()
  return createServerHealthChecker(platform.fetch ?? globalThis.fetch)
}

export const useServerHealth = (servers: Accessor<ServerConnection.Any[]>, enabled: Accessor<boolean>) => {
  const checkServerHealth = useCheckServerHealth()
  const [status, setStatus] = createStore({} as Record<ServerConnection.Key, ServerHealth | undefined>)

  createEffect(() => {
    if (!enabled()) {
      setStatus(reconcile({}))
      return
    }
    const list = servers()
    let dead = false

    const refresh = async () => {
      const results: Record<string, ServerHealth> = {}
      await Promise.all(
        list.map(async (conn) => {
          const key = ServerConnection.key(conn)
          const result = await checkServerHealth(conn.http)
          results[key] = result
          if (!dead) setStatus(key, result)
        }),
      )
      if (dead) return
      setStatus(reconcile(results))
    }

    void refresh()
    const id = setInterval(() => void refresh(), pollMs)
    onCleanup(() => {
      dead = true
      clearInterval(id)
    })
  })

  return status
}
