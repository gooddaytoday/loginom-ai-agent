import { describe, expect, test } from "bun:test"
import type { ServerConnection } from "@/context/server"
import {
  checkServerHealth,
  createServerHealthChecker,
  healthCacheKey,
  invalidateServerHealthCache,
  serverAuthIsolationKey,
  serverCredentialFingerprint,
  serverCredentialKey,
  serverIdentityKey,
  serverRequiresAuth,
} from "./server-health"

const server: ServerConnection.HttpBase = {
  url: "http://localhost:4096",
}

function abortFromInput(input: RequestInfo | URL, init?: RequestInit) {
  if (init?.signal) return init.signal
  if (input instanceof Request) return input.signal
  return undefined
}

describe("checkServerHealth", () => {
  test("returns healthy response with version", async () => {
    let request: URL | undefined
    const fetch = (async (input: RequestInfo | URL) => {
      request = input instanceof URL ? input : new URL(input instanceof Request ? input.url : input)
      return new Response(JSON.stringify({ healthy: true, version: "1.2.3" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as unknown as typeof globalThis.fetch

    const result = await checkServerHealth(server, fetch)

    expect(result).toEqual({ healthy: true, version: "1.2.3" })
    expect(request?.pathname).toBe("/api/health")
  })

  test("falls back to the V1 health endpoint", async () => {
    const paths: string[] = []
    const fetch = (async (input: RequestInfo | URL) => {
      const url = input instanceof URL ? input : new URL(input instanceof Request ? input.url : input)
      paths.push(url.pathname)
      if (url.pathname === "/api/health") return new Response(undefined, { status: 404 })
      return Response.json({ healthy: true, version: "1.18.4" })
    }) as unknown as typeof globalThis.fetch

    expect(await checkServerHealth(server, fetch)).toEqual({ healthy: true, version: "1.18.4" })
    expect(paths).toEqual(["/api/health", "/global/health"])
  })

  test("falls back when the current health response is malformed", async () => {
    const paths: string[] = []
    const fetch = (async (input: RequestInfo | URL) => {
      const url = input instanceof URL ? input : new URL(input instanceof Request ? input.url : input)
      paths.push(url.pathname)
      if (url.pathname === "/api/health") return Response.json({})
      return Response.json({ healthy: true, version: "1.18.4" })
    }) as unknown as typeof globalThis.fetch

    expect(await checkServerHealth(server, fetch)).toEqual({ healthy: true, version: "1.18.4" })
    expect(paths).toEqual(["/api/health", "/global/health"])
  })

  test("allows slow servers thirty seconds by default", async () => {
    const timeout = Object.getOwnPropertyDescriptor(AbortSignal, "timeout")
    let timeoutMs = 0
    Object.defineProperty(AbortSignal, "timeout", {
      configurable: true,
      value: (ms: number) => {
        timeoutMs = ms
        return new AbortController().signal
      },
    })

    const fetch = (async () =>
      new Response(JSON.stringify({ healthy: true, version: "1.2.3" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof globalThis.fetch

    await checkServerHealth(server, fetch).finally(() => {
      if (timeout) Object.defineProperty(AbortSignal, "timeout", timeout)
      if (!timeout) Reflect.deleteProperty(AbortSignal, "timeout")
    })

    expect(timeoutMs).toBe(30_000)
  })

  test("returns unhealthy when request fails", async () => {
    const fetch = (async () => {
      throw new Error("network")
    }) as unknown as typeof globalThis.fetch

    const result = await checkServerHealth(server, fetch)

    expect(result).toEqual({ healthy: false })
  })

  test("uses timeout fallback when AbortSignal.timeout is unavailable", async () => {
    const timeout = Object.getOwnPropertyDescriptor(AbortSignal, "timeout")
    Object.defineProperty(AbortSignal, "timeout", {
      configurable: true,
      value: undefined,
    })

    let aborted = false
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = abortFromInput(input, init)
        signal?.addEventListener(
          "abort",
          () => {
            aborted = true
            reject(new DOMException("Aborted", "AbortError"))
          },
          { once: true },
        )
      })) as unknown as typeof globalThis.fetch

    const result = await checkServerHealth(server, fetch, {
      timeoutMs: 10,
    }).finally(() => {
      if (timeout) Object.defineProperty(AbortSignal, "timeout", timeout)
      if (!timeout) Reflect.deleteProperty(AbortSignal, "timeout")
    })

    expect(aborted).toBe(true)
    expect(result).toEqual({ healthy: false })
  })

  test("uses provided abort signal", async () => {
    let signal: AbortSignal | undefined
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      signal = abortFromInput(input, init)
      return new Response(JSON.stringify({ healthy: true, version: "1.2.3" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as unknown as typeof globalThis.fetch

    const abort = new AbortController()
    await checkServerHealth(server, fetch, {
      signal: abort.signal,
    })

    expect(signal).toBe(abort.signal)
  })

  test("retries transient failures and eventually succeeds", async () => {
    let count = 0
    const fetch = (async () => {
      count += 1
      if (count < 3) throw new TypeError("network")
      return new Response(JSON.stringify({ healthy: true, version: "1.2.3" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as unknown as typeof globalThis.fetch

    const result = await checkServerHealth(server, fetch, {
      retryCount: 2,
      retryDelayMs: 1,
    })

    expect(count).toBe(3)
    expect(result).toEqual({ healthy: true, version: "1.2.3" })
  })

  test("returns unhealthy when retries are exhausted", async () => {
    let count = 0
    const fetch = (async () => {
      count += 1
      throw new TypeError("network")
    }) as unknown as typeof globalThis.fetch

    const result = await checkServerHealth(server, fetch, {
      retryCount: 2,
      retryDelayMs: 1,
    })

    expect(count).toBe(6)
    expect(result).toEqual({ healthy: false })
  })
})

describe("healthCacheKey and serverCredentialKey", () => {
  test("does not contain raw password and separates distinct credentials and URLs", () => {
    const a = healthCacheKey({ url: "https://a.test", username: "admin", password: "synthetic-password-A" })
    const b = healthCacheKey({ url: "https://a.test", username: "admin", password: "synthetic-password-B" })
    const empty = healthCacheKey({ url: "https://a.test", username: "admin" })
    const otherUser = healthCacheKey({ url: "https://a.test", username: "other", password: "synthetic-password-A" })
    const otherUrl = healthCacheKey({ url: "https://b.test", username: "admin", password: "synthetic-password-A" })

    expect(a).not.toContain("synthetic-password-A")
    expect(serverCredentialKey({ username: "admin", password: "synthetic-password-A" })).not.toContain(
      "synthetic-password-A",
    )
    expect(a).not.toBe(b)
    expect(a).not.toBe(empty)
    expect(a).not.toBe(otherUser)
    expect(a).not.toBe(otherUrl)
  })

  test("serverCredentialFingerprint returns empty string when unauthenticated and hashes user/password without plaintext", () => {
    expect(serverCredentialFingerprint({})).toBe("")
    expect(serverCredentialFingerprint({ username: "", password: "" })).toBe("")

    const a = serverCredentialFingerprint({ username: "admin", password: "synthetic-password-A" })
    const b = serverCredentialFingerprint({ username: "admin", password: "synthetic-password-B" })
    const otherUser = serverCredentialFingerprint({ username: "other", password: "synthetic-password-A" })
    const userOnly = serverCredentialFingerprint({ username: "admin" })

    expect(a).not.toBe("")
    expect(a).not.toContain("admin")
    expect(a).not.toContain("synthetic-password-A")
    expect(a).not.toBe(b)
    expect(a).not.toBe(otherUser)
    expect(userOnly).not.toBe("")
    expect(userOnly).not.toBe(a)
  })

  test("serverIdentityKey changes when credentials change for the same server URL", () => {
    const keyA = serverIdentityKey({
      type: "http",
      http: { url: "https://a.test", username: "admin", password: "synthetic-password-A" },
    })
    const keyB = serverIdentityKey({
      type: "http",
      http: { url: "https://a.test", username: "admin", password: "synthetic-password-B" },
    })
    const keySame = serverIdentityKey({
      type: "http",
      http: { url: "https://a.test", username: "admin", password: "synthetic-password-A" },
    })
    const keyOtherUrl = serverIdentityKey({
      type: "http",
      http: { url: "https://b.test", username: "admin", password: "synthetic-password-A" },
    })

    expect(keyA).toBe(keySame)
    expect(keyA).not.toBe(keyB)
    expect(keyA).not.toBe(keyOtherUrl)
    expect(keyA).not.toContain("synthetic-password-A")
  })

  test("serverRequiresAuth and serverAuthIsolationKey cover migrated password-only servers", () => {
    const migrated: ServerConnection.Http = {
      type: "http",
      requiresAuth: true,
      http: { url: "https://migrated.test" },
    }
    const unauth: ServerConnection.Http = {
      type: "http",
      http: { url: "https://migrated.test" },
    }
    const authed: ServerConnection.Http = {
      type: "http",
      http: { url: "https://migrated.test", username: "admin", password: "synthetic-password-A" },
    }

    expect(serverRequiresAuth(migrated)).toBe(true)
    expect(serverRequiresAuth(unauth)).toBe(false)
    expect(serverRequiresAuth(authed)).toBe(true)

    expect(serverAuthIsolationKey(migrated)).toBe("requires-auth")
    expect(serverAuthIsolationKey(unauth)).toBe("")
    expect(serverAuthIsolationKey(authed)).not.toBe("")
    expect(serverAuthIsolationKey(authed)).not.toBe("requires-auth")

    expect(serverIdentityKey(migrated)).not.toBe(serverIdentityKey(unauth))
  })
})

describe("createServerHealthChecker", () => {
  test("caches identical URL and credentials within TTL, separates changed password, and supports invalidation", async () => {
    let calls = 0
    let now = 1_000
    const checker = createServerHealthChecker((() => Promise.resolve(new Response())) as unknown as typeof fetch, {
      cacheMs: 500,
      maxEntries: 8,
      now: () => now,
      check: async () => {
        calls += 1
        return { healthy: true, version: String(calls) }
      },
    })

    const first = await checker({ url: "https://a.test", username: "admin", password: "synthetic-password-A" })
    const cached = await checker({ url: "https://a.test", username: "admin", password: "synthetic-password-A" })
    expect(first).toEqual({ healthy: true, version: "1" })
    expect(cached).toEqual({ healthy: true, version: "1" })
    expect(calls).toBe(1)

    const changedPassword = await checker({
      url: "https://a.test",
      username: "admin",
      password: "synthetic-password-B",
    })
    expect(changedPassword).toEqual({ healthy: true, version: "2" })
    expect(calls).toBe(2)

    invalidateServerHealthCache("https://a.test")
    const afterInvalidate = await checker({
      url: "https://a.test",
      username: "admin",
      password: "synthetic-password-A",
    })
    expect(afterInvalidate).toEqual({ healthy: true, version: "3" })
    expect(calls).toBe(3)

    now += 600
    const afterTtl = await checker({
      url: "https://a.test",
      username: "admin",
      password: "synthetic-password-A",
    })
    expect(afterTtl).toEqual({ healthy: true, version: "4" })
    expect(calls).toBe(4)

    invalidateServerHealthCache()
  })

  test("caps cache entries and evicts earliest entries", async () => {
    const requested: string[] = []
    const checker = createServerHealthChecker((() => Promise.resolve(new Response())) as unknown as typeof fetch, {
      cacheMs: 60_000,
      maxEntries: 3,
      check: async (http) => {
        requested.push(http.url)
        return { healthy: true }
      },
    })

    for (let i = 1; i <= 8; i++) {
      await checker({ url: `https://server-${i}.test` })
    }
    expect(requested).toHaveLength(8)

    // Most recent entry is still cached
    await checker({ url: "https://server-8.test" })
    expect(requested).toHaveLength(8)

    // Earliest entry was evicted and triggers a fresh check
    await checker({ url: "https://server-1.test" })
    expect(requested).toHaveLength(9)
    expect(requested.at(-1)).toBe("https://server-1.test")

    invalidateServerHealthCache()
  })
})
