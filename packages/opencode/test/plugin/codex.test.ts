import { describe, expect, test } from "bun:test"
import { createServer, type IncomingMessage } from "node:http"
import { type AddressInfo } from "node:net"
import { WebSocketServer } from "ws"
import {
  CodexAuthPlugin,
  parseJwtClaims,
  extractAccountIdFromClaims,
  extractAccountId,
  extractResidency,
  renderOAuthError,
  oauthResponseError,
  type IdTokenClaims,
} from "../../src/plugin/openai/codex"

function createTestJwt(payload: object): string {
  const header = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url")
  return `${header}.${body}.sig`
}

async function listenOnOAuthPort(port: number) {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, resolve)
  })
  return {
    port: (server.address() as AddressInfo).port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

async function expectFreeOAuthPort(port: number) {
  const probe = await listenOnOAuthPort(port)
  await probe.close()
}

async function browserOAuth(options: { oauthPort?: number; oauthTimeoutMs?: number; issuer?: string } = {}) {
  const plugin = await CodexAuthPlugin({} as never, { oauthPort: 0, oauthTimeoutMs: 2000, ...options })
  const method = plugin.auth?.methods[0]
  if (method?.type !== "oauth") throw new Error("Missing browser OAuth method")
  return {
    dispose: () => plugin.dispose?.(),
    authorize: async () => {
      const attempt = await method.authorize()
      if (attempt.method !== "auto") throw new Error("Expected automatic OAuth")
      const url = new URL(attempt.url)
      const redirect = new URL(url.searchParams.get("redirect_uri")!)
      return {
        port: Number(redirect.port),
        callback: attempt.callback,
        state: url.searchParams.get("state")!,
        send: (params: Record<string, string>) => {
          const target = new URL(redirect)
          target.search = new URLSearchParams(params).toString()
          return fetch(target, { signal: AbortSignal.timeout(1000) })
        },
        cancel: () => fetch(new URL("/cancel", redirect), { signal: AbortSignal.timeout(1000) }),
      }
    },
  }
}

async function observeUnhandled(run: (errors: unknown[]) => Promise<void>) {
  const errors: unknown[] = []
  const onUnhandled = (error: unknown) => errors.push(error)
  process.on("unhandledRejection", onUnhandled)
  try {
    await run(errors)
  } finally {
    process.off("unhandledRejection", onUnhandled)
  }
}

const fakeTokens = { access_token: "test-access", refresh_token: "test-refresh", id_token: "" }

describe("ChatGPT browser OAuth", () => {
  test("timeout without a status request handles rejection and releases the port", async () => {
    await observeUnhandled(async (errors) => {
      const oauth = await browserOAuth({ oauthTimeoutMs: 30 })
      try {
        const attempt = await oauth.authorize()
        await Bun.sleep(75)
        const available = await expectFreeOAuthPort(attempt.port).then(
          () => true,
          () => false,
        )
        expect({ unhandled: errors.length, available }).toEqual({ unhandled: 0, available: true })
      } finally {
        await oauth.dispose()
      }
    })
  })

  test("a replacement rejects the earlier attempt and survives its original deadline", async () => {
    const issuer = Bun.serve({ port: 0, fetch: () => Response.json(fakeTokens) })
    await observeUnhandled(async (errors) => {
      const first = await browserOAuth({ oauthTimeoutMs: 250 })
      const a = await first.authorize()
      const second = await browserOAuth({ oauthPort: a.port, issuer: issuer.url.origin })
      try {
        const b = await second.authorize()
        await Bun.sleep(275)
        expect(errors).toEqual([])
        await expect(a.callback()).rejects.toThrow("superseded")
        await first.dispose()
        const response = await b.send({ code: "test-code", state: b.state })
        expect(response.status).toBe(200)
        await response.text()
        await expect(b.callback()).resolves.toMatchObject({ type: "success", access: fakeTokens.access_token })
        await expectFreeOAuthPort(b.port)
      } finally {
        await first.dispose()
        await second.dispose()
        await issuer.stop(true)
      }
    })
  })

  test("callbacks with stale or missing state leave the active attempt intact", async () => {
    const issuer = Bun.serve({ port: 0, fetch: () => Response.json(fakeTokens) })
    const oauth = await browserOAuth({ issuer: issuer.url.origin })
    try {
      const attempt = await oauth.authorize()
      const result = attempt.callback().then(
        (value) => value,
        (error: unknown) => error,
      )
      const callbacks: Record<string, string>[] = [
        { state: "stale", error: "access_denied" },
        { state: "stale" },
        { error: "access_denied" },
      ]
      for (const params of callbacks) {
        const response = await attempt.send(params)
        expect(response.status).toBe(400)
        expect(await response.text()).toContain("Invalid state")
      }
      const response = await attempt.send({ code: "test-code", state: attempt.state })
      expect(response.status).toBe(200)
      await response.text()
      await expect(result).resolves.toMatchObject({ type: "success", access: fakeTokens.access_token })
      await expectFreeOAuthPort(attempt.port)
    } finally {
      await oauth.dispose()
      await issuer.stop(true)
    }
  })

  test.each(["access_denied", "CANARY_OAUTH_SECRET_CODE"])(
    "filters callback error %s and releases the port",
    async (code) => {
      const oauth = await browserOAuth()
      try {
        const attempt = await oauth.authorize()
        const result = attempt.callback().catch((error: unknown) => error)
        const description = "CANARY_OAUTH_SECRET_DESC"
        const response = await attempt.send({ state: attempt.state, error: code, error_description: description })
        expect(response.status).toBe(200)
        const detail = code === "access_denied" ? "Authorization failed (access_denied)" : "Authorization failed"
        expect(await result).toEqual(new Error(detail))
        const html = await response.text()
        expect(html).toContain(detail)
        expect(html).not.toContain("CANARY_OAUTH_SECRET")
        await expectFreeOAuthPort(attempt.port)
      } finally {
        await oauth.dispose()
      }
    },
  )

  test.each(["missing code", "cancel", "token exchange"] as const)("releases the port after %s", async (outcome) => {
    const issuer = Bun.serve({
      port: 0,
      fetch: () => Response.json({ error: "invalid_grant" }, { status: 400 }),
    })
    const oauth = await browserOAuth({ issuer: issuer.url.origin })
    try {
      const attempt = await oauth.authorize()
      const result = attempt.callback().catch((error: unknown) => error)
      const expected = {
        "missing code": "Missing authorization code",
        cancel: "Login cancelled",
        "token exchange": "Token exchange failed: HTTP 400 (invalid_grant)",
      }[outcome]
      if (outcome === "missing code") await (await attempt.send({ state: attempt.state })).text()
      if (outcome === "cancel") await (await attempt.cancel()).text()
      if (outcome === "token exchange") await (await attempt.send({ state: attempt.state, code: "test-code" })).text()
      expect(await result).toEqual(new Error(expected))
      await expectFreeOAuthPort(attempt.port)
    } finally {
      await oauth.dispose()
      await issuer.stop(true)
    }
  })

  test("instance disposal leaves active browser OAuth running", async () => {
    const issuer = Bun.serve({ port: 0, fetch: () => Response.json(fakeTokens) })
    const oauth = await browserOAuth({ issuer: issuer.url.origin })
    try {
      const attempt = await oauth.authorize()
      await oauth.dispose()
      const response = await attempt.send({ state: attempt.state, code: "test-code" })
      expect(response.status).toBe(200)
      await response.text()
      await expect(attempt.callback()).resolves.toMatchObject({ type: "success", access: fakeTokens.access_token })
      await expectFreeOAuthPort(attempt.port)
    } finally {
      await issuer.stop(true)
    }
  })

  test("can retry after an external listener releases the port", async () => {
    const occupied = await listenOnOAuthPort(0)
    const oauth = await browserOAuth({ oauthPort: occupied.port })
    try {
      await expect(oauth.authorize()).rejects.toMatchObject({ code: "EADDRINUSE" })
    } finally {
      await occupied.close()
    }
    try {
      const attempt = await oauth.authorize()
      expect((await attempt.cancel()).status).toBe(200)
      await expect(attempt.callback()).rejects.toThrow("Login cancelled")
      await expectFreeOAuthPort(attempt.port)
    } finally {
      await oauth.dispose()
    }
  })
})

describe("plugin.codex", () => {
  test("OAuth diagnostics expose status and known errors without response secrets", async () => {
    const error = await oauthResponseError(
      Response.json(
        { error: { code: "unsupported_country_region_territory", message: "private-token" } },
        { status: 403 },
      ),
      "Token exchange failed",
    )
    expect(error.message).toBe("Token exchange failed: HTTP 403 (unsupported_country_region_territory)")
    const unknown = await oauthResponseError(
      Response.json({ error: { code: "private-token" } }, { status: 401 }),
      "Device authorization failed",
    )
    expect(unknown.message).toBe("Device authorization failed: HTTP 401")
    const html = await oauthResponseError(
      new Response("<html>private-token</html>", { status: 502 }),
      "Token exchange failed",
    )
    expect(html.message).toBe("Token exchange failed: HTTP 502")
  })
  test("escapes provider errors in callback HTML", () => {
    const error = `</div><script>alert("xss" & 'more')</script>`
    const html = renderOAuthError(error)

    expect(html).toContain("&lt;/div&gt;&lt;script&gt;alert(&quot;xss&quot; &amp; &#39;more&#39;)&lt;/script&gt;")
    expect(html).not.toContain(error)
  })

  describe("parseJwtClaims", () => {
    test("parses valid JWT with claims", () => {
      const payload = { email: "test@example.com", chatgpt_account_id: "acc-123" }
      const jwt = createTestJwt(payload)
      const claims = parseJwtClaims(jwt)
      expect(claims).toEqual(payload)
    })

    test("returns undefined for JWT with less than 3 parts", () => {
      expect(parseJwtClaims("invalid")).toBeUndefined()
      expect(parseJwtClaims("only.two")).toBeUndefined()
    })

    test("returns undefined for invalid base64", () => {
      expect(parseJwtClaims("a.!!!invalid!!!.b")).toBeUndefined()
    })

    test("returns undefined for invalid JSON payload", () => {
      const header = Buffer.from("{}").toString("base64url")
      const invalidJson = Buffer.from("not json").toString("base64url")
      expect(parseJwtClaims(`${header}.${invalidJson}.sig`)).toBeUndefined()
    })
  })

  describe("extractAccountIdFromClaims", () => {
    test("extracts chatgpt_account_id from root", () => {
      const claims: IdTokenClaims = { chatgpt_account_id: "acc-root" }
      expect(extractAccountIdFromClaims(claims)).toBe("acc-root")
    })

    test("extracts chatgpt_account_id from nested https://api.openai.com/auth", () => {
      const claims: IdTokenClaims = {
        "https://api.openai.com/auth": { chatgpt_account_id: "acc-nested" },
      }
      expect(extractAccountIdFromClaims(claims)).toBe("acc-nested")
    })

    test("prefers root over nested", () => {
      const claims: IdTokenClaims = {
        chatgpt_account_id: "acc-root",
        "https://api.openai.com/auth": { chatgpt_account_id: "acc-nested" },
      }
      expect(extractAccountIdFromClaims(claims)).toBe("acc-root")
    })

    test("extracts from organizations array as fallback", () => {
      const claims: IdTokenClaims = {
        organizations: [{ id: "org-123" }, { id: "org-456" }],
      }
      expect(extractAccountIdFromClaims(claims)).toBe("org-123")
    })

    test("returns undefined when no accountId found", () => {
      const claims: IdTokenClaims = { email: "test@example.com" }
      expect(extractAccountIdFromClaims(claims)).toBeUndefined()
    })
  })

  describe("extractAccountId", () => {
    test("extracts from id_token first", () => {
      const idToken = createTestJwt({ chatgpt_account_id: "from-id-token" })
      const accessToken = createTestJwt({ chatgpt_account_id: "from-access-token" })
      expect(
        extractAccountId({
          id_token: idToken,
          access_token: accessToken,
          refresh_token: "rt",
        }),
      ).toBe("from-id-token")
    })

    test("falls back to access_token when id_token has no accountId", () => {
      const idToken = createTestJwt({ email: "test@example.com" })
      const accessToken = createTestJwt({
        "https://api.openai.com/auth": { chatgpt_account_id: "from-access" },
      })
      expect(
        extractAccountId({
          id_token: idToken,
          access_token: accessToken,
          refresh_token: "rt",
        }),
      ).toBe("from-access")
    })

    test("returns undefined when no tokens have accountId", () => {
      const token = createTestJwt({ email: "test@example.com" })
      expect(
        extractAccountId({
          id_token: token,
          access_token: token,
          refresh_token: "rt",
        }),
      ).toBeUndefined()
    })

    test("handles missing id_token", () => {
      const accessToken = createTestJwt({ chatgpt_account_id: "acc-123" })
      expect(
        extractAccountId({
          id_token: "",
          access_token: accessToken,
          refresh_token: "rt",
        }),
      ).toBe("acc-123")
    })
  })

  describe("extractResidency", () => {
    test("extracts compute residency from the namespaced auth claims", () => {
      expect(
        extractResidency(
          createTestJwt({
            "https://api.openai.com/auth": { chatgpt_compute_residency: "eu" },
          }),
        ),
      ).toBe("eu")
    })

    test("falls back to a root compute residency claim", () => {
      expect(extractResidency(createTestJwt({ chatgpt_compute_residency: "us" }))).toBe("us")
    })

    test("supports compute residency values without maintaining a region list", () => {
      expect(
        extractResidency(
          createTestJwt({
            "https://api.openai.com/auth": { chatgpt_compute_residency: "ae" },
          }),
        ),
      ).toBe("ae")
      expect(
        extractResidency(
          createTestJwt({
            "https://api.openai.com/auth": { chatgpt_compute_residency: "future-region_1" },
          }),
        ),
      ).toBe("future-region_1")
    })

    test("ignores unconstrained and data residency values", () => {
      expect(
        extractResidency(
          createTestJwt({
            "https://api.openai.com/auth": { chatgpt_compute_residency: "no_constraint" },
          }),
        ),
      ).toBeUndefined()
      expect(
        extractResidency(
          createTestJwt({
            "https://api.openai.com/auth": { chatgpt_data_residency: "gb" },
          }),
        ),
      ).toBeUndefined()
      expect(extractResidency(createTestJwt({ chatgpt_compute_residency: "" }))).toBeUndefined()
      expect(extractResidency("not-a-jwt")).toBeUndefined()
    })

    test("prefers a namespaced unconstrained value over a root residency", () => {
      expect(
        extractResidency(
          createTestJwt({
            chatgpt_compute_residency: "eu",
            "https://api.openai.com/auth": { chatgpt_compute_residency: "no_constraint" },
          }),
        ),
      ).toBeUndefined()
    })
  })

  test("installs websocket transport only when experimental websockets are enabled", async () => {
    const disabled = await CodexAuthPlugin({} as never)
    const enabled = await CodexAuthPlugin({} as never, { experimentalWebSockets: true })

    const disabledOptions = await disabled.auth!.loader!(
      async () => ({ type: "api", key: "sk-test" }) as never,
      {} as never,
    )
    const enabledOptions = await enabled.auth!.loader!(
      async () => ({ type: "api", key: "sk-test" }) as never,
      {} as never,
    )

    expect(disabledOptions.fetch).toBeUndefined()
    expect(enabledOptions.fetch).toBeFunction()
    await enabled.dispose?.()
  })

  test("sends token residency only to the ChatGPT Codex backend", async () => {
    const requests: Array<{ path: string; residency: string | null }> = []
    using server = Bun.serve({
      port: 0,
      fetch(request) {
        requests.push({
          path: new URL(request.url).pathname,
          residency: request.headers.get("x-openai-internal-codex-residency"),
        })
        return new Response("{}")
      },
    })
    const hooks = await CodexAuthPlugin({} as never, {
      codexApiEndpoint: new URL("/backend-api/codex/responses", server.url).toString(),
    })
    const loaded = await hooks.auth!.loader!(
      async () =>
        ({
          type: "oauth",
          refresh: "refresh",
          access: createTestJwt({
            "https://api.openai.com/auth": { chatgpt_compute_residency: "eu" },
          }),
          expires: Date.now() + 60_000,
        }) as never,
      {} as never,
    )

    await loaded.fetch!("https://api.openai.com/v1/responses")
    await loaded.fetch!(new URL("/other", server.url))

    expect(requests).toEqual([
      { path: "/backend-api/codex/responses", residency: "eu" },
      { path: "/other", residency: null },
    ])
  })

  test("sends token residency through the WebSocket transport", async () => {
    await using server = await createCodexWebSocketServer()
    const hooks = await CodexAuthPlugin({} as never, {
      codexApiEndpoint: server.url,
      experimentalWebSockets: true,
    })
    const loaded = await hooks.auth!.loader!(
      async () =>
        ({
          type: "oauth",
          refresh: "refresh",
          access: createTestJwt({
            "https://api.openai.com/auth": { chatgpt_compute_residency: "eu" },
          }),
          expires: Date.now() + 60_000,
        }) as never,
      {} as never,
    )

    const response = await loaded.fetch!("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { "session-id": "session-1" },
      body: JSON.stringify({ stream: true, input: "hi" }),
    })

    expect(await response.text()).toContain("data: [DONE]")
    expect(server.headers()?.["x-openai-internal-codex-residency"]).toBe("eu")
    await hooks.dispose?.()
  })

  test("filters unsupported modes and uses Codex context limits for OAuth GPT models", async () => {
    const hooks = await CodexAuthPlugin({} as never)
    const limit = { context: 1_050_000, input: 922_000, output: 128_000 }
    const provider = {
      models: {
        ...Object.fromEntries(
          [
            "gpt-5.4",
            "gpt-5.5",
            "gpt-5.6-sol",
            "gpt-5.6-terra",
            "gpt-5.6-luna",
            "gpt-5.7-pro",
            "gpt-6-sol",
            "gpt-6-luna",
          ].map((id) => [id, { id, api: { id }, limit, cost: {}, options: {} }]),
        ),
        "gpt-5.4-pro": {
          id: "gpt-5.4-pro",
          api: { id: "gpt-5.4" },
          limit,
          cost: {},
          options: { reasoningMode: "pro" },
        },
        "gpt-5.6-sol-high": {
          id: "gpt-5.6-sol-high",
          api: { id: "gpt-5.6-sol" },
          limit,
          cost: {},
          options: { reasoningEffort: "high" },
        },
      },
    }

    const models = await hooks.provider!.models!(provider as never, { auth: { type: "oauth" } } as never)

    expect(models["gpt-5.4"]?.limit).toEqual(limit)
    expect(models["gpt-5.5"]?.limit).toEqual({ context: 400_000, input: 272_000, output: 128_000 })
    expect(models["gpt-5.6-sol"]?.limit).toEqual({ context: 400_000, input: 272_000, output: 128_000 })
    expect(models["gpt-5.6-terra"]?.limit).toEqual({ context: 400_000, input: 272_000, output: 128_000 })
    expect(models["gpt-5.6-luna"]?.limit).toEqual({ context: 400_000, input: 272_000, output: 128_000 })
    expect(models["gpt-6-sol"]).toBeDefined()
    expect(models["gpt-6-luna"]).toBeDefined()
    expect(models["gpt-5.4-pro"]).toBeUndefined()
    expect(models["gpt-5.7-pro"]).toBeDefined()
    expect(models["gpt-5.6-sol-high"]).toBeDefined()
    expect(await hooks.provider!.models!(provider as never, { auth: { type: "api" } } as never)).toBe(
      provider.models as never,
    )
  })

  test.each([
    ["gpt-6-astra", true],
    ["gpt-6", true],
    ["gpt-6.0-astra", true],
    ["gpt-7", true],
    ["gpt-10", true],
    ["gpt-5.5-astra", true],
    ["gpt-5.9", true],
    ["gpt-5.10", true],
    ["gpt-5.10-astra", true],
    ["gpt-5.40", true],
    ["gpt-5", false],
    ["gpt-5.4-astra", false],
    ["gpt-5.04-astra", false],
    ["gpt-4.1", false],
    ["gpt-4.99", false],
    ["gpt-5.5-pro", false],
    ["gpt-5.6", false],
    ["gpt-6garbage", true],
    ["gpt-6.", true],
    ["gpt-6.1.2", true],
    ["not-a-gpt-model", false],
  ])("filters OAuth model %s by GPT major and minor versions", async (id, allowed) => {
    const hooks = await CodexAuthPlugin({} as never)
    const provider = {
      models: {
        [id]: { id, api: { id }, limit: {}, cost: {}, options: {} },
      },
    }

    const models = await hooks.provider!.models!(provider as never, { auth: { type: "oauth" } } as never)

    expect(Object.keys(models)).toEqual(allowed ? [id] : [])
  })

  test("deduplicates concurrent Codex token refreshes", async () => {
    const refreshedAccess = createTestJwt({
      "https://api.openai.com/auth": { chatgpt_compute_residency: "eu" },
    })
    let auth = {
      type: "oauth" as const,
      refresh: "refresh-old",
      access: "",
      expires: 0,
    }
    const authUpdates: Array<{
      body: { refresh: string; access: string; expires: number; accountId?: string }
    }> = []
    let resolveRefresh: (() => void) | undefined
    const refreshReady = new Promise<void>((resolve) => {
      resolveRefresh = resolve
    })
    let refreshRequests = 0
    const apiRequests: { authorization: string | null; accountId: string | null; residency: string | null }[] = []

    using server = Bun.serve({
      port: 0,
      async fetch(request) {
        const url = new URL(request.url)
        if (url.pathname === "/oauth/token") {
          expect(await request.text()).toContain("refresh_token=refresh-old")
          refreshRequests += 1
          await refreshReady
          return Response.json({
            id_token: createTestJwt({ chatgpt_account_id: "acc-123" }),
            access_token: refreshedAccess,
            refresh_token: "refresh-new",
            expires_in: 3600,
          })
        }

        if (url.pathname === "/backend-api/codex/responses") {
          apiRequests.push({
            authorization: request.headers.get("authorization"),
            accountId: request.headers.get("ChatGPT-Account-Id"),
            residency: request.headers.get("x-openai-internal-codex-residency"),
          })
          return new Response("{}", { status: 200 })
        }

        return new Response("unexpected request", { status: 500 })
      },
    })

    const hooks = await CodexAuthPlugin(
      {
        client: {
          auth: {
            async set(input: { body: { refresh: string; access: string; expires: number; accountId?: string } }) {
              authUpdates.push(input)
              auth = {
                type: "oauth",
                refresh: input.body.refresh,
                access: input.body.access,
                expires: input.body.expires,
                ...(input.body.accountId && { accountId: input.body.accountId }),
              }
            },
          },
        } as never,
        project: {} as never,
        directory: "",
        worktree: "",
        experimental_workspace: {
          register() {},
        },
        serverUrl: new URL("https://example.com"),
        $: {} as never,
      },
      {
        issuer: server.url.origin,
        codexApiEndpoint: new URL("/backend-api/codex/responses", server.url).toString(),
      },
    )
    const loaded = await hooks.auth!.loader!(async () => auth as never, {} as never)

    const first = loaded.fetch!("https://api.openai.com/v1/responses")
    const second = loaded.fetch!("https://api.openai.com/v1/responses")

    await waitFor(() => refreshRequests === 1)
    expect(apiRequests).toHaveLength(0)

    resolveRefresh!()
    await Promise.all([first, second])

    expect(refreshRequests).toBe(1)
    expect(authUpdates).toHaveLength(1)
    expect(authUpdates[0]?.body.refresh).toBe("refresh-new")
    expect(authUpdates[0]?.body.access).toBe(refreshedAccess)
    expect(authUpdates[0]?.body.accountId).toBe("acc-123")
    expect(apiRequests).toEqual([
      { authorization: `Bearer ${refreshedAccess}`, accountId: "acc-123", residency: "eu" },
      { authorization: `Bearer ${refreshedAccess}`, accountId: "acc-123", residency: "eu" },
    ])
  })
})

async function waitFor(predicate: () => boolean) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > 1_000) throw new Error("timed out waiting for condition")
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
}

async function createCodexWebSocketServer() {
  let headers: IncomingMessage["headers"] | undefined
  const server = createServer()
  const sockets = new WebSocketServer({ server })
  sockets.on("connection", (socket, request) => {
    headers = request.headers
    socket.once("message", () => {
      socket.send(JSON.stringify({ type: "response.completed", response: { id: "resp_123" } }))
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  const address = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${address.port}/backend-api/codex/responses`,
    headers: () => headers,
    async [Symbol.asyncDispose]() {
      for (const socket of sockets.clients) socket.terminate()
      sockets.close()
      server.close()
    },
  }
}
