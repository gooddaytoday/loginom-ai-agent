import assert from "node:assert/strict"
import { createServer } from "node:net"
import { once } from "node:events"
import { mkdir, mkdtemp, readdir, readFile, readlink, rm, writeFile } from "node:fs/promises"
import { dirname, isAbsolute, join } from "node:path"
import { _electron, expect } from "../../packages/app/node_modules/@playwright/test/index.mjs"
import { oracleProvider } from "../../packages/loginom-host/script/oracle-provider.ts"
import { serveLoginomConnection } from "../../packages/loginom-host/test/fixtures/loginom-connection.ts"

const [executablePath, evidence, ...requested] = process.argv.slice(2)
const methods = ["ui02", "con01-ready", "con02-files-503", "con03", "con04", "con07", "start", "before-activate", "lost-runtime", "release-control"]
assert(executablePath && isAbsolute(executablePath) && evidence && isAbsolute(evidence))
assert(requested.length && requested.every((name) => methods.includes(name)), `Select cases: ${methods.join(", ")}`)
await mkdir(evidence, { recursive: true })
const packagePath = "/first-user/scenario.lgp"
const operationId = "con07-copy-with-lost-reply"
const provider = oracleProvider({ directory: evidence, apiKey: "fixture-key" })
const model = { providerID: "test", id: "test-model" }
const modelURL = new URL(provider.config.provider.test.options.baseURL)
assert.equal(modelURL.hostname, "127.0.0.1")

let application, page, form
let profile, workspace, temporary, root, backend, statusPath
let currentCase, currentStep, fixture, expectedPassword
const registrations = new Bun.Glob("*/service-desktop.json")

async function launch() {
  const dirs = Object.fromEntries(["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]
    .map((key) => [key, join(profile, key)]))
  await Promise.all(Object.values(dirs).map((path) => mkdir(path, { recursive: true })))
  application = await _electron.launch({ executablePath, cwd: workspace, timeout: 60_000, chromiumSandbox: true,
    args: ["--lang=en-US", "--disable-background-networking"],
    env: { ...process.env, ...dirs, TMPDIR: temporary,
      LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "1",
      LOGINOM_AI_AGENT_DISABLE_FREE_MODELS: "1",
      LOGINOM_AI_AGENT_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: "1",
      ...(currentCase === "release-control" && { LOGINOM_AI_AGENT_CON08_TEST_BUILD: "1" }),
      LOGINOM_AI_AGENT_CONFIG_CONTENT: JSON.stringify({ ...provider.config, model: "test/test-model",
        enabled_providers: ["test"], permission: { "*": "allow" } }),
    },
  })
  assert(!application.process().spawnargs.includes("--no-sandbox"), "Electron must run with its sandbox")
  page = await application.firstWindow({ timeout: 60_000 })
  statusPath = undefined
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname === "/api/rpc/loginom.connection/status" && url.hostname === "127.0.0.1")
      statusPath = url.pathname + url.search
  })
  await poll(async () => {
    backend = await registration()
    if (!backend) return false
    return await call("/api/info").then((info) => info.pid === backend.pid, () => false)
  }, true)
  page.setDefaultTimeout(30_000)
}

async function settings() {
  await expect(page.getByRole("button", { name: /^(Home|Главная)$/ })).toBeVisible({ timeout: 90_000 })
  await page.locator("#vertical-tabs-sidebar").getByRole("button", { name: /^(Settings|Настройки)$/ }).click()
  const tab = page.getByRole("tab", { name: "Loginom", exact: true })
  await tab.click()
  await readForm()
}

async function readForm() {
  form = page.getByRole("tabpanel", { name: "Loginom", exact: true })
  await expect(field("Address", "Адрес")).toBeEditable({ timeout: 90_000 })
  await poll(() => Boolean(statusPath), true, 30_000, "No Loginom status RPC from the form")
}

function field(en, ru) { return form.getByRole("textbox", { name: new RegExp(`^(${en}|${ru})$`) }) }
function button(en, ru) { return form.getByRole("button", { name: new RegExp(`^(${en}|${ru})$`) }) }
async function registration() {
  const files = registrations.scanSync({ cwd: join(profile, "XDG_STATE_HOME"), absolute: true })
  const [file, extra] = files
  assert(!extra, "Expected one Desktop service registration in the isolated profile")
  if (!file) return undefined
  const service = await Bun.file(file).json()
  assert.equal(new URL(service.url).hostname, "127.0.0.1")
  return service
}
async function connection() {
  const { output } = await call(statusPath, { input: {} })
  return output.value ?? output
}
function active() { return readFile(join(root, "connection/connection.json"), "utf8").then(JSON.parse) }
async function poll(callback, expected, timeout = 120_000, message) {
  await expect.poll(callback, { message, timeout, intervals: [300, 600, 1000] }).toEqual(expected)
}

async function within(promise, message, timeout = 120_000) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error(message)), timeout) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

function oracleCall(name, args) {
  return within(provider.request("call", { name, arguments: args }), `No oracle reply for ${name}`)
}

async function screenshot(label, checkViewport) {
  for (const [width, height] of [[1280, 800], [390, 844]]) {
    await page.setViewportSize({ width, height })
    await checkViewport?.(width)
    await page.screenshot({ path: join(evidence, `${label}-${width}.png`) })
  }
  await page.setViewportSize({ width: 1280, height: 800 })
}

async function setCandidate(username, url = fixture.url, password = "fixture-password") {
  await field("Address", "Адрес").fill(url)
  await field("Username", "Пользователь").fill(username)
  const noPassword = form.getByText(/^(No password required|Пароль не нужен)$/)
  if (!(await form.locator('input[type="password"]').isEditable())) await noPassword.click()
  await form.locator('input[type="password"]').fill(password)
}

async function initialize(name) {
  await launch()
  if (name === "ui02") {
    const trigger = await catalogIndicator("before-save")
    await trigger.click()
    await expect(page.getByRole("button", { name: /^(Connect|Подключить)$/ })).toBeVisible()
    await screenshot("ui02-public-stand-action")
    await page.keyboard.press("Escape")
  }
  await settings()
  await setCandidate("first-user")
  if (name === "con01-ready" || name === "con02-files-503") await validated()
  await button("Save", "Сохранить").click()
  await poll(async () => (await connection()).state, "ready")
  const files = await readdir(join(profile, "XDG_DATA_HOME"), { recursive: true })
  const pointers = files.filter((file) => file.endsWith("/loginom/connection/connection.json"))
  assert.equal(pointers.length, 1, "Expected one service connection store in the isolated profile")
  root = dirname(dirname(join(profile, "XDG_DATA_HOME", pointers[0])))
  assert.equal((await active()).generation, 1)
}

async function restart() {
  const priorPid = backend.pid
  await closeApplication()
  await poll(() => Bun.file(`/proc/${priorPid}/status`).exists(), false, 35_000, "Previous backend is still running")
  await launch()
  assert.notEqual(backend.pid, priorPid, "Expected a new backend process after restart")
  await settings()
  await poll(async () => (await connection()).state, "ready")
}

async function closeApplication() {
  if (!application) return
  const instance = application
  instance.on("window", (dialog) => {
    void dialog.locator('button[value="quitUnchecked"]').click({ timeout: 15_000 }).catch(() => {})
  })
  try {
    await within(instance.close(), "Desktop did not quit after the installed confirmation")
  } catch (error) {
    instance.process().kill("SIGKILL")
    throw error
  } finally {
    application = undefined
  }
}

async function call(path, body) {
  const response = await fetch(new URL(path, backend.url), {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", "x-opencode-directory": encodeURIComponent(workspace),
      authorization: `Basic ${Buffer.from(`loginom-ai-agent:${backend.password}`).toString("base64")}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20_000),
  })
  if (!response.ok) throw Error(`Backend returned ${response.status} for ${path}: ${(await response.text()).slice(0, 400)}`)
  return response.status === 204 ? undefined : await response.json()
}

function backToApp() {
  return page.getByRole("button", { name: /^(Back to app|Назад в приложение)$/ }).click()
}

async function catalogIndicator(stage) {
  const catalog = /^(Catalog|Каталог)$/
  const heading = page.getByRole("heading", { name: catalog })
  if (!(await heading.isVisible())) {
    await page.getByRole("navigation").getByRole("button", { name: catalog }).click()
    await expect(heading).toBeVisible()
  }
  await expect(page.locator('[data-component="composer-editor"]:visible')).toHaveCount(0)
  const trigger = page.getByRole("button", { name: /^(Loginom connection|Подключение Loginom)$/ })
  await expect(trigger).toBeVisible()
  await screenshot(`ui02-catalog-indicator-${stage}`, async (width) => {
    const box = await trigger.boundingBox()
    assert(box && box.x >= width / 2 && box.y < 150, "Expected the Loginom indicator at the top right of the catalog")
  })
  return trigger
}

async function indicatorSettings(stage) {
  const trigger = await catalogIndicator(stage)
  await trigger.click()
  await page.getByRole("button", { name: /^(Connection settings|Настройки подключения)$/ }).click()
  await readForm()
}

async function ui02() {
  const savedForm = async () => {
    await expect(field("Address", "Адрес")).toHaveValue(fixture.url)
    await expect(field("Username", "Пользователь")).toHaveValue("first-user")
    await expect(form.locator('input[type="password"]')).toHaveValue("")
    assert.equal((await connection()).hasPassword, true)
  }
  await savedForm()
  await backToApp()
  await indicatorSettings("after-save")
  await savedForm()
  await restart()
  await savedForm()
  await screenshot("ui02-settings-after-restart")
  await backToApp()
  await indicatorSettings("after-restart")
  await savedForm()
  await screenshot("ui02-indicator-form-after-restart")
  console.log("UI-02 evidence: default indicator offers public stand Connect; 2/2 entrances for the saved fixture before and after cold restart")
}

async function validated() {
  const count = fixture.logins.length
  await button("Check", "Проверить").click()
  await expect(form.getByText(/Checked, not yet saved|Проверено, ещё не сохранено/i)).toBeVisible({ timeout: 120_000 })
  assert.equal(fixture.logins.length, count + 1, "Expected a successful Loginom sign-in on Check")
}

async function con01() {
  await restart()
  assert.equal((await active()).generation, 1)
  await expect(field("Username", "Пользователь")).toHaveValue("first-user")
  await validated()
  const phases = new Set()
  const files = await readdir(profile, { recursive: true })
  for (const file of files.filter((entry) => /\.(?:jsonl|log)$/.test(entry))) {
    const data = await readFile(join(profile, file), "utf8")
    for (const line of data.split("\n")) {
      const match = /(?:["']phase["']\s*[:=]\s*["']?|phase=)(help\.load|login\.submit|login\.identity)\b/.exec(line)
      if (match && /\bready\b/.test(line)) phases.add(match[1])
    }
  }
  assert.deepEqual([...phases].sort(), ["help.load", "login.identity", "login.submit"])
  await screenshot("con01-ready")
  console.log("CON-01 evidence: 2/2 checks, generation=1, ready phases:", [...phases].sort().join(", "))
}

async function con02(requestStart) {
  const routes = fixture.requests.slice(requestStart).map(({ method, path }) => method + " " + path)
  const expected = ["GET /app/", "POST /login", "GET /live", "POST /logout"]
  assert.deepEqual([...new Set(routes)], expected)
  assert.equal((await active()).generation, 1)
  assert.equal((await connection()).generation, 1)
  await screenshot("con02-files-503")
  console.log("CON-02 evidence: files=503, requests=" + routes.join(", ") + ", generation=1")
}

async function con04() {
  const password = () => form.locator('input[type="password"]')
  await restart()
  await expect(password()).toHaveValue("")
  await validated()
  const [saved] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === "/api/rpc/loginom.connection/save" &&
      response.request().method() === "POST"),
    button("Save", "Сохранить").click(),
  ])
  const { output } = await saved.json()
  assert.equal(output.ok, true, "Saving with the existing password must succeed")
  await restart()
  await expect(password()).toHaveValue("")
  await validated()
  expectedPassword = "fixture-replacement"
  await password().fill(expectedPassword)
  const prior = (await active()).generation
  await button("Save", "Сохранить").click()
  await poll(async () => (await connection()).generation, prior + 1)
  await restart()
  await expect(password()).toHaveValue("")
  await validated()
  await screenshot("con04-replacement")
  expectedPassword = ""
  const noPassword = /^(No password required|Пароль не нужен)$/
  await form.getByText(noPassword).click()
  await expect(form.getByRole("checkbox", { name: noPassword })).toBeChecked()
  await button("Save", "Сохранить").click()
  await poll(async () => (await connection()).generation, prior + 2)
  await restart()
  await expect(password()).toBeDisabled()
  await validated()
  await screenshot("con04-no-password")
  console.log("CON-04 evidence: 4/4 sign-ins verified after cold starts")
}

async function con03() {
  await setCandidate("second-user")
  const requestCount = fixture.requests.length
  await writeFile(join(root, "con03-help-auth"), "")
  await checkError(/knowledge service rejected its access key|Сервис знаний отклонил ключ доступа/i, "con03-help")
  assert.equal(fixture.requests.slice(requestCount).filter(({ method, path }) => method === "POST" && path === "/login").length, 0)
  const offline = createServer().listen(0, "127.0.0.1")
  await once(offline, "listening")
  const { port } = offline.address()
  await new Promise((resolve) => offline.close(resolve))
  await setCandidate("second-user", `http://127.0.0.1:${port}/app/`)
  await checkError(/sign-in page is unavailable|Страница входа Loginom недоступна/i, "con03-network")
  await setCandidate("second-user", fixture.url, "incorrect-fixture-password")
  await checkError(/rejected the sign-in|отклонил вход/i, "con03-signin")
  await setCandidate("first-user")
  await button("Check", "Проверить").click()
  await expect(form.getByText(/Checked, not yet saved|Проверено, ещё не сохранено/i)).toBeVisible({ timeout: 120_000 })
  assert.equal((await active()).generation, 1)
  console.log("CON-03 evidence: three distinct errors, generation=1, original settings revalidated")

  async function checkError(message, label) {
    await button("Check", "Проверить").click()
    await expect(form.getByText(message).first()).toBeVisible({ timeout: 120_000 })
    assert.equal((await active()).generation, 1)
    assert.equal((await connection()).generation, 1)
    await screenshot(label)
  }
}

async function con08(name) {
  await setCandidate("second-user")
  await button("Check", "Проверить").click()
  await expect(form.getByText(/Checked, not yet saved|Проверено, ещё не сохранено/i)).toBeVisible({ timeout: 120_000 })
  if (name === "lost-runtime") {
    const old = join(root, "knowledge/1")
    const pids = (await readdir("/proc")).filter((entry) => /^\d+$/.test(entry))
    const matches = (await Promise.all(pids.map(async (pid) => {
      if (await readlink(`/proc/${pid}/cwd`).catch(() => undefined) !== old) return
      if (!(await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")).includes("/knowledge-entry.mjs\0")) return
      return pid
    }))).filter(Boolean)
    assert.equal(matches.length, 1, "Expected one old generation's knowledge Runtime")
    process.kill(Number(matches[0]), "SIGKILL")
    await poll(async () => readlink(`/proc/${matches[0]}/cwd`).catch(() => null), null)
  }
  await writeFile(join(root, "con08-fault"), name === "before-activate" ? name : "start")
  await button("Save", "Сохранить").click()
  await poll(async () => Boolean((await connection()).pendingNotice), true)
  const failed = await connection()
  assert.equal(failed.failed, true)
  if (name === "before-activate") assert.equal(failed.pendingOutcome, "pendingWriteFailed")
  assert.equal((await active()).generation, 1)
  assert.equal(await Bun.file(join(root, "con08-fault")).exists(), false)
  const state = failed.state
  assert.equal((await call("/api/info")).pid, backend.pid)
  assert.equal((await registration()).id, backend.id)
  await expect(button("Got it", "Понятно")).toBeVisible()
  await screenshot(`con08-${name}`)
  await restart()
  assert.equal((await active()).generation, 1)
  await setCandidate("second-user")
  await button("Save", "Сохранить").click()
  await poll(async () => (await connection()).generation, name === "before-activate" ? 3 : 2)
  assert.equal((await active()).username, "second-user")
  assert.equal(state, name === "lost-runtime" ? "recoverable-error" : "ready")
  console.log(`CON-08 ${name} evidence: before=1, after restart=1, retry=${(await active()).generation}, old state=${state}, same backend before restart`)
}

async function con07() {
  const { data: session } = await call("/api/session", { title: "CON-07 · interrupted copy", agent: "build", model,
    location: { directory: workspace } })
  const prompt = `Open ${packagePath} as a copy for editing. Do not retry.`
  await showConversation()
  const skill = oracleCall("skill", { id: "loginom-automation" })
  void skill.catch(() => {})
  await call(`/api/session/${session.id}/prompt`, { text: prompt })
  await skill
  fixture.disconnectNextMove()
  const result = await oracleCall("dock_prepare", {
    intent: "open_package", package_path: packagePath, copy_for_edit: true, operation_id: operationId,
  })
  provider.finish()
  assert.equal(fixture.moves.length, 1, JSON.stringify(result))
  assert.equal(fixture.moves[0].response, "dropped")
  assert.deepEqual(fixture.mutations, ["copy", "move"])
  const receipts = async () => Promise.all((await readdir(join(root, "write-outcomes")))
    .filter((name) => name.endsWith(".json")).map((name) => readFile(join(root, "write-outcomes", name), "utf8").then(JSON.parse)))
  const receipt = (await receipts()).find((value) => value.receipt.operationID === operationId)
  assert.equal(receipt?.status, "unknown")
  await showResult()
  await screenshot("con07-history")
  await settings()
  await setCandidate("second-user")
  await button("Save", "Сохранить").click()
  await poll(async () => (await connection()).generation, 2)
  await restart()
  assert.equal((await active()).generation, 2)
  assert((await receipts()).some((value) => value.id === receipt.id && value.status === "unknown"))
  const { data: history } = await call(`/api/session/${session.id}/message`)
  const tool = history.flatMap((message) => message.type === "assistant" ? message.content : [])
    .find((part) => part.type === "tool" && part.name === "loginom_dock_prepare")
  assert.match(JSON.stringify(tool?.state ?? {}), /state_check_required/i)
  assert.deepEqual(fixture.mutations, ["copy", "move"], "The copy must not be reissued on a generation change or restart")
  await showConversation()
  await showResult()
  await screenshot("con07-after-restart")
  console.log("CON-07 evidence: copy=1 move=1, reply truncated, receipt=unknown before and after restart, generation=2")

  async function showConversation() {
    await page.getByRole("button", { name: /^(Back to app|Назад в приложение)$/ }).click()
    await page.evaluate((route) => {
      localStorage.setItem(`opencode.desktop.window.${window.electron.windowID}.last-active-url`, route)
    }, `/server/${Buffer.from("sidecar").toString("base64url")}/session/${session.id}`)
    await page.reload()
    await expect(page.getByRole("button", { name: /^(Home|Главная)$/ })).toBeVisible({ timeout: 90_000 })
  }

  async function showResult() {
    await expect(page.getByText("CLI oracle completed", { exact: true }).first()).toBeVisible()
    await page.getByRole("button", { name: /^(Detailed|Подробно)$/ }).click()
    const group = page.locator('[data-component="collapsed-tool-group"] > [data-component="collapsible"] > [data-slot="collapsible-trigger"]').first()
    if (await group.isVisible() && await group.getAttribute("aria-expanded") !== "true") await group.click()
    await expect(page.getByText(/^state_check_required$/i)).toBeVisible()
  }
}

try {
  const probe = await fetch(new URL("/v1/chat/completions", modelURL), {
    method: "POST",
    body: JSON.stringify({ messages: [{ role: "user", content: "Generate a title for this conversation" }] }),
    signal: AbortSignal.timeout(10_000),
  })
  assert.match(await probe.text(), /CLI acceptance/)
  console.log("Model preflight: test/test-model on 127.0.0.1 replied")
  for (const name of requested) {
    currentCase = name
    page = undefined
    profile = join(evidence, name)
    workspace = join(profile, "workspace")
    try {
      currentStep = "create isolated profile"
      await mkdir(profile)
      await mkdir(workspace)
      // Chromium's SingletonSocket must fit a Unix socket path even under a long evidence path.
      temporary = await mkdtemp("/tmp/gatec-")
      expectedPassword = "fixture-password"
      fixture = await serveLoginomConnection({
        ...(name === "con04" && {
          acceptPassword: (username, password) => password === (username === "first-user" ? expectedPassword : "fixture-password"),
        }),
        ...(name === "con07" && { packages: {
          [packagePath]: {
            file: join(import.meta.dirname, "../../packages/loginom-host/test/fixtures/package-docs/demo.lgp"),
            name: "scenario",
          },
        } }),
      })
      if (name === "con02-files-503") {
        currentStep = "file service 503 preflight"
        assert.equal((await fetch(new URL("/package-list?folder=/first-user", fixture.url))).status, 503)
      }
      const requestStart = fixture.requests.length
      currentStep = "initial settings save"
      await initialize(name)
      currentStep = name
      if (name === "ui02") await ui02()
      else if (name === "con01-ready") await con01()
      else if (name === "con02-files-503") await con02(requestStart)
      else if (name === "con03") await con03()
      else if (name === "con04") await con04()
      else if (name === "con07") await con07()
      else if (name === "release-control") {
        await writeFile(join(root, "con03-help-auth"), "")
        await writeFile(join(root, "con08-fault"), "start")
        await setCandidate("second-user")
        await button("Save", "Сохранить").click()
        await poll(async () => (await connection()).generation, 2)
        assert.equal(await Bun.file(join(root, "con03-help-auth")).exists(), true)
        assert.equal(await Bun.file(join(root, "con08-fault")).text(), "start")
        console.log("Release evidence: both markers untouched, generation=2")
      } else await con08(name)
      console.log(`${name}: PASS`)
    } catch (error) {
      console.error(`${name}: FAIL at ${currentStep}`, error)
      await screenshot(`${name}-failed`).catch(() => {})
      process.exitCode = 1
    } finally {
      await closeApplication().catch((error) => {
        console.error(`${name}: ${error.message}`)
        process.exitCode = 1
      })
      await fixture?.close()
      fixture = undefined
      if (temporary) {
        await rm(temporary, { recursive: true, force: true })
        temporary = undefined
      }
    }
  }
} finally {
  provider.stop()
}
