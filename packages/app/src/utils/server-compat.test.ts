import { describe, expect, test } from "bun:test"
import { createApiForServer, createSdkForServer } from "./server"
import { createCompatibleApi } from "./server-compat"

function setup(
  protocol: "v1" | "v2" | Promise<"v1" | "v2">,
  responses?: { vcs?: { branch: string; default_branch: string }; oauthAttempts?: string[] },
) {
  const requests: Request[] = []
  const fetcher = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init)
      requests.push(request)
      if (request.method === "PATCH") {
        return Response.json({
          id: "ses_1",
          slug: "ses_1",
          projectID: "project",
          directory: "/repo",
          title: "Session",
          version: "1",
          time: { created: 1, updated: 1 },
        })
      }
      if (request.method === "POST" && request.url.endsWith("/prompt_async"))
        return new Response(undefined, { status: 204 })
      if (request.method === "POST" && request.url.endsWith("/prompt")) {
        return Response.json({
          admittedSeq: 1,
          id: "msg_1",
          sessionID: "ses_1",
          timeCreated: 1,
          type: "user",
          data: { text: "hello" },
          delivery: "steer",
        })
      }
      if (request.method === "GET" && new URL(request.url).pathname === "/vcs")
        return Response.json(responses?.vcs ?? {})
      if (request.method === "POST" && request.url.endsWith("/oauth/authorize")) {
        const attempt = responses?.oauthAttempts?.shift()
        return Response.json(
          { url: "https://example.com/oauth", method: "auto", instructions: "Finish OAuth" },
          { headers: attempt ? { "x-opencode-oauth-attempt": attempt } : undefined },
        )
      }
      if (request.method === "GET") return Response.json([])
      return new Response(undefined, { status: 204 })
    },
    { preconnect: globalThis.fetch.preconnect },
  )
  const server = { url: "http://localhost:4096" }
  const api = createCompatibleApi({
    protocol: typeof protocol === "string" ? Promise.resolve(protocol) : protocol,
    current: createApiForServer({ server, fetch: fetcher }),
    legacy: (directory) => createSdkForServer({ server, fetch: fetcher, directory, throwOnError: true }),
    directory: "/repo",
  })
  return { api, requests }
}

describe("createCompatibleApi", () => {
  test("preserves command attachment notes and Loginom package MIME for V1", async () => {
    const { api, requests } = setup("v1")
    const parts = [
      { type: "text" as const, text: "Missing demo !`printf injected`.lgp", synthetic: true },
      {
        type: "file" as const,
        mime: "application/x-loginom-package",
        url: "file:///repo/demo.lgp",
        filename: "demo.lgp",
      },
    ]
    await api.session.command({
      sessionID: "ses_1",
      command: "inspect",
      arguments: "feature",
      files: [{ uri: "file:///repo/demo.lgp", name: "demo.lgp" }],
      legacyParts: parts,
    })

    expect(new URL(requests[0]!.url).pathname).toBe("/session/ses_1/command")
    expect(await requests[0]!.json()).toMatchObject({ command: "inspect", arguments: "feature", parts })
  })

  test("recognizes Loginom package paths in V1 commands without legacy parts", async () => {
    const { api, requests } = setup("v1")
    await api.session.command({
      sessionID: "ses_1",
      command: "inspect",
      arguments: "feature",
      files: [{ uri: "file:///repo/demo%20%231.LGP", name: "demo #1.LGP" }],
    })
    expect((await requests[0]!.json()).parts).toEqual([
      {
        type: "file",
        mime: "application/x-loginom-package",
        url: "file:///repo/demo%20%231.LGP",
        filename: "demo #1.LGP",
      },
    ])
  })

  /*
  test("routes V1 archive through the legacy session update", async () => {
    const { api, requests } = setup("v1")
    await api.session.archive({ sessionID: "ses_1", directory: "/repo" })

    const url = new URL(requests[0]!.url)
    expect(url.pathname).toBe("/session/ses_1")
    expect(requests[0]!.headers.get("x-opencode-directory")).toBe("%2Frepo")
    expect(requests[0]!.method).toBe("PATCH")
    expect(await requests[0]!.json()).toMatchObject({ time: { archived: expect.any(Number) } })
  })
  */

  test("converts current prompts to the V1 prompt contract", async () => {
    const { api, requests } = setup("v1")
    await api.session.prompt({
      sessionID: "ses_1",
      id: "msg_1",
      text: "hello @src/index.ts",
      agent: "build",
      model: { providerID: "provider", modelID: "model" },
      files: [
        { uri: "file:///repo/src/index.ts", name: "index.ts", mention: { text: "@src/index.ts", start: 6, end: 19 } },
        { uri: "data:text/plain;base64,aGVsbG8=", name: "notes.txt" },
      ],
    })

    expect(new URL(requests[0]!.url).pathname).toBe("/session/ses_1/prompt_async")
    const body = await requests[0]!.json()
    expect(body).toMatchObject({
      messageID: "msg_1",
      agent: "build",
      model: { providerID: "provider", modelID: "model" },
      parts: [
        { type: "text", text: "hello @src/index.ts" },
        {
          type: "file",
          mime: "text/plain",
          url: "file:///repo/src/index.ts",
          filename: "index.ts",
          source: {
            type: "file",
            text: { value: "@src/index.ts", start: 6, end: 19 },
            path: "file:///repo/src/index.ts",
          },
        },
        {
          type: "file",
          mime: "text/plain",
          url: "data:text/plain;base64,aGVsbG8=",
          filename: "notes.txt",
        },
      ],
    })
    expect(body.parts[2]).not.toHaveProperty("source")
  })

  test("preserves original parts for V1 optimistic reconciliation", async () => {
    const { api, requests } = setup("v1")
    await api.session.prompt({
      sessionID: "ses_1",
      id: "msg_1",
      text: "look",
      files: [{ uri: "data:image/png;base64,AAAA", name: "image.png" }],
      legacyParts: [
        { id: "prt_text", type: "text", text: "look" },
        { id: "prt_image", type: "file", mime: "image/png", url: "data:image/png;base64,AAAA", filename: "image.png" },
      ],
    })

    expect((await requests[0]!.json()).parts).toEqual([
      { id: "prt_text", type: "text", text: "look" },
      { id: "prt_image", type: "file", mime: "image/png", url: "data:image/png;base64,AAAA", filename: "image.png" },
    ])
  })

  test("resolves protocol detection once across implementation methods", async () => {
    let detections = 0
    const resolved = Promise.resolve<"v1" | "v2">("v2")
    const protocol = new Proxy(resolved, {
      get(target, property) {
        if (property !== "then") return Reflect.get(target, property, target)
        detections++
        return target.then.bind(target)
      },
    })
    const { api } = setup(protocol)

    await api.session.list()
    await api.session.list()

    expect(detections).toBe(1)
  })

  /*
  test("keeps V2 session actions on the current API", async () => {
    const { api, requests } = setup("v2")
    await api.session.archive({ sessionID: "ses_1" })

    expect(new URL(requests[0]!.url).pathname).toBe("/api/session/ses_1/archive")
    expect(requests[0]!.method).toBe("POST")
  })
  */

  test("uses the global V1 session search endpoint", async () => {
    const { api, requests } = setup("v1")
    await api.session.list({ parentID: null, search: "session", limit: 50 })

    expect(new URL(requests[0]!.url).pathname).toBe("/experimental/session")
  })

  /*
  test("projects the V1 default branch", async () => {
    const { api } = setup("v1", { vcs: { branch: "feature", default_branch: "dev" } })

    expect(await api.vcs.get({ location: { directory: "/repo" } })).toMatchObject({
      data: { branch: "feature", defaultBranch: "dev" },
    })
  })
  */

  test("translates current file searches to the V1 dirs parameter", async () => {
    const { api, requests } = setup("v1")
    await api.file.find({ location: { directory: "/repo" }, query: "src", type: "file", limit: 20 })

    const url = new URL(requests[0]!.url)
    expect(url.pathname).toBe("/find/file")
    expect(url.searchParams.get("dirs")).toBe("false")
    expect(url.searchParams.get("limit")).toBe("20")
  })

  test("routes V1 permission replies through the requested directory", async () => {
    const { api, requests } = setup("v1")
    await api.permission.reply({
      sessionID: "ses_1",
      requestID: "permission_1",
      reply: "once",
      location: { directory: "/other" },
    })

    expect(new URL(requests[0]!.url).pathname).toBe("/session/ses_1/permissions/permission_1")
    expect(new URL(requests[0]!.url).searchParams.get("directory")).toBe("/other")
  })

  test("disposes the V1 instance after connecting a provider", async () => {
    const { api, requests } = setup("v1")

    await api.integration.connect.key({
      integrationID: "openrouter",
      key: "secret",
      location: { directory: "/repo" },
    })

    expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
      "/auth/openrouter",
      "/instance/dispose",
      "/instance/dispose",
    ])
    expect(requests[1]!.headers.get("x-opencode-directory")).toBe("%2Frepo")
    expect(requests[2]!.headers.get("x-opencode-directory")).toBeNull()
  })

  test("sends the matching V1 OAuth attempt on status and completion", async () => {
    const { api, requests } = setup("v1", { oauthAttempts: ["attempt-a", "attempt-b"] })
    const oauth = api.integration.oauth
    const provider = { integrationID: "openrouter", location: { directory: "/repo" } }
    const input = { ...provider, methodID: "1", inputs: {} }
    const a = await oauth.connect(input)
    const b = await oauth.connect(input)
    expect(a.data.attemptID).not.toBe(b.data.attemptID)

    await oauth.status({ ...provider, attemptID: a.data.attemptID })
    await oauth.complete({ ...provider, attemptID: b.data.attemptID, code: "test-code" })
    const callbacks = requests.filter((request) => new URL(request.url).pathname.endsWith("/oauth/callback"))
    expect(callbacks.map((request) => request.headers.get("x-opencode-oauth-attempt"))).toEqual([
      "attempt-a",
      "attempt-b",
    ])
    expect(await Promise.all(callbacks.map((request) => request.json()))).toEqual([
      { method: 1 },
      { method: 1, code: "test-code" },
    ])
  })

  test("disposes the V1 instance after completing provider OAuth", async () => {
    const { api, requests } = setup("v1")
    const provider = { integrationID: "openrouter", location: { directory: "/repo" } }
    const authorization = await api.integration.oauth.connect({ ...provider, methodID: "0", inputs: {} })
    expect(authorization.data.attemptID).toBe("openrouter:0")
    await api.integration.oauth.complete({ ...provider, attemptID: "openrouter:0", code: "code" })

    expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
      "/provider/openrouter/oauth/authorize",
      "/provider/openrouter/oauth/callback",
      "/instance/dispose",
      "/instance/dispose",
    ])
    expect(requests[1]!.headers.get("x-opencode-oauth-attempt")).toBeNull()
    expect(await requests[1]!.json()).toEqual({ method: 0, code: "code" })
    expect(requests[2]!.headers.get("x-opencode-directory")).toBe("%2Frepo")
    expect(requests[3]!.headers.get("x-opencode-directory")).toBeNull()
  })
})
