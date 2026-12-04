import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { chromium, expect } from "@playwright/test"
import { serveLoginomConnection } from "../../../../packages/loginom-host/test/fixtures/loginom-connection"
import { gateMessageContents } from "../../../../packages/app/e2e/utils/gate-scenarios"
import { scenarios } from "./scenarios"
import { fixtureCredentials } from "./fixture-credentials"

const modelName = "Модель фикстуры"
const fixtureModel = "test-model"
const modelID = "test/" + fixtureModel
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
  assert.equal((await Bun.file("/run/systemd/container").text()).trim(), "lxc")
  assert(await Bun.file("/var/lib/gate-c-stand/ready").exists(), "Expected a prepared Gate C container")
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
const credentials = fixtureCredentials()
if (process.argv[2] === "validate-fixture") process.exit(0)
assert(root && executable && output && scenario && Object.hasOwn(scenarios, scenario))
assert(["control", "deny", "overlap", "exception"].includes(mode))
const coverage = scenario === "10" ? "attachment-selection" : "fixture"
assert.equal(process.getuid?.(), 1200)
const evidence = path.join(output, scenario === "9" ? mode : scenario)
await mkdir(evidence, { recursive: false })
const checks: string[] = []
const fixtureFile = path.resolve(import.meta.dir, "../../../../packages/loginom-host/test/fixtures/package-docs/demo.lgp")
const packagePath = "/" + credentials.user + "/Продажи.lgp"
const loginom = await serveLoginomConnection({ packages: { [packagePath]: { file: fixtureFile, name: "Продажи" } } })
const modelBodies: unknown[] = []
const discoveries: string[] = []
const policyProbes: { address: string; outcome: "denied" | "allowed"; requests: number }[] = []
let fault: "unavailable" | undefined
const model = Bun.serve({
  hostname: loopback,
  port: new URL(base).port,
  async fetch(request) {
    const { pathname } = new URL(request.url)
    if (request.method === "GET" && pathname.endsWith("/models")) {
      discoveries.push(pathname)
      return Response.json({ object: "list", data: [{ id: fixtureModel, object: "model" }] })
    }
    if (request.method !== "POST" || pathname !== "/v1/chat/completions") return new Response(null, { status: 404 })
    const body: unknown = await request.json()
    if (typeof body !== "object" || !body || !("model" in body) || body.model !== fixtureModel) {
      return Response.json({ error: "Expected fixture model" }, { status: 400 })
    }
    modelBodies.push(body)
    if (fault === "unavailable") {
      return Response.json({ error: { message: "Gate C fixture unavailable", type: "invalid_request_error" } }, { status: 400 })
    }
    const delta = { id: "gate-c", object: "chat.completion.chunk", created: 1, model: fixtureModel }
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
  models: { [fixtureModel]: { name: modelName, type: "chat" } },
}
let app: ReturnType<typeof Bun.spawn> | undefined
let closeDesktop: (() => Promise<unknown>) | undefined
let captureFailure: (() => Promise<unknown>) | undefined
let completed = false
let stage = "model preflight"
let failedStage: string | undefined
try {
  const preflight = await fetch(base + "/v1/models")
  assert.equal(preflight.status, 200)
  assert.deepEqual((await preflight.json()).data.map((entry: { id: string }) => entry.id), [fixtureModel])
  const completion = await fetch(base + "/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: fixtureModel, messages: [{ role: "user", content: "Проверка фикстуры" }] }),
  })
  assert.equal(completion.status, 200)
  assert((await completion.text()).includes("data: [DONE]"))
  modelBodies.length = 0
  discoveries.length = 0
  stage = "Desktop startup"
  app = Bun.spawn([executable, "--remote-debugging-port=" + new URL(debug).port, "--lang=ru", "--disable-background-networking"], {
    cwd: root,
    env: {
      ...process.env,
      GATE_C_FIXTURE_PASSWORD: undefined,
      LANGUAGE: "ru",
      LANG: "ru_RU.UTF-8",
      LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "1",
      LOGINOM_AI_AGENT_DISABLE_FREE_MODELS: "1",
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
    stdout: "ignore",
    stderr: "ignore",
  })
  const child = app
  let debuggerURL: string | undefined
  await expect.poll(async () => {
    assert.equal(child.exitCode, null, "Desktop exited before CDP was ready")
    const response = await fetch(debug + "/json/version", { signal: AbortSignal.timeout(1000) }).catch(() => undefined)
    if (!response?.ok) return false
    const data: unknown = await response.json().catch(() => undefined)
    if (!data || typeof data !== "object" || !("webSocketDebuggerUrl" in data)) return false
    if (typeof data.webSocketDebuggerUrl !== "string") return false
    debuggerURL = data.webSocketDebuggerUrl
    return true
  }, { timeout: 90_000 }).toBe(true)
  assert(debuggerURL && new URL(debuggerURL).hostname === loopback)
  stage = "CDP connection"
  const browser = await chromium.connectOverCDP(debuggerURL, { noDefaults: true })
  const cdp = await browser.newBrowserCDPSession()
  closeDesktop = () => cdp.send("Browser.close")
  const context = browser.contexts()[0]
  assert(context, "Expected the packaged Desktop browser context")
  stage = "Desktop renderer"
  await expect.poll(() => context.pages().some((page) => page.url().includes("index.html")), { timeout: 90_000 }).toBe(true)
  const page = context.pages().find((page) => page.url().includes("index.html"))
  assert(page)
  const resize = async (width: number) => {
    await page.setViewportSize({ width, height: 900 })
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
  }
  stage = "Desktop viewport"
  await resize(1280)
  stage = "Desktop service registration"
  const state = process.env.XDG_STATE_HOME
  assert(state && state.startsWith(root + path.sep))
  const registrations = new Bun.Glob("*/service-desktop.json")
  const registrationState: { service?: { url: string; password: string } } = {}
  await expect.poll(async () => {
    const [registration, extraRegistration] = registrations.scanSync({ cwd: state, absolute: true })
    if (!registration || extraRegistration) return false
    const data: unknown = await Bun.file(registration).json().catch(() => undefined)
    if (!data || typeof data !== "object" || !("url" in data) || typeof data.url !== "string") return false
    if (!("password" in data) || typeof data.password !== "string") return false
    registrationState.service = { url: data.url, password: data.password }
    return true
  }, { timeout: 90_000 }).toBe(true)
  const { service } = registrationState
  assert(service)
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
  const screenshot = async (name: string, widths: readonly number[] = [1280, 390], failure = false) => {
    const previous = page.viewportSize()?.width ?? 1280
    for (const width of widths) {
      await resize(width)
      await page.screenshot({
        path: path.join(evidence, name + "-" + width + ".png"),
        animations: "disabled",
        ...(failure && { mask: [page.locator("input, textarea, [contenteditable=true]")], maskColor: "#000000" }),
      })
    }
    await resize(previous)
  }
  captureFailure = () => screenshot("failed-" + (checks.length + 1), [1280, 390], true)
  const check = async (name: string, action: () => Promise<void>) => {
    const previous = stage
    stage = name
    console.log("CHECK " + name)
    await action()
    checks.push(name)
    console.log("PASS " + name)
    stage = previous
  }
  stage = "scenario " + scenario
  const implementation = scenarios[scenario]
  assert(implementation, "Unknown scenario")
  await implementation({
    page, resize, screenshot, check, api, rpc, loginom, credentials, packagePath, modelName, modelServers, mode, discoveries, policyProbes,
    phase: (name) => { stage = name },
    modelRequests: (prompt: string) => modelBodies.filter((body) => gateMessageContents(body, "user").includes(prompt)),
    setFault: (value) => { fault = value },
  })
  if (coverage === "attachment-selection") assert.equal(modelBodies.length, 0)
  else assert(modelBodies.length > 0, "Desktop never reached " + modelID)
  completed = true
  console.log("PASS " + scenario + " / " + mode + " / " + coverage)
} catch {
  // Playwright failures can contain raw form values in call logs and accessibility snapshots.
  failedStage = stage
  console.error("FAIL " + stage)
  process.exitCode = 1
  await captureFailure?.().catch(() => undefined)
} finally {
  if (app && app.exitCode === null) {
    if (closeDesktop) await Promise.race([closeDesktop().catch(() => undefined), sleep(2000, undefined, { ref: false })])
    else app.kill()
    await Promise.race([app.exited, sleep(10_000, undefined, { ref: false })])
    if (app.exitCode === null) {
      app.kill("SIGKILL")
      await app.exited
    }
  }
  await model.stop(true)
  await loginom.close()
  await writeFile(path.join(evidence, "result.json"), JSON.stringify({
    scenario, mode, completed, checks, failedStage, coverage,
    uid: process.getuid?.(), model: modelID, modelRequests: modelBodies.length, policyProbes,
    loginomRequests: loginom.requests.length, exitCode: process.exitCode ?? 0,
  }, null, 2) + "\n")
}
