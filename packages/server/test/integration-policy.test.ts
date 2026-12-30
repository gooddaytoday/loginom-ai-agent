import { expect } from "bun:test"
import { Credential } from "@opencode/core/credential"
import { Integration } from "@opencode/core/integration"
import { WellKnown } from "@opencode/core/wellknown"
import type { ConfigPolicy } from "@opencode/schema/config/policy"
import { Context, Effect, Layer } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { createRoutes } from "../src/routes"
import { pluginsLoaded, serveRoutes } from "./fixture/routes"

it.live("integration policy filters /connect and blocks denied integrations and providers", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped("opencode-integration-policy-")
    const context = yield* Layer.build(
      createRoutes({
        password: "secret",
        database: { path: ":memory:" },
        models: { fetch: false },
        fs: { filewatcher: false },
        config: {
          directory: tmp.path,
          project: false,
          content: JSON.stringify({
            providers: {
              custom: {
                name: "Configured Custom Provider",
                package: "@opencode/ai/providers/openai-compatible",
                settings: { apiKey: "secret" },
                models: { chat: {} },
              },
            },
            mcp: { servers: { wiki: { type: "remote", url: "http://127.0.0.1:9/mcp" } } },
            policies: [
              { action: "integration.connect", resource: "*", effect: "deny" },
              { action: "integration.connect", resource: "opencode", effect: "allow" },
              { action: "integration.connect", resource: "openai", effect: "allow" },
              { action: "integration.use", resource: "*", effect: "deny" },
              { action: "integration.use", resource: "openai", effect: "allow" },
              { action: "integration.use", resource: "opencode#org_01M3CAP8H43Z49CER6NT0Y3ZF1", effect: "allow" },
            ],
          }),
        },
      }).pipe(Layer.provide(HttpServer.layerServices)),
    )
    const handler = Context.get(context, HttpRouter.HttpRouter)
      .asHttpEffect()
      .pipe(HttpEffect.toWebHandlerWith(context))
    const request = (method: "GET" | "POST", route: string, body?: unknown) =>
      Effect.promise(async (signal) => {
        const url = new URL(route, "http://opencode.local")
        url.searchParams.set("location[directory]", tmp.path)
        const response = await handler(
          new Request(url, {
            method,
            headers: {
              authorization: `Basic ${btoa("loginom-ai-agent:secret")}`,
              ...(body === undefined ? {} : { "content-type": "application/json" }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal,
          }),
        )
        return { status: response.status, body: response.status === 204 ? undefined : await response.json() }
      })

    yield* pluginsLoaded(context, tmp.path)
    const integrations = yield* request("GET", "/api/integration")
    expect(integrations.status).toBe(200)
    // MCP sign-ins are outside integration policy; `mcp.use` governs MCP servers.
    const listed: { id: string; metadata?: { source?: string; modelUseDenied?: boolean } }[] = integrations.body.data
    const regular = listed.filter((integration) => integration.metadata?.source !== "mcp")
    expect(regular.map((integration) => integration.id).sort()).toEqual(["openai", "opencode"])
    expect(
      regular.filter((integration) => integration.metadata?.modelUseDenied !== true).map((item) => item.id),
    ).toEqual(["openai"])
    const mcp = listed.find((integration) => integration.metadata?.source === "mcp")
    expect(mcp?.id).toStartWith("mcp_")
    const signIn = yield* request("POST", `/api/integration/${encodeURIComponent(mcp?.id ?? "")}/connect/oauth`, {
      methodID: mcp?.id,
    })
    expect(signIn.body?.kind).not.toBe("integration_policy")

    const denied = yield* request("POST", "/api/integration/anthropic/connect/key", { key: "sk-test" })
    expect(denied.status).toBe(400)
    expect(denied.body).toMatchObject({ _tag: "InvalidRequestError", kind: "integration_policy" })
    const credential = yield* request("POST", "/api/credential", {
      integrationID: "anthropic",
      value: { type: "key", key: "sk-test" },
    })
    expect(credential.status).toBe(400)
    expect(credential.body).toMatchObject({ _tag: "InvalidRequestError", kind: "integration_policy" })
    expect((yield* request("GET", "/api/credential")).body.data).toEqual([])
    const wellknown = yield* request("POST", "/api/experimental/integration/wellknown", { url: "https://ai.acme.com" })
    expect(wellknown.body).toMatchObject({ kind: "integration_policy" })

    // The signed-out free tier and the authored provider are both denied.
    expect((yield* request("GET", "/api/provider")).body.data).toEqual([])
  }),
)

const gatewayCases: { name: string; policies: ConfigPolicy.Info[]; allowed: boolean }[] = [
  {
    name: "offers the gateway when its provider is the only one allowed",
    policies: [
      { action: "provider.use", resource: "*", effect: "deny" },
      { action: "provider.use", resource: "review-gateway", effect: "allow" },
    ],
    allowed: true,
  },
  {
    name: "hides the gateway when its only provider is denied",
    policies: [{ action: "provider.use", resource: "review-gateway", effect: "deny" }],
    allowed: false,
  },
]

for (const scenario of gatewayCases) {
  it.live(scenario.name, () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped("opencode-gateway-policy-")
      const gateway = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch(request) {
              const url = new URL(request.url)
              if (url.pathname === "/.well-known/opencode") {
                return Response.json({
                  auth: { command: ["false"], env: "GATEWAY_TOKEN" },
                  remote_config: { url: `${url.origin}/config` },
                })
              }
              if (url.pathname !== "/config") return new Response(null, { status: 404 })
              return Response.json({
                config: {
                  provider: {
                    "review-gateway": {
                      npm: "@ai-sdk/openai-compatible",
                      options: { apiKey: "test-key", baseURL: url.origin },
                      models: { chat: {} },
                    },
                  },
                },
              })
            },
          }),
        ),
        (gateway) => Effect.promise(() => gateway.stop(true)),
      )
      const server = yield* serveRoutes({
        password: "secret",
        database: { path: ":memory:" },
        models: { fetch: false },
        fs: { filewatcher: false },
        config: { directory: tmp.path, project: false, content: JSON.stringify({ policies: scenario.policies }) },
      })
      yield* Effect.gen(function* () {
        const wellknown = yield* WellKnown.Service
        const credentials = yield* Credential.Service
        yield* wellknown.add(gateway.url.origin)
        yield* credentials.create({
          integrationID: Integration.ID.make(gateway.url.origin),
          value: Credential.Key.make({ type: "key", key: "gateway-key" }),
        })
      }).pipe(Effect.provide(server.context))
      yield* server.pluginsLoaded(tmp.path)

      const request = (route: string) =>
        Effect.promise((signal) => {
          const url = new URL(route, "http://opencode.local")
          url.searchParams.set("location[directory]", tmp.path)
          return server.fetch(url, {
            headers: { authorization: `Basic ${btoa("loginom-ai-agent:secret")}` },
            signal,
          })
        })

      const modelResponse = yield* request("/api/model")
      expect(modelResponse.status).toBe(200)
      const models: { data: { id: string; providerID: string }[] } = yield* Effect.promise(() => modelResponse.json())
      expect(models.data.some((row) => row.providerID === "review-gateway" && row.id === "chat")).toBe(scenario.allowed)

      const integrationResponse = yield* request("/api/integration")
      expect(integrationResponse.status).toBe(200)
      const integrations: { data: { id: string; metadata?: { modelUseDenied?: boolean } }[] } = yield* Effect.promise(
        () => integrationResponse.json(),
      )
      const gatewayRow = integrations.data.find((row) => row.id === gateway.url.origin)
      expect(gatewayRow).toBeDefined()
      expect(gatewayRow?.metadata?.modelUseDenied !== true).toBe(scenario.allowed)
    }),
  )
}
