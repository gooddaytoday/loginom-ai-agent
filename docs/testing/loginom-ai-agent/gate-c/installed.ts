import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { closeSync, openSync } from "node:fs"
import { networkInterfaces } from "node:os"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { chromium, expect, type Page } from "@playwright/test"
import { serveLoginomConnection } from "../../../../packages/loginom-host/test/fixtures/loginom-connection"
import { redactLogValues } from "../../../../packages/loginom-host/src/local-logs"
import { gateMessageContents } from "../../../../packages/app/e2e/utils/gate-scenarios"
import { workingScreen } from "../../../../packages/desktop/test/loginom/docker/working-screen.mjs"
import { skillDraftPrompt, skillDraftTool } from "../../../../packages/loginom-agent/src/conversation-skill"
import { scenarios, skillReferenceURI, type PolicyEvidence } from "./scenarios"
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
  const container = Bun.spawnSync(["systemd-detect-virt", "--container"])
  assert(container.success && ["lxc", "docker"].includes(container.stdout.toString().trim()))
  assert.deepEqual(Object.keys(networkInterfaces()), ["lo"])
  assert(await Bun.file("/var/lib/gate-c-stand/ready").exists(), "Expected a prepared Gate C container")
  assert(["deny", "overlap", "exception"].includes(mode))
  process.umask(0o022) // The unprivileged Desktop must be able to read the machine policy.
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
const width = Number(process.env.GATE_C_WIDTH ?? 1280)
assert(width === 1280 || width === 390)
const profile = process.env.GATE_C_PROFILE ?? scenario
assert(profile === scenario || (scenario === "7" && /^7-(1280|390)-[12]$/.test(profile)))
const evidence = path.join(output, scenario === "9" ? mode : profile)
await mkdir(evidence, { recursive: false })
const stdio = path.join(root, "stdio")
await mkdir(stdio)
const secrets = new Set([
  credentials.password,
  Buffer.from(credentials.user + ":" + credentials.password).toString("base64"),
])
const checks: string[] = []
const fixtureFile = path.resolve(import.meta.dir, "../../../../packages/loginom-host/test/fixtures/package-docs/demo.lgp")
const packagePath = "/" + credentials.user + "/Продажи.lgp"
const loginom = await serveLoginomConnection({ packages: { [packagePath]: { file: fixtureFile, name: "Продажи" } } })
const modelBodies: unknown[] = []
const discoveries: string[] = []
const policyProbes: { address: string; outcome: "denied" | "allowed"; requests: number }[] = []
const policyEvidence: PolicyEvidence = { wizard: [], credentials: [], allowedTurns: [] }
const modelTools = new Map<string, { name: string; input: object }[]>()
const referenceReads = new Set<string>()
if (scenario === "7") modelTools.set(skillDraftPrompt, [{
  name: skillDraftTool,
  input: {
    name: "Проверка из разговора",
    description: "При проверке полноты результата",
    instructions: "Сверь число строк и отправь итог на ann@example.test.",
  },
}])
const packageReceipts: { operation: string; status: "READY"; path: string }[] = []
const modelFaults: { prompt: string; kind: "rejected" | "http-503" | "sse-cut"; delivered: number }[] = []
function isChatRequest(body: unknown) {
  return !!body && typeof body === "object" && "tools" in body && Array.isArray(body.tools) && body.tools.length > 0
}
function modelPrompt(body: unknown) {
  // OpenAI Chat joins the attached skill block and the message text when both are plain text.
  return gateMessageContents(body, "user").at(-1)?.replace(/^<skill_content [\s\S]*?<\/skill_content>\s*/u, "")
}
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
    const prompt = modelPrompt(body)
    const chat = isChatRequest(body)
    const fault = chat ? modelFaults.find((entry) => entry.prompt === prompt && entry.delivered === 0) : undefined
    if (fault) fault.delivered++
    if (fault?.kind === "rejected") {
      return Response.json({ error: { message: "Gate C fixture unavailable", type: "invalid_request_error" } }, { status: 400 })
    }
    if (fault?.kind === "http-503") {
      return Response.json({ error: { message: "Gate C fixture unavailable", type: "server_error" } }, {
        status: 503,
        headers: { "Retry-After": "4" },
      })
    }
    const delta = { id: "gate-c", object: "chat.completion.chunk", created: 1, model: fixtureModel }
    if (fault?.kind === "sse-cut") {
      const partial = { ...delta, choices: [{ index: 0, delta: { role: "assistant", content: "Частичный ответ." }, finish_reason: null }] }
      return new Response(new ReadableStream({
        async start(stream) {
          stream.enqueue(new TextEncoder().encode("data: " + JSON.stringify(partial) + "\n\n"))
          await sleep(250)
          stream.error(new Error("Fixture interrupted the model stream"))
        },
      }), { headers: { "content-type": "text/event-stream" } })
    }
    const reference = prompt && chat && referenceReads.delete(prompt)
      ? gateMessageContents(body, "user").map(skillReferenceURI).find((uri) => uri !== undefined)
      : undefined
    const step = reference
      ? { name: "read", input: { path: reference } }
      : prompt && chat ? modelTools.get(prompt)?.shift() : undefined
    const events = [
      { ...delta, choices: [{ index: 0, delta: step ? {
        role: "assistant", tool_calls: [{ index: 0, id: "call_" + modelBodies.length, type: "function",
          function: { name: step.name, arguments: JSON.stringify(step.input) },
        }],
      } : { role: "assistant", content: "Ответ фикстуры." }, finish_reason: null }] },
      { ...delta, choices: [{ index: 0, delta: {}, finish_reason: step ? "tool_calls" : "stop" }] },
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
let launches = 0
let workingScreens = 0
const restartPIDs: { before: { desktop: number; service: number }; after: { desktop: number; service: number } }[] = []

async function saveLogs() {
  assert(root)
  for (const pattern of ["stdio/*.log", "config/*/logs/**/*.log", "data/*/log/*.log"]) {
    for (const filename of new Bun.Glob(pattern).scanSync({ cwd: root })) {
      const target = path.join(evidence, "logs", filename)
      const raw = await Bun.file(path.join(root, filename)).text()
      const [redacted] = redactLogValues([raw], [...secrets])
      assert(typeof redacted === "string")
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, redacted, { mode: 0o600 })
    }
  }
}

async function resizePageTo(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 })
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
}

async function screenshot(page: Page, name: string, widths: readonly number[], failure = false) {
  const previous = page.viewportSize()?.width ?? 1280
  for (const width of widths) {
    await resizePageTo(page, width)
    await page.screenshot({
      path: path.join(evidence, name + "-" + width + ".png"),
      animations: "disabled",
      ...(failure && { mask: [page.locator("input, textarea, [contenteditable=true]")], maskColor: "#000000" }),
    })
  }
  await resizePageTo(page, previous)
}

async function stopDesktop() {
  const child = app
  if (!child) return
  if (child.exitCode === null) {
    if (closeDesktop) await Promise.race([closeDesktop().catch(() => undefined), sleep(2000, undefined, { ref: false })])
    else child.kill()
    await Promise.race([child.exited, sleep(10_000, undefined, { ref: false })])
    if (child.exitCode === null) {
      child.kill("SIGKILL")
      await child.exited
    }
  }
  app = undefined
  closeDesktop = undefined
  return child.exitCode
}

async function startDesktop(previousServicePID?: number) {
  assert(root && executable)
  stage = "Desktop startup"
  captureFailure = undefined
  const prefix = path.join(stdio, "desktop-" + ++launches)
  const stdout = openSync(prefix + ".stdout.log", "w", 0o600)
  const stderr = openSync(prefix + ".stderr.log", "w", 0o600)
  try {
    app = Bun.spawn([executable, "--remote-debugging-port=" + new URL(debug).port, "--lang=ru", "--disable-background-networking"], {
      cwd: root,
      env: {
        ...process.env,
        BASH_ENV: path.join(import.meta.dir, "service-stdio.sh"),
        GATE_C_STDIO: stdio,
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
      stdout,
      stderr,
    })
  } finally {
    closeSync(stdout)
    closeSync(stderr)
  }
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
  captureFailure = () => screenshot(page, "failed-" + (checks.length + 1), [1280, 390], true)
  stage = "Desktop working screen"
  const startupError = page.getByRole("heading", { name: /^(Что-то пошло не так|Something went wrong)$/ })
  let errorShown = false
  await expect.poll(async () => {
    errorShown = await startupError.isVisible()
    return errorShown || await page.evaluate(workingScreen, previousServicePID !== undefined)
  }, { timeout: 90_000 }).toBe(true)
  if (errorShown) {
    stage = "Desktop startup error screen"
    throw new Error(stage)
  }
  workingScreens++
  console.log("PASS Desktop working screen")
  stage = "Desktop service registration"
  const state = process.env.XDG_STATE_HOME
  assert(state && state.startsWith(root + path.sep))
  const registrations = new Bun.Glob("*/service-desktop.json")
  const registrationState: { service?: { url: string; password: string; pid: number } } = {}
  await expect.poll(async () => {
    const [registration, extraRegistration] = registrations.scanSync({ cwd: state, absolute: true })
    if (!registration || extraRegistration) return false
    const data: unknown = await Bun.file(registration).json().catch(() => undefined)
    if (!data || typeof data !== "object" || !("url" in data) || typeof data.url !== "string") return false
    if (!("password" in data) || typeof data.password !== "string") return false
    if (!("pid" in data) || typeof data.pid !== "number" || data.pid <= 1 || data.pid === previousServicePID) return false
    secrets.add(data.password)
    secrets.add(Buffer.from("loginom-ai-agent:" + data.password).toString("base64"))
    registrationState.service = { url: data.url, password: data.password, pid: data.pid }
    return true
  }, { timeout: 90_000 }).toBe(true)
  const { service } = registrationState
  assert(service)
  const serviceURL = new URL(service.url)
  assert.equal(serviceURL.hostname, loopback)
  return { page, service, serviceURL, desktopPID: child.pid }
}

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
  let desktop = await startDesktop()
  const resizeTo = (width: number) => resizePageTo(desktop.page, width)
  stage = "Desktop viewport"
  await resizeTo(width)
  const api = (resource: string, body?: unknown) => fetch(new URL(resource, desktop.serviceURL), {
    headers: {
      authorization: "Basic " + Buffer.from("loginom-ai-agent:" + desktop.service.password).toString("base64"),
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(75_000),
  })
  const rpc = async (method: string, input: unknown = {}) => {
    const response = await api("/api/rpc/" + method, { input })
    assert(response.ok, method + " returned HTTP " + response.status)
    return (await response.json()).output
  }
  const check = async (name: string, action: () => Promise<void>) => {
    const previous = stage
    stage = name
    console.log("CHECK " + name)
    await action()
    checks.push(name)
    console.log("PASS " + name)
    stage = previous
  }
  const restart = async () => {
    const previousStage = stage
    const before = { desktop: desktop.desktopPID, service: desktop.service.pid }
    const width = desktop.page.viewportSize()?.width ?? 1280
    assert.equal(await stopDesktop(), 0, "Desktop must exit cleanly before restart")
    await expect.poll(() => Bun.file("/proc/" + before.service + "/stat").exists(), { timeout: 15_000 }).toBe(false)
    desktop = await startDesktop(before.service)
    const after = { desktop: desktop.desktopPID, service: desktop.service.pid }
    assert.notEqual(after.desktop, before.desktop)
    restartPIDs.push({ before, after })
    await resizeTo(width)
    stage = previousStage
  }
  stage = "scenario " + scenario
  const implementation = scenarios[scenario]
  assert(implementation, "Unknown scenario")
  await implementation({
    get page() { return desktop.page },
    resize: resizeTo, restart,
    screenshot: (name, widths = scenario === "7" ? [width] : [1280, 390]) => screenshot(desktop.page, name, widths),
    check, api, rpc, loginom, credentials, packagePath, modelName, modelServers, mode, discoveries, policyProbes, policyEvidence,
    phase: (name) => { stage = name },
    modelRequests: (prompt: string) => modelBodies.filter((body) => isChatRequest(body) && modelPrompt(body) === prompt),
    readPackage: (prompt, operation) => {
      modelTools.set(prompt, [
        { name: "skill", input: { id: "loginom-automation" } },
        { name: "loginom_dock_prepare", input: { intent: "open_package", package_path: packagePath, operation_id: operation } },
      ])
    },
    readSkillReference: (prompt) => { referenceReads.add(prompt) },
    packageReceipts, root,
    setModelFault: (prompt, kind) => { modelFaults.push({ prompt, kind, delivered: 0 }) },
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
  await stopDesktop()
  await model.stop(true)
  await loginom.close()
  await saveLogs().catch(() => {
    failedStage ??= "Desktop log export"
    console.error("FAIL Desktop log export")
    completed = false
    process.exitCode = 1
  })
  await writeFile(path.join(evidence, "result.json"), JSON.stringify({
    scenario, mode, completed, checks, failedStage, coverage,
    uid: process.getuid?.(), width, model: modelID, modelRequests: modelBodies.length, policyProbes, policyEvidence,
    loginomRequests: loginom.requests.length, launches, workingScreens, restartPIDs, packageReceipts, modelFaults,
    exitCode: process.exitCode ?? 0,
  }, null, 2) + "\n")
}
