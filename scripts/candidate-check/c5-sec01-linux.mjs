import { createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto"
import { mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises"
import { lookup } from "node:dns/promises"
import { basename, dirname, join, relative } from "node:path"
import { _electron, expect } from "../../packages/app/node_modules/@playwright/test/index.mjs"
import { verifyAttachments } from "../live-profiles/attachments.mjs"
import { loginPage } from "../live-profiles/loginom-fixture.mjs"
import { exportDiagnostics, zipCommand } from "./diagnostics-linux.mjs"

const [root, executablePath, ...args] = process.argv.slice(2)
const marker = `sec01-${randomBytes(24).toString("hex")}`
const legacyMarker = `sec01-${randomBytes(24).toString("hex")}`
const retiredMarker = `sec01-${randomBytes(24).toString("hex")}`
const needles = [marker, legacyMarker, retiredMarker].flatMap((value) => [
  Buffer.from(value),
  Buffer.from(value, "utf16le"),
  Buffer.from(Buffer.from(value).toString("base64")),
  Buffer.from(encodeURIComponent(value)),
])
const snapshot = process.env.LOGINOM_AI_AGENT_B33_SNAPSHOT
const old = snapshot && JSON.parse(await readFile(join(snapshot, "old.json"), "utf8"))
const legacy = snapshot && JSON.parse(await readFile(join(snapshot, "connection/connection.json"), "utf8"))
const address = legacy && new URL(legacy.url)
const migratedPassword = legacy?.secrets?.password
if (snapshot) {
  require(address.protocol === "http:" && address.pathname === "/app/" && address.port, "invalid Loginom fixture URL")
  const resolved = await lookup(address.hostname, { all: true })
  require(resolved.length > 0 &&
    resolved.every(({ address }) => address === "127.0.0.1"), "Loginom fixture is not loopback")
  require(typeof migratedPassword === "string" && migratedPassword.length > 0, "missing the old fixture password")
  needles.push(
    Buffer.from(migratedPassword),
    Buffer.from(migratedPassword, "utf16le"),
    Buffer.from(Buffer.from(migratedPassword).toString("base64")),
  )
}
const username = legacy?.username ?? "sec01-fixture-user"
const modelCalls = []
const signIns = []
let logouts = 0
const network = Bun.serve({
  hostname: "127.0.0.1",
  port: address ? Number(address.port) : 0,
  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === "/fixture-login" && request.method === "POST") {
      const input = await request.json()
      if (
        input.username !== username ||
        !(snapshot ? [migratedPassword] : [marker, legacyMarker]).includes(input.password)
      )
        return new Response(null, { status: 403 })
      signIns.push(input.password)
      return new Response(null, { status: 204 })
    }
    if (path === "/fixture-logout" && request.method === "POST") {
      logouts++
      return new Response(null, { status: 204 })
    }
    if (path === "/app/") return new Response(loginPage(), { headers: { "content-type": "text/html" } })
    if (path === "/v1/models") return Response.json({ data: [{ id: "fixture" }] })
    if (path === "/v1/chat/completions" && request.method === "POST") {
      const body = await request.json()
      if (body.model !== "fixture") return new Response(null, { status: 400 })
      modelCalls.push(request.headers.get("authorization"))
      const chunk = (delta, finish_reason) =>
        `data: ${JSON.stringify({
          id: "fixture",
          object: "chat.completion.chunk",
          created: 0,
          model: "fixture",
          choices: [{ index: 0, delta, finish_reason }],
        })}\n\n`
      return new Response(
        chunk({ role: "assistant", content: "B3.3 fixture reply" }, null) + chunk({}, "stop") + "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      )
    }
    return new Response(null, { status: 404 })
  },
})

// Released snapshots can have a different port for the model and Loginom fixtures.
const modelPort = old?.modelPort ?? network.port
const modelRelay = modelPort !== network.port
  ? Bun.serve({
      hostname: "127.0.0.1",
      port: modelPort,
      fetch(request) {
        const path = new URL(request.url).pathname
        if (!path.startsWith("/v1/")) return new Response(null, { status: 404 })
        return fetch(new Request(new URL(path, network.url), request))
      },
    })
  : undefined
const modelOrigin = (modelRelay ?? network).url.origin

const replies = []
const matches = []
const seen = new Set()
let replyCount = 0
let lastStatus
let statusRequest
let desktop
let planted
let step = "starting Desktop"
try {
  const modelList = await fetch(`${modelOrigin}/v1/models`).then((response) => response.json())
  require(modelList.data[0]?.id === "fixture", "local model fixture is unavailable")
  const completion = await fetch(`${modelOrigin}/v1/chat/completions`, {
    method: "POST",
    body: JSON.stringify({ model: "fixture" }),
  })
  require(completion.ok && (await completion.text()).includes("data: [DONE]"), "fixture model POST failed")
  modelCalls.length = 0
  if (snapshot) await profileMigration()
  else if (process.env.SEC01_MODE === "unavailable") await withoutService()
  else await protectedStorage()
} catch (error) {
  console.error(`${snapshot ? "B3.3" : "SEC-01"} FAIL: ${step}: ${withoutCanary(error.message).slice(0, 900)}`)
  for (const path of new Set(matches)) {
    console.error(`  match: ${withoutCanary(path)}`)
  }
  process.exitCode = 1
} finally {
  await closeDesktop().catch(() => {})
  modelRelay?.stop(true)
  network.stop(true)
}

async function protectedStorage() {
  let page = await launch()
  step = "opening Loginom settings"
  let form = await settings(page)
  step = "saving and checking the fixture login"
  await enterCredentials(form)
  await save(form, marker)
  await recordReplies()
  for (const method of ["status", "check", "save"]) require(seen.has(method), `no successful ${method} RPC response`)
  console.log("SEC-01: form save and local Loginom sign-in/logout: OK")

  step = "checking profile, config and local logs"
  const files = await scanFiles(root)
  const active = files.filter((file) => file.endsWith("/loginom/connection/connection.json"))
  require(active.length === 1, "expected one active connection record")
  require(files.some((file) => file.endsWith(".log")), "no local logs to scan")
  require(!matches.length, "plaintext found")
  const profile = await verifyRecord(active[0], marker)
  console.log("SEC-01: clean profile — connection files 0600, password decrypts with Secret Service: OK")

  step = "checking a cold restart of the clean profile"
  await closeDesktop()
  page = await launch()
  form = await settings(page)
  await checkStored(form, marker)
  await recordReplies()
  await closeDesktop()
  console.log("SEC-01: cold restart — saved password works without re-entry: OK")

  step = "upgrading the old profile"
  const directory = dirname(active[0])
  const generations = join(directory, "generations")
  await command("secret-tool", "clear", "application", "loginom-ai-agent", "desktop-profile", profile)
  await seedLegacy(join(generations, "1.json"), 1, retiredMarker)
  await seedLegacy(join(generations, "2.json"), 2, legacyMarker)
  await seedLegacy(active[0], 2, legacyMarker)
  await seedLegacy(join(directory, "pending.json"), 2, legacyMarker)
  await seedLegacy(join(generations, "3.json.01234567-89ab-4cde-8abc-0123456789ab.tmp"), 3, retiredMarker)
  // LOG-01: a service log begun before the upgrade holds the passwords the upgrade erases; the export must omit it.
  planted = join(dirname(dirname(directory)), "log", "sec01-before-upgrade.log")
  await mkdir(dirname(planted), { recursive: true, mode: 0o700 })
  await writeFile(planted, `fixture sign-in with ${retiredMarker} and ${legacyMarker}\n`, { mode: 0o600 })
  page = await launch()
  form = await settings(page)
  await checkStored(form, legacyMarker)
  await verifyRecord(active[0], legacyMarker)
  await scanFiles(root)
  require(!matches.length, "plaintext found after startup migration")
  console.log("SEC-01: upgraded profile — old credential works and plaintext is absent before resave: OK")

  step = "resaving the migrated profile"
  await form.locator('input[type="password"]').fill(marker)
  await save(form, marker, active[0], 3)
  await verifyRecord(active[0], marker)
  await verifyRetired(join(generations, "1.json"))
  await verifyRetired(join(generations, "2.json"))
  console.log("SEC-01: resave — prior generations retain no secrets: OK")

  step = "checking a cold restart after migration and resave"
  await recordReplies()
  await closeDesktop()
  page = await launch()
  form = await settings(page)
  await checkStored(form, marker)
  console.log("SEC-01: upgraded profile cold restart — replacement password works without re-entry: OK")

  step = "exporting and scanning LOG-01 diagnostics"
  const logManifest = await exportLogs(page)
  await closeDesktop()
  await recordReplies()
  const scanned = await scanFiles(root)
  require(!matches.length, "plaintext found")
  console.log(
    `SEC-01: 0 matches — profile/config/logs (${scanned.length} files), API (${replyCount} responses), exported ZIP`,
  )
  require(logManifest.knownSecrets !== undefined, "LOG-01 manifest missing knownSecrets (requires LOG-01 export)")
  require(logManifest.knownSecrets === "ok", "LOG-01 export did not confirm access to profile secrets")
  require(
    logManifest.files.some((file) => file.name === "server-1/sec01-before-upgrade.log" && file.reason === "retired-secret"),
    "LOG-01 exported a log begun before the secrets were erased",
  )
  console.log("SEC-01: LOG-01 manifest confirms access to profile secrets: OK")

  step = "restoring a damaged protected record"
  const original = await readFile(active[0], "utf8")
  const damaged = JSON.parse(original)
  const envelope = JSON.parse(damaged.secrets.payload)
  const digest = Buffer.from(envelope.tag, "base64")
  digest[0] ^= 1
  damaged.secrets.payload = JSON.stringify({ ...envelope, tag: digest.toString("base64") })
  await writeFile(active[0], JSON.stringify(damaged))
  const before = signIns.length
  page = await launch()
  await settings(page, false)
  const status = await recoveryStatus()
  require(!status.hasPassword && status.failed && !status.secretServiceKeyMissing, "corruption did not reject the saved password")
  require(signIns.length === before, "corrupted credential was sent to Loginom")
  await closeDesktop()
  await writeFile(active[0], original)
  console.log("SEC-01: corrupt ciphertext — recoverable-error, no saved password or sign-in: OK")

  step = "restoring a profile after key loss"
  const pending = join(directory, "pending.json")
  const staged = join(generations, "4.json")
  const temporary = staged + "." + randomUUID() + ".tmp"
  await seedLegacy(pending, 4, retiredMarker)
  await seedLegacy(staged, 4, retiredMarker)
  await seedLegacy(temporary, 4, retiredMarker)
  await command("secret-tool", "clear", "application", "loginom-ai-agent", "desktop-profile", profile)
  page = await launch()
  form = await settings(page)
  const lost = await recoveryStatus()
  require(!lost.hasPassword && lost.secretServiceKeyMissing, "missing key did not request password re-entry")
  await expect(form.getByRole("status")).toContainText(/Enter your password again|Введите пароль заново/i)
  require(signIns.length === before, "credential without a key was sent to Loginom")
  require(!(await Bun.file(pending).exists()) && !(await Bun.file(temporary).exists()), "abandoned credentials remain")
  await verifyRetired(staged)
  await expect(form.locator('input[type="password"]')).toHaveValue("")
  await form.locator('input[type="password"]').fill(marker)
  await save(form, marker, active[0], 5)
  await verifyRecord(active[0], marker)
  await closeDesktop()
  await recordReplies()
  await scanFiles(root)
  require(!matches.length, "plaintext found after key loss recovery")
  console.log("SEC-01: missing key — recoverable-error, abandoned credentials cleared, generation 5 encrypted with a new key: OK")
}

async function withoutService() {
  step = "attempting a save without Secret Service"
  require(!process.env.DBUS_SESSION_BUS_ADDRESS, "expected no session bus address")
  const page = await launch()
  const form = await settings(page)
  await enterCredentials(form)
  const saveReply = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/rpc/loginom.connection/save" && response.request().method() === "POST",
  )
  await form.getByRole("button", { name: /^(Save|Сохранить)$/ }).click()
  const { output } = await (await saveReply).json()
  require(output?.ok === false && output.issue === "secretServiceUnavailable", "save did not report Secret Service unavailable")
  await expect(form.getByText(/Secure password storage is unavailable|Безопасное хранилище паролей недоступно/i).first()).toBeVisible()
  await closeDesktop()
  await recordReplies()
  const files = await scanFiles(root)
  require(!files.some((file) => /\/loginom\/connection\/(?:connection|pending|generations\/\d+)\.json$/.test(file)),
    "connection record was created without Secret Service")
  require(!matches.length, "plaintext found without Secret Service")
  console.log("SEC-01: no Secret Service — secretServiceUnavailable, 0 records, 0 plaintext matches: OK")
}

async function enterCredentials(form) {
  await form.getByRole("textbox", { name: /^(Address|Адрес)$/ }).fill(`${network.url.origin}/app/`)
  await form.getByRole("textbox", { name: /^(Username|Пользователь)$/ }).fill(username)
  const password = form.locator('input[type="password"]')
  if (!(await password.isEditable())) await form.getByText(/^(No password required|Пароль не нужен)$/).click()
  await password.fill(marker)
}

async function recoveryStatus() {
  await expect.poll(async () => {
    await recordReplies()
    return lastStatus?.state
  }, { timeout: 90_000 }).toBe("recoverable-error")
  return lastStatus
}

async function closeDesktop() {
  if (!desktop) return
  const instance = desktop
  instance.on("window", (dialog) => {
    void dialog.locator('button[value="quitUnchecked"]').click({ timeout: 15_000 }).catch(() => {})
  })
  await instance.close()
  desktop = undefined
}

async function profileMigration() {
  const page = await launch()
  const form = await settings(page)
  await expect(form.getByRole("textbox", { name: /^(Address|Адрес)$/ })).toHaveValue(legacy.url)
  await expect(form.getByRole("textbox", { name: /^(Username|Пользователь)$/ })).toHaveValue(username)

  step = "checking migrated history and its local provider"
  const registration = join(process.env.XDG_STATE_HOME, "loginom-ai-agent-dev", "service-desktop.json")
  const endpoint = JSON.parse(await readFile(registration, "utf8"))
  require(new URL(endpoint.url).hostname === "127.0.0.1", "Desktop service is not loopback")
  const authorization = `Basic ${Buffer.from(`loginom-ai-agent:${endpoint.password}`).toString("base64")}`
  const api = async (path, body) => {
    const response = await fetch(new URL(path, endpoint.url), {
      headers: { authorization, "content-type": "application/json" },
      signal: AbortSignal.timeout(45_000),
      ...(body && { method: "POST", body: JSON.stringify(body) }),
    })
    require(response.ok, `Desktop service returned HTTP ${response.status} for ${path}`)
    const text = await response.text()
    return text ? JSON.parse(text) : undefined
  }
  require((await api("/api/info")).pid === endpoint.pid, "service PID did not match the Desktop registration")
  const sessions = (await api("/api/session?limit=100")).data
  let messageCount = 0
  let v2Messages = 0
  let attachments = 0
  for (const session of old.sessions) {
    require(sessions.some((item) => item.id === session.id), `missing session ${session.id}`)
    const messages = (await api(`/api/session/${session.id}/message?limit=200&order=asc`)).data
    v2Messages += messages.length
    const conversation = JSON.stringify(messages)
    for (const message of session.messages) {
      const migrated = messages.find((item) => item.id === message.id)
      require(migrated, `missing message ${message.id}`)
      attachments += verifyAttachments(message, migrated)
      messageCount++
      // v2 can redistribute parts across messages within the same conversation.
      for (const part of message.parts) {
        for (const value of [part.text, part.callID, part.tool].filter(Boolean))
          require(conversation.includes(JSON.stringify(value).slice(1, -1)), `missing ${part.type} in ${message.id}`)
      }
    }
  }
  require(old.sessions.length === 4 &&
    messageCount === 11 &&
    v2Messages === 13 &&
    attachments ===
      1, `unexpected history counts: ${old.sessions.length} sessions, ${messageCount} original, ${v2Messages} v2, ${attachments} attachments`)
  const project = join(root, "home")
  const directory = encodeURIComponent(project)
  await expect
    .poll(
      async () =>
        (await api(`/api/skill?location[directory]=${directory}`)).data.some(
          (skill) => skill.id === "b33-sales-summary",
        ),
      { timeout: 60_000 },
    )
    .toBe(true)
  const config = await api("/api/config")
  require(config.some(
    (entry) =>
      entry.info?.model?.providerID === "test" &&
      entry.info.model.model === "fixture" &&
      entry.info.providers?.test?.settings?.baseURL === `${modelOrigin}/v1`,
  ), "missing the migrated fixture provider")
  const key = JSON.parse(await readFile(join(snapshot, "pristine/data/auth.json"), "utf8")).test?.key
  require(typeof key === "string" && key, "missing the old fixture provider key")
  const session = (await api("/api/session", { location: { directory: project } })).data.id
  await api(`/api/session/${session}/prompt`, { text: "Скажи привет" })
  await api(`/api/experimental/session/${session}/wait`, {})
  require(modelCalls.length === 2 &&
    modelCalls.every(
      (value) => value === `Bearer ${key}`,
    ), "the fixture did not receive two requests with the old provider key")

  step = "checking Loginom after a cold restart"
  await recordReplies()
  await closeDesktop()
  await expect
    .poll(
      () =>
        fetch(new URL("/api/info", endpoint.url), { signal: AbortSignal.timeout(1000) }).then(
          () => false,
          () => true,
        ),
      { timeout: 45_000 },
    )
    .toBe(true)
  const restarted = await launch()
  const restartedForm = await settings(restarted)
  const restartedEndpoint = JSON.parse(await readFile(registration, "utf8"))
  require(restartedEndpoint.pid !== endpoint.pid, "Desktop reused the old service on restart")
  await expect(restartedForm.getByRole("textbox", { name: /^(Address|Адрес)$/ })).toHaveValue(legacy.url)
  await expect(restartedForm.getByRole("textbox", { name: /^(Username|Пользователь)$/ })).toHaveValue(username)
  await checkStored(restartedForm, migratedPassword)
  for (const width of [1280, 390]) {
    await restarted.setViewportSize({ width, height: 800 })
    await restarted.screenshot({
      path: join(process.env.LOGINOM_AI_AGENT_B33_EVIDENCE, `connection-${width}.png`),
      animations: "disabled",
    })
  }
  await recordReplies()
  await closeDesktop()

  step = "checking the migrated connection record"
  const store = join(process.env.XDG_DATA_HOME, "loginom-ai-agent-dev", "loginom", "connection", "connection.json")
  await verifyRecord(store, migratedPassword)
  const generation = JSON.parse(await readFile(store, "utf8")).generation
  require(generation === legacy.generation + 1, "connection generation did not increase by one")
  await scanFiles(root)
  require(!matches.length, "plaintext from old Desktop remains after migration")
  console.log(
    JSON.stringify({
      release: old.label,
      sessions: old.sessions.length,
      messageCount,
      v2Messages,
      attachments,
      skill: true,
      modelCalls: modelCalls.length,
      loginom: { from: legacy.generation, to: generation, coldRestart: true },
    }),
  )
}

async function save(form, password, active, generation) {
  const before = signIns.length
  const priorLogouts = logouts
  await form.getByRole("button", { name: /^(Save|Сохранить)$/ }).click()
  await expect.poll(() => signIns.length, { timeout: 150_000 }).toBeGreaterThan(before)
  if (active)
    await expect
      .poll(async () => JSON.parse(await readFile(active, "utf8")).generation, { timeout: 90_000 })
      .toBe(generation)
  await expect(form.getByText(/(Connected as|Подключён как) sec01-fixture-user/)).toBeVisible({ timeout: 150_000 })
  require(signIns.slice(before).includes(password) && logouts > priorLogouts, "unexpected fixture sign-in/logout")
  await expect(form.locator('input[type="password"]')).toHaveValue("")
}

async function checkStored(form, password) {
  const before = signIns.length
  await expect(form.locator('input[type="password"]')).toHaveValue("")
  await expect(form.locator('input[type="password"]')).toHaveAttribute(
    "placeholder",
    /^(Password saved|Пароль сохранён)$/,
  )
  // The form has only Save, for changes, so this sends the check that Save starts with.
  const { authorization } = await statusRequest.allHeaders()
  const rpc = async (method, input) => {
    const response = await fetch(statusRequest.url().replace(/status(?=\?|$)/, method), {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({ input }),
      signal: AbortSignal.timeout(150_000),
    })
    require(response.ok, `Desktop service returned HTTP ${response.status} for ${method}`)
    return (await response.json()).output
  }
  const { revision, url, username } = (await rpc("status", {})).value
  const checked = await rpc("check", { revision, url, username, password: { operation: "preserve" } })
  require(checked.ok, `the stored sign-in was refused: ${checked.issue}`)
  require(signIns.slice(before).includes(password), "fixture did not receive the stored password")
}

async function seedLegacy(file, generation, password) {
  await writeFile(
    file,
    JSON.stringify({
      generation,
      revision: generation,
      url: `${network.url.origin}/app/`,
      urlSource: "explicit",
      username,
      secrets: {
        format: "loginom-cli-secrets-v1",
        protection: "plaintext",
        payload: JSON.stringify({ apiKey: "", password }),
      },
    }),
    { mode: 0o600 },
  )
}

async function verifyRetired(file) {
  const record = JSON.parse(await readFile(file, "utf8"))
  require(record.secrets?.retired === true, "old generation not retired")
  // Only the time the secrets were erased stays beside the flag: diagnostics omit sources begun before it (LOG-01).
  require(Number.isFinite(record.secrets.at), "old generation has no erase time")
  require(Object.keys(record.secrets).sort().join() === "at,retired", "old generation retained secrets")
}

async function verifyRecord(active, password) {
  const files = await scanFiles(dirname(active))
  const secrets = JSON.parse(await readFile(active, "utf8")).secrets
  require(secrets?.protection === "secret-service", "not an OS-protected record")
  for (const dir of [dirname(active), join(dirname(active), "generations")]) {
    const info = await stat(dir)
    require((info.mode & 0o777) === 0o700 && info.uid === process.getuid(), `not private: ${relative(root, dir)}`)
  }
  for (const file of files.filter((name) => name.endsWith(".json"))) {
    const info = await stat(file)
    require((info.mode & 0o777) === 0o600 && info.uid === process.getuid(), `not private: ${relative(root, file)}`)
  }
  const profile = createHash("sha256")
    .update(await realpath(join(dirname(active), "..")))
    .digest("hex")
  const key = await command("secret-tool", "lookup", "application", "loginom-ai-agent", "desktop-profile", profile)
  require(/^[A-Za-z0-9+/]{43}=$/.test(key.toString()), "no profile key in the isolated Secret Service")
  const keyBytes = Buffer.from(key.toString(), "base64")
  needles.push(key, keyBytes)
  const envelope = JSON.parse(secrets.payload)
  const decipher = createDecipheriv("aes-256-gcm", keyBytes, Buffer.from(envelope.nonce, "base64"))
  decipher.setAAD(Buffer.from(`loginom-cli-secrets-v1:${profile}`))
  decipher.setAuthTag(Buffer.from(envelope.tag, "base64"))
  const persisted = Buffer.concat([decipher.update(envelope.ciphertext, "base64"), decipher.final()])
  require(JSON.parse(persisted).password === password, "the saved record did not decrypt to the fixture password")
  return profile
}

async function exportLogs(page) {
  await page.keyboard.press("Escape")
  const zip = await exportDiagnostics(desktop, page, root)
  const members = await zipCommand("-Z1", zip)
  const entries = members.toString().split("\n")
  require(entries.some((entry) => /^(desktop|server[^/]*)\/.+\.log$/.test(entry)), "no logs in diagnostics")
  require(entries.includes("manifest.json"), "no diagnostics manifest")
  scan("diagnostics member names", members)
  scan("uncompressed diagnostics", await zipCommand("-p", zip))
  return JSON.parse(await zipCommand("-p", zip, "manifest.json"))
}

async function launch() {
  lastStatus = undefined
  desktop = await _electron.launch({
    executablePath,
    chromiumSandbox: !snapshot,
    args: [...args, "--lang=en-US", "--disable-background-networking"],
    env: {
      ...process.env,
      LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "1",
      LOGINOM_AI_AGENT_DISABLE_FREE_MODELS: "1",
      LOGINOM_AI_AGENT_DESKTOP_DISABLE_PROTOCOL_REGISTRATION: "1",
      LOGINOM_AI_AGENT_MODELS_URL: `${network.url.origin}/models.json`,
      ...(args[0] ? { LOGINOM_AI_AGENT_RESOURCES: join(args[0], "resources/loginom") } : {}),
      ...(!snapshot && {
        LOGINOM_AI_AGENT_CONFIG_CONTENT: JSON.stringify({
          model: "test/fixture",
          enabled_providers: ["test"],
          provider: {
            test: {
              npm: "@ai-sdk/openai-compatible",
              options: { baseURL: `${network.url.origin}/v1` },
              models: { fixture: { name: "SEC-01 fixture" } },
            },
          },
        }),
      }),
    },
    timeout: 60_000,
  })
  require(desktop.process().spawnargs.includes("--no-sandbox") === Boolean(snapshot), "unexpected Chromium sandbox mode")
  for (const stream of ["stdout", "stderr"]) {
    desktop.process()[stream]?.on("data", (chunk) => scan(`Desktop ${stream}`, chunk))
  }
  const page = await desktop.firstWindow({ timeout: 60_000 })
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/rpc/loginom.connection/status") statusRequest = request
  })
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname
    if (!path.startsWith("/api/")) return
    const method = path.match(/^\/api\/rpc\/loginom\.connection\/(status|check|save)$/)?.[1]
    if (!method && !(response.headers()["content-type"] ?? "").includes("json")) return
    replies.push(
      response.body().then(
        (body) => ({ method, path, body }),
        () => ({ method, path }),
      ),
    )
  })
  page.setDefaultTimeout(30_000)
  return page
}

async function settings(page, editable = true) {
  await expect(page.getByRole("button", { name: /^(Home|Главная)$/ })).toBeVisible({ timeout: 90_000 })
  await page.keyboard.press("Control+,")
  await page.getByRole("tab", { name: "Loginom", exact: true }).click()
  const form = page.getByRole("tabpanel", { name: "Loginom", exact: true })
  if (!editable) {
    await expect(form).toBeVisible()
    return form
  }
  const address = form.getByRole("textbox", { name: /^(Address|Адрес)$/ })
  const reload = form.getByRole("button", { name: /^(Reload connection|Обновить подключение)$/ })
  await expect
    .poll(
      async () => {
        if (await address.isEditable({ timeout: 250 }).catch(() => false)) return true
        if (await reload.isVisible()) await reload.click()
        return false
      },
      { timeout: 90_000, intervals: [1_000] },
    )
    .toBe(true)
    .catch(async () => {
      throw Error(`settings unavailable: ${await form.innerText({ timeout: 1000 }).catch(() => "tabpanel missing")}`)
    })
  return form
}

async function recordReplies() {
  for (const { body, path, method } of await Promise.all(replies.splice(0))) {
    if (!body) {
      require(!method, `unreadable ${method} RPC response`)
      continue
    }
    replyCount++
    scan(path, body)
    if (method) {
      const output = JSON.parse(body).output
      if (output?.ok === true) seen.add(method)
      if (method === "status" && output?.value) lastStatus = output.value
    }
  }
}

function require(condition, message) {
  if (!condition) throw new Error(message)
}

function withoutCanary(text) {
  return needles.reduce((safe, value) => safe.replaceAll(value.toString(), "<redacted>"), text)
}

function scan(label, bytes) {
  if (needles.some((needle) => bytes.includes(needle))) matches.push(label)
}

async function scanFiles(directory) {
  const files = []
  for (const entry of await readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code !== "ENOENT") throw error
    return []
  })) {
    const file = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await scanFiles(file)))
    if (!entry.isFile() || file === planted) continue
    const bytes = await readFile(file).catch((error) => {
      if (error.code !== "ENOENT") throw error
      return null
    })
    if (!bytes) continue
    scan(relative(root, file), bytes)
    scan(relative(root, file), Buffer.from(basename(file)))
    files.push(file)
  }
  return files
}

async function command(program, ...args) {
  const child = Bun.spawn([program, ...args], { stdout: "pipe", stderr: "ignore" })
  const bytes = Buffer.from(await new Response(child.stdout).arrayBuffer())
  require((await child.exited) === 0, `${program} failed`)
  return bytes
}
