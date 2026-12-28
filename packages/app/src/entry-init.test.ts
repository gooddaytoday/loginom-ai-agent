import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { consumeStartupAuthToken, filterWebSentryIntegrations, initWebEntryAuthAndSentry } from "./entry-init"

function createLocationAndHistory(initialHref: string) {
  const current = new URL(initialHref)
  const calls: string[] = []
  const location = {
    get pathname() {
      return current.pathname
    },
    get search() {
      return current.search
    },
    get hash() {
      return current.hash
    },
  }
  const history = {
    replaceState(_data: unknown, _unused: string, url?: string | URL | null) {
      calls.push("replaceState")
      if (!url) return
      const next = new URL(String(url), current.origin)
      current.pathname = next.pathname
      current.search = next.search
      current.hash = next.hash
    },
  }
  return { current, location, history, calls }
}

describe("consumeStartupAuthToken", () => {
  test("parses auth_token and removes it while preserving other query params and hash", () => {
    const token = btoa("kit:synthetic-pass")
    const env = createLocationAndHistory(`https://app.example.test/session/1?foo=1&auth_token=${encodeURIComponent(token)}#section`)

    const auth = consumeStartupAuthToken(env.location, env.history)

    expect(auth).toEqual({ username: "kit", password: "synthetic-pass" })
    expect(env.calls).toEqual(["replaceState"])
    expect(env.current.pathname).toBe("/session/1")
    expect(env.current.search).toBe("?foo=1")
    expect(env.current.hash).toBe("#section")
  })

  test("strips malformed auth_token from URL while returning undefined", () => {
    const env = createLocationAndHistory("https://app.example.test/?auth_token=invalid#top")

    const auth = consumeStartupAuthToken(env.location, env.history)

    expect(auth).toBeUndefined()
    expect(env.calls).toEqual(["replaceState"])
    expect(env.current.search).toBe("")
    expect(env.current.hash).toBe("#top")
  })

  test("does not call replaceState when auth_token is absent", () => {
    const env = createLocationAndHistory("https://app.example.test/?foo=bar#top")

    expect(consumeStartupAuthToken(env.location, env.history)).toBeUndefined()
    expect(env.calls).toEqual([])
  })
})

describe("filterWebSentryIntegrations", () => {
  const integrations = [{ name: "Breadcrumbs" }, { name: "GlobalHandlers" }, { name: "HttpClient" }]

  test("removes Breadcrumbs and GlobalHandlers in prod channel", () => {
    expect(filterWebSentryIntegrations(integrations, "prod")).toEqual([{ name: "HttpClient" }])
  })

  test("removes only Breadcrumbs for non-prod channels", () => {
    expect(filterWebSentryIntegrations(integrations, "dev")).toEqual([
      { name: "GlobalHandlers" },
      { name: "HttpClient" },
    ])
    expect(filterWebSentryIntegrations(integrations, "beta")).toEqual([
      { name: "GlobalHandlers" },
      { name: "HttpClient" },
    ])
    expect(filterWebSentryIntegrations(integrations, undefined)).toEqual([
      { name: "GlobalHandlers" },
      { name: "HttpClient" },
    ])
  })
})

describe("initWebEntryAuthAndSentry", () => {
  test("clears auth_token strictly before calling Sentry.init and disables GlobalHandlers in prod", () => {
    const token = btoa("kit:synthetic-pass")
    const env = createLocationAndHistory(`https://app.example.test/?auth_token=${encodeURIComponent(token)}`)
    let searchDuringSentryInit: string | undefined
    let filteredDuringSentryInit: Array<{ name: string }> | undefined

    const auth = initWebEntryAuthAndSentry({
      location: env.location,
      history: env.history,
      dsn: "https://public@example.invalid/1",
      channel: "prod",
      environment: "production",
      release: "web@0.0.0-test",
      initSentry: (options) => {
        env.calls.push("initSentry")
        searchDuringSentryInit = env.location.search
        if (typeof options.integrations === "function") {
          filteredDuringSentryInit = options.integrations([
            { name: "Breadcrumbs" },
            { name: "GlobalHandlers" },
            { name: "HttpClient" },
          ])
        }
      },
    })

    expect(auth).toEqual({ username: "kit", password: "synthetic-pass" })
    expect(env.calls).toEqual(["replaceState", "initSentry"])
    expect(searchDuringSentryInit).toBe("")
    expect(filteredDuringSentryInit).toEqual([{ name: "HttpClient" }])
  })

  test("vite.js and entry.tsx agree on VITE_LOGINOM_AI_AGENT_CHANNEL", () => {
    const appDir = resolve(import.meta.dir, "..")
    const viteSource = readFileSync(resolve(appDir, "vite.js"), "utf8")
    const entrySource = readFileSync(resolve(appDir, "src/entry.tsx"), "utf8")

    expect(viteSource).toContain("import.meta.env.VITE_LOGINOM_AI_AGENT_CHANNEL")
    expect(entrySource).toContain("import.meta.env.VITE_LOGINOM_AI_AGENT_CHANNEL")
    expect(entrySource).not.toContain("import.meta.env.LOGINOM_AI_AGENT_CHANNEL")
  })
})
