import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { NetworkMode } from "../src/network-mode"
import { isolatedEnv } from "./fixture/environment"
import { scriptedModel } from "./fixture/product-run"

// Loginom AI Agent (B2.8, U4): the product's defaults reach the server the CLI starts without Desktop's environment.
// Each case starts `serve` without the product's switches in the environment (no `LOGINOM_AI_AGENT_DISABLE_*`, no
// inline config) and with every proxy variable pointing to a stub that records connections, so a request off loopback
// is seen, not made. The network mode is the `network` key of the global config. «Только этот компьютер» repeats S6 of
// the spike: start, session, a turn with a scripted model that calls `todowrite`, exit. No case reaches a real model:
// OpenCode's free model is a local server listed by a catalog file in its place.
const cli = path.join(import.meta.dir, "..")
const password = "network-mode-test"
const roots: string[] = []

afterAll(async () => {
  await Promise.all(roots.map((root) => fs.rm(root, { recursive: true, force: true })))
})

describe("network mode in the global config", () => {
  test("is online without a value and device for any other value or a broken file", async () => {
    const config = await temporary("cli-network-read-")
    const write = (name: string, text: string) => Bun.write(path.join(config, name), text)
    expect(await NetworkMode.read(config)).toBe("online")
    await write("loginom-ai-agent.json", JSON.stringify({ model: "stub/stub-model" }))
    expect(await NetworkMode.read(config)).toBe("online")
    await write("loginom-ai-agent.json", JSON.stringify({ network: "device" }))
    expect(await NetworkMode.read(config)).toBe("device")
    await write("loginom-ai-agent.jsonc", `{\n  // «Интернет»\n  "network": "online",\n}\n`)
    expect(await NetworkMode.read(config)).toBe("online")
    await write("loginom-ai-agent.jsonc", JSON.stringify({ network: "intranet" }))
    expect(await NetworkMode.read(config)).toBe("device")
    await write("loginom-ai-agent.json", JSON.stringify({ network: "online" }))
    await write("loginom-ai-agent.jsonc", `{ "network": "online"`)
    expect(await NetworkMode.read(config)).toBe("device")
  })
})

describe("product defaults of the server", () => {
  test("diagnostics and the report use the effective default when no model is configured", async () => {
    const root = await temporary("cli-network-fallback-diagnostics-")
    const project = path.join(root, "project")
    await fs.mkdir(project)
    const service = scriptedModel([{ text: "Fixture answer" }])
    const provider = stub(service.url).stub
    await Bun.write(path.join(root, "config", "loginom-ai-agent.json"), JSON.stringify({
      network: "device",
      providers: { test: { ...provider, models: { "only-model": { name: "Fixture model" } } } },
    }))

    try {
      const { value, requests } = await serve(root, async (call) => {
        await active(call, project)
        const query = `location[directory]=${encodeURIComponent(project)}`
        const sessionID = (await call("POST", "/api/session", { location: { directory: project } })).data.id
        await call("POST", `/api/session/${sessionID}/prompt`, { text: "Reply with the fixture answer." })
        await call("POST", `/api/experimental/session/${sessionID}/wait`, {})
        const status = await call("POST", `/api/rpc/loginom.diagnostics/status?${query}`, { input: { sessionID, check: true } })
        const report = await call("POST", `/api/rpc/loginom.diagnostics/report?${query}`, { input: {} })
        return { status: status.output, report: JSON.parse(report.output) }
      })

      expect(requests).toEqual([])
      expect(service.requests).toEqual(expect.arrayContaining([expect.objectContaining({ model: "only-model" })]))
      expect(value.status).toMatchObject({ model: { id: "test/only-model", available: true } })
      expect(value.report).toMatchObject({ model: "test/only-model" })
    } finally {
      await service.server.stop(true)
    }
  }, 60_000)

  test("diagnostics and the report use the model selected for the supplied session", async () => {
    const root = await temporary("cli-network-session-diagnostics-")
    const project = path.join(root, "project")
    const otherProject = path.join(root, "other-project")
    await fs.mkdir(project)
    await fs.mkdir(otherProject)
    const service = scriptedModel([{ text: "Fixture answer" }])
    const provider = stub(service.url).stub
    await Bun.write(path.join(root, "config", "loginom-ai-agent.json"), JSON.stringify({
      network: "device",
      model: "test/review-default",
      providers: { test: { ...provider, models: {
        "review-default": { name: "Fixture default" },
        "review-selected": { name: "Fixture selected" },
      } } },
    }))

    try {
      const { value, requests } = await serve(root, async (call) => {
        await active(call, project)
        const query = `location[directory]=${encodeURIComponent(project)}`
        const sessionID = (await call("POST", "/api/session", { location: { directory: project } })).data.id as string
        await call("POST", `/api/session/${sessionID}/model`, { model: { providerID: "test", id: "review-selected" } })
        await call("POST", `/api/session/${sessionID}/prompt`, { text: "Reply with the fixture answer." })
        await call("POST", `/api/experimental/session/${sessionID}/wait`, {})
        const selected = await call("POST", `/api/rpc/loginom.diagnostics/status?${query}`, { input: { sessionID, check: true } })
        const report = await call("POST", `/api/rpc/loginom.diagnostics/report?${query}`, { input: { sessionID } })
        const profile = await call("POST", `/api/rpc/loginom.diagnostics/status?${query}`, { input: { check: false } })
        const model = { providerID: "test", modelID: "review-preview" }
        const preview = await call("POST", `/api/rpc/loginom.diagnostics/status?${query}`, { input: { sessionID, model, check: true } })
        const previewReport = await call("POST", `/api/rpc/loginom.diagnostics/report?${query}`, { input: { sessionID, model } })
        await active(call, otherProject)
        const otherQuery = `location[directory]=${encodeURIComponent(otherProject)}`
        const unrelated = await call("POST", `/api/rpc/loginom.diagnostics/report?${otherQuery}`, { input: { sessionID, model } })
        return {
          selected: selected.output,
          report: JSON.parse(report.output),
          profile: profile.output,
          preview: preview.output,
          previewReport: JSON.parse(previewReport.output),
          unrelated: JSON.parse(unrelated.output),
        }
      })
      expect(requests).toEqual([])
      expect(service.requests).toEqual(expect.arrayContaining([expect.objectContaining({ model: "review-selected" })]))
      expect(value.selected).toMatchObject({ model: { id: "test/review-selected", available: true } })
      expect(value.report).toMatchObject({ model: "test/review-selected" })
      expect(value.profile).toMatchObject({ model: { id: "test/review-default", available: true } })
      expect(value.preview).toMatchObject({ model: { id: "test/review-preview", available: false } })
      expect(value.previewReport).toMatchObject({ model: "test/review-preview" })
      expect(value.unrelated).toMatchObject({ model: null })
    } finally {
      await service.server.stop(true)
    }
  }, 60_000)

  test("the diagnostics report masks an effective provider config key without contacting the provider", async () => {
    const root = await temporary("cli-network-diagnostics-")
    const project = path.join(root, "project")
    await fs.mkdir(project)
    const key = "fixture-provider-config-value"
    const provider = stub("http://127.0.0.1:9/v1").stub
    const model = `test/${key}`
    await Bun.write(path.join(root, "config", "loginom-ai-agent.json"), JSON.stringify({
      network: "device",
      model,
      providers: { test: { ...provider, settings: { ...provider.settings, apiKey: key }, models: { [key]: { name: "Fixture" } } } },
    }))

    const result = await serve(root, async (call) => {
      await active(call, project)
      const query = `location[directory]=${encodeURIComponent(project)}`
      const status = await call("POST", `/api/rpc/loginom.diagnostics/status?${query}`, { input: { check: false } })
      expect(status.output).toMatchObject({ model: { id: model, available: true } })
      const report = await call("POST", `/api/rpc/loginom.diagnostics/report?${query}`, { input: {} })
      const preview = await call("POST", `/api/rpc/loginom.diagnostics/report?${query}`, {
        input: { model: { providerID: "test", modelID: encodeURIComponent(key + "/") } },
      })
      return { report: JSON.parse(report.output), preview: JSON.parse(preview.output) }
    })
    expect(result.requests).toEqual([])
    expect(result.value).toMatchObject({ report: { model: "[redacted]" }, preview: { model: "[redacted]" } })
  }, 60_000)

  test("«Только этот компьютер» repeats S6 without a request off loopback", async () => {
    const root = await temporary("cli-network-device-")
    const project = path.join(root, "project")
    const model = scriptedModel([
      { tools: [{ name: "todowrite", input: { todos: [{ content: "check", status: "pending", priority: "low" }] } }] },
      { text: "done" },
    ])
    await Bun.write(path.join(root, "config", "loginom-ai-agent.json"), JSON.stringify({ network: "device" }))
    // A project cannot open the network the global config closed.
    await Bun.write(
      path.join(project, ".loginom-ai-agent", "loginom-ai-agent.json"),
      JSON.stringify({ network: "online", model: "stub/stub-model", providers: stub(model.url) }),
    )
    try {
      const result = await serve(root, async (call) => {
        await active(call, project)
        const query = `location[directory]=${encodeURIComponent(project)}`
        const models = (await call("GET", `/api/model?${query}`)).data as {
          providerID: string
        }[]
        const diagnostics = await call("POST", `/api/rpc/loginom.diagnostics/status?${query}`, {
          input: { check: false },
        })
        expect(diagnostics.output).toMatchObject({ model: { id: "stub/stub-model", available: true } })
        const session = (await call("POST", "/api/session", { location: { directory: project } })).data.id as string
        await call("POST", `/api/session/${session}/prompt`, { text: "Make a todo list" })
        await call("POST", `/api/experimental/session/${session}/wait`, {})
        return models.map((item) => item.providerID)
      })
      expect(result.requests).toEqual([])
      expect(result.value).toContain("stub")
      expect(result.value).not.toContain("opencode")
      // The turn ran: the next request carries the `todowrite` call and its result.
      expect(model.requests.length).toBeGreaterThanOrEqual(2)
      expect(JSON.stringify(model.requests.at(-1)?.messages)).toContain("todowrite")
      expect(JSON.stringify(model.requests.at(-1)?.messages)).toContain(`"role":"tool"`)
    } finally {
      await model.server.stop(true)
    }
  }, 60_000)

  // A service applies the saved environment of its config (`env`) before it starts the server. When that moves
  // LOGINOM_AI_AGENT_CONFIG_DIR, the mode comes from the directory the server then reads, not from the one it started with.
  test("«Только этот компьютер» in a config dir moved by the saved service environment keeps the service offline", async () => {
    const root = await temporary("cli-network-service-")
    const project = path.join(root, "project")
    const saved = path.join(root, "saved-config")
    await fs.mkdir(project)
    await Bun.write(
      path.join(saved, "loginom-ai-agent.json"),
      JSON.stringify({ network: "device", model: "stub/missing", providers: stub("http://127.0.0.1:9/v1") }),
    )
    const free = net.createServer()
    await new Promise<void>((resolve) => free.listen(0, "127.0.0.1", resolve))
    const port = (free.address() as net.AddressInfo).port
    await new Promise((resolve) => free.close(resolve))
    await Bun.write(
      path.join(root, "config", "service-local.json"),
      JSON.stringify({ port, env: { LOGINOM_AI_AGENT_CONFIG_DIR: saved } }),
    )
    const result = await serve(
      root,
      async (call) => {
        await active(call, project)
        const query = `location[directory]=${encodeURIComponent(project)}`
        const models = (await call("GET", `/api/model?${query}`)).data as {
          providerID: string
        }[]
        const diagnostics = await call("POST", `/api/rpc/loginom.diagnostics/status?${query}`, { input: { check: false } })
        const fallback = await call("GET", `/api/model/default?${query}`)
        const report = await call("POST", `/api/rpc/loginom.diagnostics/report?${query}`, { input: {} })
        return {
          models: models.map((item) => item.providerID),
          status: diagnostics.output,
          fallback: fallback.data,
          report: JSON.parse(report.output),
        }
      },
      {},
      ["--service"],
    )
    expect(result.requests).toEqual([])
    // The server read the moved config (its provider is listed) and offers no free model.
    expect(result.value.models).toContain("stub")
    expect(result.value.models).not.toContain("opencode")
    expect(result.value.fallback).toMatchObject({ providerID: "stub", id: "stub-model" })
    expect(result.value.status).toMatchObject({
      network: "device",
      model: { id: "stub/missing", available: false },
      catalog: { bundled: false, source: "notConnected" },
    })
    expect(result.value.report).toMatchObject({ model: "stub/missing" })
  }, 60_000)

  test("«Интернет» by default asks the model catalog and answers with OpenCode's free model", async () => {
    const free = await freeModel()
    try {
      const result = await freeTurn(free, {})
      expect(result.value.skills).toEqual(skills)
      expect(result.requests).toContain("CONNECT models.opencode.ai:443 HTTP/1.1")
      expect(result.value.models).toContain("big-pickle")
      // The free route signs in as `public`, not with a configured key.
      expect(free.authorizations).not.toHaveLength(0)
      expect(free.authorizations.every((value) => value === "Bearer public")).toBe(true)
      expect(result.value.messages).toContain("Free model answer")
    } finally {
      await free.server.stop(true)
    }
  }, 60_000)

  test("«Только этот компьютер» offers no free model from the same catalog", async () => {
    const free = await freeModel()
    try {
      const result = await freeTurn(free, { network: "device" })
      expect(result.value.skills).toEqual(skills)
      expect(result.requests).toEqual([])
      expect(result.value.models).not.toContain("big-pickle")
      expect(free.authorizations).toEqual([])
      expect(result.value.messages).not.toContain("Free model answer")
    } finally {
      await free.server.stop(true)
    }
  }, 60_000)
})

// `.claude` skills are never read, in either mode and without the variable; `.agents` is read by the same plugin, so its
// skill shows the roots were scanned.
const skills = { "home-agents": true, "home-claude": false, "project-claude": false }

// A model-less turn in a project whose catalog file lists only OpenCode's free model at `free`, with a skill in each of
// `~/.agents`, `~/.claude` and the project's `.claude`.
async function freeTurn(free: Awaited<ReturnType<typeof freeModel>>, config: Record<string, unknown>) {
  const root = await temporary("cli-network-free-")
  const project = path.join(root, "project")
  const skill = (directory: string, name: string) =>
    Bun.write(
      path.join(directory, name, "SKILL.md"),
      `---\nname: ${name}\ndescription: ${name} skill.\n---\n\n${name}\n`,
    )
  await skill(path.join(root, ".agents", "skills"), "home-agents")
  await skill(path.join(root, ".claude", "skills"), "home-claude")
  await skill(path.join(project, ".claude", "skills"), "project-claude")
  await Bun.write(path.join(root, "config", "loginom-ai-agent.json"), JSON.stringify(config))
  const catalog = path.join(root, "catalog.json")
  await Bun.write(catalog, JSON.stringify(free.catalog))
  return serve(
    root,
    async (call) => {
      await active(call, project)
      const query = `location[directory]=${encodeURIComponent(project)}`
      const listed = ((await call("GET", `/api/skill?${query}`)).data as { id: string }[]).map((item) => item.id)
      const models = (await call("GET", `/api/model?${query}`)).data as { id: string }[]
      const session = (await call("POST", "/api/session", { location: { directory: project } })).data.id as string
      await call("POST", `/api/session/${session}/prompt`, { text: "Say hello" })
      await call("POST", `/api/experimental/session/${session}/wait`, {})
      const messages = await call("GET", `/api/session/${session}/message`)
      return {
        skills: Object.fromEntries(Object.keys(skills).map((name) => [name, listed.includes(name)])),
        models: models.map((item) => item.id),
        messages: JSON.stringify(messages),
      }
    },
    { LOGINOM_AI_AGENT_MODELS_PATH: catalog },
  )
}

// OpenCode's free model as a local OpenAI-compatible server, and a catalog naming it as models.dev would.
async function freeModel() {
  const authorizations: (string | null)[] = []
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      if (!new URL(request.url).pathname.endsWith("/chat/completions"))
        return new Response("not found", { status: 404 })
      authorizations.push(request.headers.get("authorization"))
      const chunk = (body: unknown) => `data: ${JSON.stringify(body)}\n\n`
      const base = { id: "free", object: "chat.completion.chunk", created: 0, model: "big-pickle" }
      return new Response(
        [
          chunk({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "Free model answer" } }] }),
          chunk({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
          "data: [DONE]\n\n",
        ].join(""),
        { headers: { "content-type": "text/event-stream" } },
      )
    },
  })
  const catalog = {
    opencode: {
      id: "opencode",
      name: "OpenCode",
      env: ["OPENCODE_API_KEY"],
      models: {
        "big-pickle": {
          id: "big-pickle",
          type: "chat",
          name: "Big Pickle",
          release_date: "2025-10-17",
          modalities: { input: ["text"], output: ["text"] },
          capabilities: { tools: { supported: true }, reasoning: { supported: false } },
          cost: { text: { input: { price: 0 }, output: { price: 0 } } },
          api: {
            "chat-completions": {
              base_url: `http://127.0.0.1:${server.port}/v1`,
              sdk: { opencodeai: "@opencode/ai/providers/openai-compatible" },
            },
          },
        },
      },
    },
  }
  return { server, authorizations, catalog }
}

function stub(url: string) {
  return {
    stub: {
      name: "Stub provider",
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: url },
      models: {
        "stub-model": { name: "Stub model", capabilities: { tools: true, input: ["text"], output: ["text"] } },
      },
    },
  }
}

type Call = ReturnType<typeof api>

// `serve --port 0` (or `args`) in an isolated home with a recording proxy stub; `run` drives it, then the server stops.
async function serve<A>(
  root: string,
  run: (call: Call) => Promise<A>,
  overrides: Record<string, string | undefined> = {},
  args = ["--port", "0"],
) {
  const requests: string[] = []
  const proxy = net.createServer((socket) =>
    socket.once("data", (chunk) => {
      requests.push(chunk.toString("latin1").split("\r\n")[0]!)
      socket.destroy()
    }),
  )
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve))
  const address = `http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`
  const child = Bun.spawn([process.execPath, path.join(cli, "src/index.ts"), "serve", ...args], {
    // The CLI entry needs the preload from this package's bunfig.toml.
    cwd: cli,
    env: isolatedEnv(root, {
      LOGINOM_AI_AGENT_CONFIG_CONTENT: undefined,
      LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: undefined,
      LOGINOM_AI_AGENT_DISABLE_FREE_MODELS: undefined,
      LOGINOM_AI_AGENT_DISABLE_CLAUDE_CODE: undefined,
      LOGINOM_AI_AGENT_DISABLE_CLAUDE_CODE_SKILLS: undefined,
      LOGINOM_AI_AGENT_MODELS_URL: undefined,
      LOGINOM_AI_AGENT_MODELS_PATH: undefined,
      LOGINOM_AI_AGENT_PASSWORD: password,
      LOGINOM_AI_AGENT_SERVICE_IDENTITY: undefined,
      LOGINOM_AI_AGENT_SERVICE_PORT: undefined,
      OPENCODE_API_KEY: undefined,
      HTTPS_PROXY: address,
      HTTP_PROXY: address,
      ALL_PROXY: address,
      https_proxy: address,
      http_proxy: address,
      all_proxy: address,
      NO_PROXY: "127.0.0.1,localhost",
      no_proxy: "127.0.0.1,localhost",
      ...overrides,
    }),
    stdout: "pipe",
    stderr: "pipe",
  })
  try {
    const url = await listening(child)
    // A service keeps its password in its config file, written before it listens.
    const secret = args.includes("--service")
      ? (await Bun.file(path.join(root, "config", "service-local.json")).json()).password
      : password
    const value = await run(api(url, secret))
    return { value, requests }
  } finally {
    child.kill("SIGTERM")
    await child.exited
    await new Promise((resolve) => proxy.close(resolve))
  }
}

// A cold Location lists its skills and models before the product plugin settles; it activates last.
async function active(call: Call, project: string) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const plugins = (await call("GET", `/api/plugin?location[directory]=${encodeURIComponent(project)}`)).data as {
      id?: string
      state: { status: string }
    }[]
    if (plugins.some((plugin) => plugin.id === "loginom.product" && plugin.state.status === "active")) return
    await Bun.sleep(50)
  }
  throw new Error("the product plugin did not activate")
}

async function listening(child: Bun.Subprocess<"ignore", "pipe", "pipe">) {
  const stderr = new Response(child.stderr).text()
  const decoder = new TextDecoder()
  const output = { text: "" }
  for await (const chunk of child.stdout) {
    output.text += decoder.decode(chunk)
    const url = /server listening on (http:\/\/\S+)/.exec(output.text)?.[1]
    if (url) return url
  }
  throw new Error(`serve exited with ${await child.exited}: ${await stderr}`)
}

function api(base: string, secret: string) {
  return async (method: string, route: string, body?: unknown) => {
    const response = await fetch(new URL(route, base), {
      method,
      headers: {
        authorization: `Basic ${btoa(`loginom-ai-agent:${secret}`)}`,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${text}`)
    return text ? JSON.parse(text) : undefined
  }
}

async function temporary(prefix: string) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)))
  roots.push(root)
  return root
}
