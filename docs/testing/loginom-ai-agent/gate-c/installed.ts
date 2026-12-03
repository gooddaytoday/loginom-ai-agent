import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { closeSync, openSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { chromium, expect } from "../../../../packages/app/node_modules/@playwright/test"
import { serveLoginomConnection } from "../../../../packages/loginom-host/test/fixtures/loginom-connection"
import { gateMessageContents } from "../../../../packages/app/e2e/utils/gate-scenarios"
import { scenarios } from "./scenarios"

const modelName = "Модель фикстуры"
const modelID = "test/fixture"
const loopback = "127.0.0.1"
const policyPath = "/etc/loginom-ai-agent/loginom-ai-agent.json"

function addresses(base: string) {
  const prefix = "loginom-model-server-"
  const of = (index: number) => base + "/case-" + index + "/v1"
  const addressID = (address: string) => prefix + createHash("sha256").update(address).digest("hex")
  const allowed = Array.from({ length: 256 }, (_, index) => of(index)).find((address) => addressID(address).startsWith(prefix + "a"))
  assert(allowed, "Expected a fixture address in the overlapping policy family")
  return { allowed, denied: allowed === of(0) ? of(1) : of(0), allowedID: addressID(allowed), prefix }
}

const mode = process.env.GATE_C_POLICY_CASE ?? "control"
const base = "http://" + loopback + ":28942"
const modelServers = addresses(base)
if (process.argv[2] === "policy") {
  assert.equal(process.getuid?.(), 0)
  assert(await Bun.file("/.dockerenv").exists(), "Machine policy is written only in Docker")
  assert(["deny", "overlap", "exception"].includes(mode))
  const policies = [
    { action: "integration.use", resource: "*", effect: "deny" },
    { action: "integration.use", resource: "test", effect: "allow" },
    { action: "integration.connect", resource: "*", effect: "deny" },
    { action: "integration.connect", resource: "test", effect: "allow" },
  ]
  if (mode !== "deny") policies.push(
    { action: "integration.use", resource: modelServers.prefix + "a*", effect: "allow" },
    { action: "integration.use", resource: modelServers.prefix + "a?*", effect: "deny" },
    { action: "integration.connect", resource: modelServers.prefix + "a*", effect: "allow" },
    { action: "integration.connect", resource: modelServers.prefix + "a?*", effect: "deny" },
  )
  if (mode === "exception") policies.push(
    { action: "integration.use", resource: modelServers.allowedID, effect: "allow" },
    { action: "integration.connect", resource: modelServers.allowedID, effect: "allow" },
  )
  await mkdir(path.dirname(policyPath), { recursive: true })
  await writeFile(policyPath, JSON.stringify({ policies }))
  process.exit(0)
}

const { GATE_C_ROOT: root, GATE_C_DESKTOP: executable, GATE_C_EVIDENCE: output, GATE_C_SCENARIO: scenario } = process.env
assert(root && executable && output && scenario)
assert(process.getuid?.() !== 0)
const slug = path.basename(executable)
const evidence = path.join(output, scenario === "9" ? mode : scenario)
await mkdir(evidence, { recursive: false })
const checks: string[] = []
const fixtureFile = path.resolve(import.meta.dir, "../../../../packages/loginom-host/test/fixtures/package-docs/demo.lgp")
const user = process.env.GATE_C_FIXTURE_USER
assert(user && /^[\w-]+$/.test(user), "Expected a fixture user")
const packagePath = "/" + user + "/Продажи.lgp"
const loginom = await serveLoginomConnection({ packages: { [packagePath]: { file: fixtureFile, name: "Продажи" } } })
const modelBodies: unknown[] = []
const discoveries: string[] = []
let fault: "unavailable" | undefined
const model = Bun.serve({
  hostname: loopback,
  port: new URL(base).port,
  async fetch(request) {
    const { pathname } = new URL(request.url)
    if (request.method === "GET" && pathname.endsWith("/models")) {
      discoveries.push(pathname)
      return Response.json({ object: "list", data: [{ id: "fixture", object: "model" }] })
    }
    if (request.method !== "POST" || pathname !== "/v1/chat/completions") return new Response(null, { status: 404 })
    const body: unknown = await request.json()
    if (typeof body !== "object" || !body || !("model" in body) || body.model !== "fixture") {
      return Response.json({ error: "Expected fixture model" }, { status: 400 })
    }
    modelBodies.push(body)
    if (fault === "unavailable") {
      return Response.json({ error: { message: "Gate C fixture unavailable", type: "server_error" } }, { status: 503 })
    }
    const delta = { id: "gate-c", object: "chat.completion.chunk", created: 1, model: "fixture" }
    const events = [
      { ...delta, choices: [{ index: 0, delta: { role: "assistant", content: "Ответ фикстуры." }, finish_reason: null }] },
      { ...delta, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ]
    return new Response(events.map((event) => "data: " + JSON.stringify(event) + "\n\n").join("") + "data: [DONE]\n\n", {
      headers: { "content-type": "text/event-stream" },
    })
  },
})

const debug = "http://" + loopback + ":28943"
const provider = {
  name: modelName,
  package: "@opencode/ai/providers/openai-compatible",
  settings: { baseURL: base + "/v1", apiKey: "fixture" },
  models: { fixture: { name: modelName, type: "chat" } },
}
const log = openSync(path.join(evidence, "desktop.log"), "w")
let app: ReturnType<typeof Bun.spawn> | undefined
try {
  const preflight = await fetch(base + "/v1/models")
  assert.equal(preflight.status, 200)
  assert.deepEqual((await preflight.json()).data.map((entry: { id: string }) => entry.id), ["fixture"])
  const completion = await fetch(base + "/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "fixture", messages: [{ role: "user", content: "Проверка фикстуры" }] }),
  })
  assert.equal(completion.status, 200)
  assert((await completion.text()).includes("data: [DONE]"))
  modelBodies.length = 0
  discoveries.length = 0
  app = Bun.spawn([executable, "--remote-debugging-port=" + new URL(debug).port, "--lang=ru"], {
    cwd: root,
    env: {
      ...process.env,
      LANGUAGE: "ru",
      LANG: "ru_RU.UTF-8",
      LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "1",
      LOGINOM_AI_AGENT_CONFIG_PROJECT_DISABLE: "1",
      LOGINOM_AI_AGENT_CONFIG_CONTENT: JSON.stringify({
        model: modelID,
        small_model: modelID,
        providers: {
          test: provider,
          ...(scenario === "9" && { public: { ...provider, name: "Контрольный провайдер", models: {
            blocked: { name: "Контрольная внешняя модель", type: "chat" },
          } } }),
        },
      }),
    },
    stdout: log,
    stderr: log,
  })
  closeSync(log)
  const child = app
  await expect.poll(async () => {
    assert.equal(child.exitCode, null, "Desktop exited before CDP was ready")
    return (await fetch(debug + "/json/version", { signal: AbortSignal.timeout(1000) }).catch(() => undefined))?.ok
  }, { timeout: 90_000 }).toBe(true)
  const browser = await chromium.connectOverCDP(debug)
  const context = browser.contexts()[0]
  assert(context, "Expected the packaged Desktop browser context")
  await expect.poll(() => context.pages().some((page) => page.url().includes("index.html")), { timeout: 90_000 }).toBe(true)
  const page = context.pages().find((page) => page.url().includes("index.html"))
  assert(page)
  const resize = async (width: number) => {
    await page.setViewportSize({ width, height: 900 })
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
  }
  await resize(1280)
  const state = process.env.XDG_STATE_HOME
  assert(state?.startsWith(root + path.sep))
  const registration = Bun.file(path.join(state, slug, "service-desktop.json"))
  await expect.poll(() => registration.exists(), { timeout: 90_000 }).toBe(true)
  const service: unknown = await registration.json()
  assert(service && typeof service === "object" && "url" in service && typeof service.url === "string")
  assert("password" in service && typeof service.password === "string")
  const serviceURL = new URL(service.url)
  assert.equal(serviceURL.hostname, loopback)
  const authorization = "Basic " + Buffer.from("loginom-ai-agent:" + service.password).toString("base64")
  const api = (resource: string, body?: unknown) => fetch(new URL(resource, serviceURL), {
    headers: { authorization, "content-type": "application/json" },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(75_000),
  })
  const rpc = async (method: string, input: unknown = {}) => {
    const response = await api("/api/rpc/" + method, { input })
    assert(response.ok, method + " returned HTTP " + response.status)
    return (await response.json()).output
  }
  const screenshot = async (name: string) => {
    for (const width of [1280, 390]) {
      await resize(width)
      await page.screenshot({ path: path.join(evidence, name + "-" + width + ".png"), animations: "disabled" })
    }
    await resize(1280)
  }
  const check = async (name: string, action: () => Promise<void>) => {
    try {
      await action()
    } catch (error) {
      await screenshot("failed-" + (checks.length + 1)).catch(() => undefined)
      throw error
    }
    checks.push(name)
    console.log("PASS " + name)
  }
  const implementation = scenarios[scenario]
  assert(implementation, "Unknown scenario")
  await implementation({
    page, screenshot, check, api, rpc, loginom, packagePath, modelName, modelServers, mode, discoveries,
    modelRequests: (prompt: string) => modelBodies.filter((body) => gateMessageContents(body, "user").includes(prompt)),
    setFault: (value) => { fault = value },
  })
  assert(modelBodies.length > 0, "Desktop never reached test/fixture")
  console.log("PASS " + scenario + " / " + mode)
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  await model.stop(true)
  await loginom.close()
  if (app && app.exitCode === null) {
    app.kill()
    await app.exited
  }
  await writeFile(path.join(evidence, "result.json"), JSON.stringify({
    scenario, mode, checks, model: modelID, modelRequests: modelBodies.length, exitCode: process.exitCode ?? 0,
  }, null, 2) + "\n")
}
