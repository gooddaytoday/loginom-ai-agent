import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import { tmpdir } from "node:os"
import { _electron, expect } from "@playwright/test"
import { oracleProvider } from "../../../../packages/loginom-host/script/oracle-provider.ts"
import {
  archiveInventory, dependentName, digest, editLabel, filterID, makeFixture, nativeProbe, originalName, referenceID, runtimeInspector,
} from "./replace-native.mjs"

const [executable, resourcesArgument, accountFile, account, evidence] = process.argv.slice(2)
assert(executable && resourcesArgument && accountFile && account && evidence, "Expected DESKTOP RESOURCES ACCOUNT_JSON ACCOUNT EVIDENCE")
assert([executable, resourcesArgument, accountFile, evidence].every(isAbsolute), "Use absolute local paths")
assert.match(account, /^lab-[0-9]{3,4}$/)
assert.notEqual(account, "lab-999", "Use a free test account past the first-login dialogs")
assert.notEqual(process.getuid(), 0, "Run as an unprivileged user")

const { loginom } = JSON.parse(await readFile(accountFile, "utf8"))
assert.equal(loginom.username, account, "Account file differs from the requested account")
assert.equal(new URL(loginom.url).origin, "https://app.loginom.ai", "Expected the live Loginom stand")
assert(typeof loginom.password === "string", "Specify a password or an empty string for passwordless login")

const resources = await realpath(resourcesArgument)
const browserPath = execFileSync(join(resources, "bin/node"), ["--input-type=module", "-e", `
  const root = process.argv[1]
  const { verifyResources } = await import(root + "/runtime/src/resources.mjs")
  process.stdout.write((await verifyResources(root)).browserPath)
`, resources], { encoding: "utf8" })
const { loginBrowser } = await import(join(resources, "runtime/src/connection-check.mjs"))
const { readStoredPackage } = await import(join(resources, "runtime/src/package-folder.mjs"))

process.umask(0o077)
await mkdir(evidence)
const root = await mkdtemp(join(tmpdir(), "gate-c-replace."))
const origin = new URL(loginom.url).origin
const identity = { origin, username: account }
const report = { status: "FAIL", account, steps: {} }
let step = "fixture"
let application, inspector
const wait = { timeout: 240_000 }
const provider = oracleProvider({ directory: root, apiKey: "fixture-key" })
const oracleBase = provider.config.provider.test.options.baseURL
assert.equal(new URL(oracleBase).hostname, "127.0.0.1")
const modelServer = gateModel(oracleBase)
const modelBase = `http://127.0.0.1:${modelServer.port}/v1`
const model = "test/test-model"

function gateModel(oracleBase) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 255,
    async fetch(request) {
      if (request.method !== "POST" || new URL(request.url).pathname !== "/v1/chat/completions") {
        return new Response(null, { status: 404 })
      }
      const payload = await request.text()
      const body = JSON.parse(payload)
      assert.equal(body.model, "test-model", "Unexpected model requested")
      if (body.tools?.length > 0) {
        return fetch(oracleBase + "/chat/completions", {
          method: "POST", headers: { "content-type": "application/json" }, body: payload, signal: request.signal,
        })
      }
      // Title and other requests without tools must leave the queued tool for the conversation.
      const chunk = (delta, reason) => `data: ${JSON.stringify({
        id: "gate-c", object: "chat.completion.chunk", model: body.model,
        choices: [{ index: 0, delta, finish_reason: reason }],
      })}\n\n`
      return new Response(chunk({ role: "assistant", content: "Gate C" }, null) +
        chunk({}, "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
    },
  })
}

function desktopEnvironment(profile) {
  return Object.fromEntries(["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR"]
    .map((key) => [key, join(profile, key)]))
}

async function setupFixture() {
  const local = await mkdtemp(join(root, "fixture-"))
  const fixture = await makeFixture(local, account)
  const dirs = desktopEnvironment(local)
  await Promise.all(Object.values(dirs).map((path) => mkdir(path)))
  // loginBrowser gets its Chromium environment from this process. Desktop
  // gets a different temporary profile below and starts only after logout.
  Object.assign(process.env, dirs)
  let loggedOut = false
  let before, links, dependent
  await loginBrowser({
    browserPath, profile: join(local, "browser"), headless: true,
    validationLogout: true, reportSessionLimit: true,
    candidate: { url: loginom.url, username: account, password: loginom.password, apiKey: loginom.api_key },
    onPhase: (phase) => { if (phase.phase === "login.logout" && phase.status === "ready") loggedOut = true },
    readAuthenticated: async (page, deadline) => {
      assert.equal(await page.evaluate(nativeProbe, {
        ...identity, path: fixture.folder, operation: "setup", files: fixture.files,
      }), true)
      const download = (path) => readStoredPackage(page, { ...identity, path, deadline, unsizedStream: true })
      before = Buffer.from(await download(fixture.original), "base64")
      dependent = Buffer.from(await download(fixture.dependent), "base64")
      links = await page.evaluate(nativeProbe, { ...identity, path: fixture.dependent, operation: "reference" })
      return {}
    },
  })
  assert(loggedOut && before && dependent, "Fixture files and logout must be confirmed")
  assert.equal(links?.length, 1, "The fixture must have one resolved native service link")
  const id = (value) => value?.replace(/[{}]/g, "").toLowerCase()
  assert.equal(id(links[0].source.node), filterID, "Service link source is not the city filter")
  assert.equal(id(links[0].target.node), referenceID, "Service link target is not the node-reference")
  for (const endpoint of [links[0].source, links[0].target]) assert.match(id(endpoint.port), /^[a-f0-9-]{36}$/)
  assert(before.equals(Buffer.from(fixture.files[originalName], "base64")),
    "Uploaded original differs from the prepared fixture")
  assert(dependent.equals(Buffer.from(fixture.files[dependentName], "base64")), "Uploaded dependent differs from the fixture")
  const inventory = await archiveInventory(resources, before)
  return { ...fixture, before, dependentBytes: dependent, links, inventory }
}

async function startDesktop() {
  const profile = await mkdtemp(join(root, "desktop-"))
  const dirs = desktopEnvironment(profile)
  await Promise.all(Object.values(dirs).map((path) => mkdir(path)))
  application = await _electron.launch({
    executablePath: executable, cwd: profile, chromiumSandbox: true, timeout: 60_000,
    args: ["--lang=ru", "--disable-background-networking"],
    env: { ...process.env, ...dirs, TMPDIR: root, LANGUAGE: "ru", LANG: "ru_RU.UTF-8",
      LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "1",
      LOGINOM_AI_AGENT_DISABLE_FREE_MODELS: "1",
      LOGINOM_AI_AGENT_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: "1",
      LOGINOM_AI_AGENT_CONFIG_PROJECT_DISABLE: "1",
      LOGINOM_AI_AGENT_CONFIG_CONTENT: JSON.stringify({
        model, small_model: model, enabled_providers: ["test"], permission: { "*": "allow" },
        providers: {
          test: { name: "Gate C", package: "@opencode/ai/providers/openai-compatible",
            settings: { baseURL: modelBase, apiKey: "fixture-key" },
            models: { "test-model": { name: "Gate C", type: "chat" } },
          },
        },
      }),
    },
  })
  const page = await application.firstWindow({ timeout: 60_000 })
  page.setDefaultTimeout(30_000)
  await page.setViewportSize({ width: 1280, height: 900 })
  const button = (name) => page.getByRole("button", { name, exact: true })
  await expect(button("Настройки").first()).toBeVisible({ timeout: 90_000 })
  await button("Настройки").first().click()
  const settings = page.getByTestId("settings-screen")
  await settings.getByRole("tab", { name: "Loginom", exact: true }).click()
  const form = settings.getByRole("tabpanel", { name: "Loginom", exact: true })
  await form.getByRole("textbox", { name: "Адрес", exact: true }).fill(loginom.url)
  await form.getByRole("textbox", { name: "Пользователь", exact: true }).fill(account)
  const noPassword = form.getByRole("checkbox", { name: "Пароль не нужен", exact: true })
  const passwordless = loginom.password === ""
  if ((await noPassword.isChecked()) !== passwordless) await noPassword.press("Space")
  if (!passwordless) await form.getByLabel("Пароль", { exact: true }).fill(loginom.password)
  await form.getByRole("button", { name: "Сохранить", exact: true }).click()
  await expect(form.getByText(`Подключён как ${account} · папка /${account}`, { exact: true })).toBeVisible(wait)
  await button("Назад в приложение").click()
  const card = page.getByRole("region", { name: "Изменения пакета", exact: true }).last()
  return { page, card, home: dirs.HOME }
}

async function closeDesktop() {
  inspector?.close()
  inspector = undefined
  if (!application) return
  const instance = application
  application = undefined
  // Guarded quit opens a new Electron window. This fresh profile owns only disposable packages.
  const confirmQuit = async (window) => {
    await window.getByRole("heading", { name: "Выйти из приложения?", exact: true }).waitFor({ timeout: 10_000 })
    await window.getByRole("button", { name: /^(Закрыть без сохранения|Выйти без проверки)$/ }).click({ timeout: 10_000 })
  }
  const onWindow = (window) => { void confirmQuit(window).catch(() => {}) }
  instance.on("window", onWindow)
  try {
    await Promise.all([
      instance.waitForEvent("close", { timeout: 90_000 }),
      instance.evaluate(({ app }) => app.quit()).catch(() => {}),
    ])
  } catch (error) {
    instance.process().kill("SIGTERM")
    throw error
  } finally {
    instance.off("window", onWindow)
  }
}

async function bounded(promise, ms, message) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(message)), ms)
    })])
  } finally {
    clearTimeout(timer)
  }
}

async function tool(name, args) {
  const reply = await bounded(provider.request("call", { name, arguments: args }), 240_000, "No receipt from " + name)
  const content = reply.result.content[0].text
  if (name === "skill") return
  return JSON.parse(content)
}

async function prepareVersion(desktop, fixture) {
  const { page, card } = desktop
  let copyPath
  const skill = tool("skill", { id: "loginom-automation" })
  void skill.catch(() => {})
  const editor = page.locator('[data-component="composer-editor"]:visible')
  await expect(editor).toBeEditable(wait)
  await expect(page.locator('[data-action="composer-model"]:visible')).toContainText("Gate C", wait)
  await editor.fill(`Открой ${fixture.original} как рабочую копию, добавь переменную GateC со значением 42 и сохрани правку в рабочую копию.`)
  await page.locator('[data-action="composer-submit"]:visible').click()
  await skill
  try {
    const prepared = await tool("dock_prepare", {
      intent: "open_package", package_path: fixture.original, copy_for_edit: true, operation_id: randomUUID(),
    })
    assert.equal(prepared.prepared, true, "Desktop could not prepare the working copy")
    const workspace = prepared.workspace
    copyPath = workspace.package_ref.path
    assert(copyPath?.startsWith(`/${account}/Копии агента/`) && copyPath !== fixture.original,
      "Native editor is not bound to a dedicated working copy")
    await tool("dock_action_describe", {
      action_keys: ["package.save_checkpoint"], node_types: ["variables.calculator"], modes: ["expression"],
    })
    const edit = randomUUID()
    let outcome = await tool("dock_node_apply", {
      operation_id: edit, contract_revision: "1.0.0", document_id: workspace.document_id,
      workflow_ref: { workflow_id: workspace.workflow_ref.workflow_id },
      target: { kind: "new", type: "variables.calculator", label: editLabel },
      mode: "expression", inputs: [], finish: "done", read: { ports: [] },
      parameters: { expressions: [{ target: { kind: "new" }, name: "GateC", label: "GateC", type: "integer", formula: "42" }] },
    })
    const deadline = Date.now() + 180_000
    while (outcome.state === "running" && Date.now() < deadline) {
      outcome = await tool("dock_node_wait", { operation_id: edit, timeout_ms: 10_000 })
    }
    assert.equal(outcome.status, "SUCCEEDED", `Desktop did not confirm the edit (${outcome.error?.code ?? outcome.status})`)
    const saved = await tool("dock_action_run", {
      operation_id: randomUUID(), action_key: "package.save_checkpoint",
      parameters: { path: copyPath, conflict_policy: "replace" },
    })
    assert.equal(saved.status, "SUCCEEDED", `The working copy was not checkpointed (${saved.error?.code ?? saved.status})`)
  } finally {
    provider.finish()
  }
  await expect(page.getByText("CLI oracle completed", { exact: true }).first()).toBeVisible(wait)
  await expect(card).toBeVisible(wait)
  await screenshot(page, "before-save" + (step.startsWith("dirty") ? "-dirty" : ""))
  const saved = await action(page, "save-version", () =>
    card.getByRole("button", { name: "Сохранить новой версией", exact: true }).click())
  if (step === "save-version") report.steps.save = { ...rpcEvidence(saved), recordID: saved.output?.recordID }
  assert.equal(saved.http, 200, outcomeMessage("Save version", saved))
  const version = saved.output?.path
  assertFixtureFile(fixture, version)
  assert.notEqual(version, fixture.original)
  assert.match(saved.output?.recordID ?? "", /^[a-f0-9]{64}$/, "Missing save-version receipt")
  await expect(card.getByRole("status").filter({ hasText: "Сохранено новой версией:" }), "Saved version status").toBeVisible(wait)
  inspector = await runtimeInspector({ home: desktop.home, resources, origin })
  return { version, copyPath }
}

function assertFixtureFile(fixture, path) {
  assert(typeof path === "string" && path.startsWith(fixture.folder + "/") &&
    /^[^/\\]+\.lgp$/.test(path.slice(fixture.folder.length + 1)), "Receipt path is outside this fixture")
}

async function screenshot(page, label) {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    assert.equal(await page.evaluate(() => innerWidth), width)
    await page.screenshot({ path: join(evidence, label + "-" + width + ".png"),
      animations: "disabled", mask: [page.locator("input, textarea, [contenteditable=true]")] })
  }
  await page.setViewportSize({ width: 1280, height: 900 })
}

async function action(page, method, click) {
  const [response] = await Promise.all([
    page.waitForResponse((response) =>
      new URL(response.url()).pathname === "/api/rpc/loginom.package-copy/" + method &&
      response.request().method() === "POST", wait),
    click(),
  ])
  const body = await response.json()
  return { http: response.status(), output: body.output, error: body.error?.type ? body.error : body }
}

const outcomeMessage = (title, response) => `${title} RPC returned HTTP ${response.http} (${response.error?.type ?? "no error code"})`
const rpcEvidence = (response) => ({ http: response.http, type: response.error?.type })
const native = (path, operation) => inspector.run({ ...identity, path, operation })
const bytes = (path) => inspector.bytes({ ...identity, path })

async function replace(desktop) {
  const { page, card } = desktop
  await card.getByRole("button", { name: "Заменить исходный…", exact: true }).click(wait)
  return action(page, "replace-original", () => page.getByRole("dialog", { name: "Заменить исходный пакет?" })
    .getByRole("button", { name: "Заменить", exact: true }).click())
}

function confirmEdit(before, edited) {
  assert.deepEqual(edited.modules.map((unit) => unit.id), before.modules.map((unit) => unit.id), "Module GUIDs changed")
  const newNodes = []
  for (const [index, unit] of edited.modules.entries()) {
    const previous = before.modules[index].nodes
    assert.deepEqual(unit.nodes.filter((node) => previous.some((old) => old.id === node.id)), previous, "Original node GUIDs changed")
    newNodes.push(...unit.nodes.filter((node) => !previous.some((old) => old.id === node.id)))
  }
  assert.deepEqual(newNodes.map((node) => node.label), [editLabel], "Expected exactly the one scripted edit")
}

async function checkLink(fixture) {
  const current = await native(fixture.dependent, "reference")
  assert.deepEqual(current, fixture.links, "Native service link changed")
  assert((await bytes(fixture.dependent)).equals(fixture.dependentBytes), "Dependent package bytes changed")
  return current
}

try {
  const preflight = await fetch(modelBase + "/chat/completions", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "test-model", messages: [{ role: "user", content: "Generate a title for this conversation" }] }),
    signal: AbortSignal.timeout(5000),
  })
  assert(preflight.ok && (await preflight.text()).includes("data: [DONE]"), "Loopback test model unavailable")

  const fixture = await setupFixture()
  report.steps.fixture = { folder: fixture.folder, sha256: digest(fixture.before), inventory: fixture.inventory,
    dependentSha256: digest(fixture.dependentBytes), links: fixture.links, loggedOut: true }

  step = "save-version"
  const desktop = await startDesktop()
  const { version, copyPath } = await prepareVersion(desktop, fixture)
  const versionBytes = await bytes(version)
  const versionGraph = await archiveInventory(resources, versionBytes)
  confirmEdit(fixture.inventory, versionGraph)
  assert((await bytes(fixture.original)).equals(fixture.before), "Original changed before replacement")
  Object.assign(report.steps.save, { version, copyPath, sha256: digest(versionBytes), inventory: versionGraph })

  step = "replace"
  const replacement = await replace(desktop)
  report.steps.replace = rpcEvidence(replacement)
  if (replacement.http !== 200) {
    await expect(desktop.card.getByRole("alert")).toBeVisible(wait)
    await screenshot(desktop.page, "replace-refused")
    throw Error(outcomeMessage("Replace original", replacement))
  }
  const backupPath = replacement.output?.backupPath
  assertFixtureFile(fixture, backupPath)
  assert(backupPath !== fixture.original && backupPath !== version)
  assert.equal(replacement.output.path, fixture.original)
  assert.match(replacement.output.recordID ?? "", /^[a-f0-9]{64}$/, "Missing replacement receipt")
  await expect(desktop.card.getByRole("status").filter({ hasText: "Исходный пакет заменён. Резервная копия:" })).toBeVisible(wait)
  await screenshot(desktop.page, "replaced")
  const after = await bytes(fixture.original)
  const backup = await bytes(backupPath)
  const inventory = await archiveInventory(resources, after)
  Object.assign(report.steps.replace, { recordID: replacement.output.recordID,
    sha256: digest(after), backupPath, backupSha256: digest(backup), inventory })
  assert(backup.equals(fixture.before), "Backup differs byte-for-byte from original")
  assert.equal(inventory.package, fixture.inventory.package, "Original package GUID changed")
  assert.deepEqual(inventory.modules, versionGraph.modules, "Replaced graph differs from saved editing version")
  assert(after.equals(versionBytes), "Original differs byte-for-byte from the saved editing version")
  report.steps.replace.links = await checkLink(fixture)
  report.steps.replace.writable = await native(fixture.original, "writable")
  await inspector.discard({ ...identity, path: fixture.original })
  const afterWritable = await bytes(fixture.original)
  report.steps.replace.afterWritableSha256 = digest(afterWritable)
  assert(afterWritable.equals(after), "Writable probe changed the persisted file")

  step = "restore"
  const restore = "Вернуть прежнюю версию"
  await desktop.card.getByRole("button", { name: restore, exact: true }).click(wait)
  const restored = await action(desktop.page, "restore-previous", () => desktop.page.getByRole("dialog", { name: restore + "?" })
    .getByRole("button", { name: restore, exact: true }).click())
  report.steps.restore = rpcEvidence(restored)
  assert.equal(restored.http, 200, outcomeMessage("Restore previous", restored))
  assert.equal(restored.output?.path, fixture.original, "Missing restoration receipt")
  await expect(desktop.card.getByRole("status").filter({ hasText: "Прежняя версия восстановлена." })).toBeVisible(wait)
  await screenshot(desktop.page, "restored")
  const restoredBytes = await bytes(fixture.original)
  assert(restoredBytes.equals(backup), "Restored file differs byte-for-byte from backup")
  const restoredInventory = await archiveInventory(resources, restoredBytes)
  assert.deepEqual(restoredInventory, fixture.inventory, "Restored package, module or node GUIDs changed")
  Object.assign(report.steps.restore, { sha256: digest(restoredBytes), inventory: restoredInventory,
    links: await checkLink(fixture) })
  await closeDesktop()

  step = "dirty: save-version"
  const dirtyFixture = await setupFixture()
  report.steps.dirty = { folder: dirtyFixture.folder, sha256: digest(dirtyFixture.before) }
  const dirtyDesktop = await startDesktop()
  const dirtyVersion = await prepareVersion(dirtyDesktop, dirtyFixture)
  Object.assign(report.steps.dirty, dirtyVersion)
  confirmEdit(dirtyFixture.inventory, await archiveInventory(resources, await bytes(dirtyVersion.version)))
  assert((await bytes(dirtyFixture.original)).equals(dirtyFixture.before), "Original changed before the dirty probe")
  step = "dirty: replace"
  const dirty = await native(dirtyFixture.original, "dirty")
  let refusal
  try {
    assert.deepEqual(dirty, { readOnly: false, modified: true }, "Original does not have an unsaved user edit")
    refusal = await replace(dirtyDesktop)
    const nextStep = refusal.error?.data?.next_step
    Object.assign(report.steps.dirty, rpcEvidence(refusal), { nextStep, before: dirty })
    if (refusal.http === 400) {
      report.steps.dirty.after = await native(dirtyFixture.original, "state")
      await screenshot(dirtyDesktop.page, "dirty-refused")
    }
  } finally {
    await inspector.discard({ ...identity, path: dirtyFixture.original })
    const afterRefusal = await bytes(dirtyFixture.original)
    report.steps.dirty.afterSha256 = digest(afterRefusal)
    assert(afterRefusal.equals(dirtyFixture.before), "Replacement with a dirty original changed its file")
  }
  assert.equal(refusal.http, 400, outcomeMessage("Dirty replacement", refusal))
  assert.equal(refusal.error?.type, "package_busy")
  assert.equal(report.steps.dirty.nextStep, "close_original_and_retry", "Refusal did not explain how to retry")
  assert.deepEqual(report.steps.dirty.after, dirty, "Unsaved user edit did not survive the refusal")
  await expect(dirtyDesktop.card.getByRole("alert")).toContainText(/исходный пакет занят.*закройте.*повторите действие/i, wait)
  // Capture the independent restore and dirty-original checks even if the original reopened read-only.
  step = "replace: writable"
  assert.equal(report.steps.replace.writable.readOnly, false, "Original did not reopen for writing")
  report.status = "PASS"
} catch (error) {
  report.failedStep = step
  const message = (error instanceof Error ? error.message : String(error)).split("\n")[0]
  report.error = [loginom.password, loginom.api_key].filter(Boolean).reduce((line, secret) => line.replaceAll(secret, "[redacted]"), message)
  process.exitCode = 1
} finally {
  modelServer.stop(true)
  provider.stop()
  try {
    await closeDesktop()
    await rm(root, { force: true, recursive: true })
  } catch {
    report.status = "FAIL"
    report.cleanup = "Desktop shutdown could not be confirmed"
    process.exitCode = 1
  }
  await writeFile(join(evidence, "result.json"), JSON.stringify(report, null, 2) + "\n")
  console.log(report.failedStep ? `${report.status} ${report.failedStep}: ${report.error}` : report.status)
}
