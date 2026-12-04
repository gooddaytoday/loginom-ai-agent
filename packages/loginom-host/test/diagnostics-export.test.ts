import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, posix, win32 } from "node:path"
import { TextWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js"
import { effectiveNetwork, policyStatus } from "../src/admin-policy"
import { cliCredentials } from "../src/connection/cli-credentials"
import { connectionStore } from "../src/connection/connection-store"
import { credentials } from "../src/connection/credentials"
import {
  DIAGNOSTICS_LIMITS,
  administratorReport,
  buildDiagnosticsArchive,
  exportHome,
  hasExportSecret,
  profileSecrets,
} from "../src/diagnostics-export"
import { secretTool } from "./fixtures/secret-tool"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
function profile() {
  const root = mkdtempSync(join(tmpdir(), "loginom-diagnostics-"))
  roots.push(root)
  return { root, loginom: join(root, "loginom"), runtime: join(root, "loginom", "runtime"), data: join(root, "data"), logs: join(root, "logs") }
}
function put(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  writeFileSync(path, text, { mode: 0o600 })
}

test("administrator report allows only four fields and excludes profile credentials and conversations", async () => {
  const { data, loginom } = profile()
  const password = "fixture-password!/"
  const key = "fixture-provider-key"
  const codec = credentials("linux")
  const store = connectionStore(join(loginom, "connection"), codec)
  const origin = "https://loginom.example.org:8443"
  const address = `${origin}/app`
  await store.stage({ url: address, username: "analyst", password, apiKey: "", revision: 1, generation: 1 })
  await store.activate(1)
  put(join(data, "auth.json"), JSON.stringify({ test: { key, chat: "private conversation" } }))
  const known = await profileSecrets({ data, loginom, codec })
  expect(known.status).toBe("ok")
  const input = { network: "online", policy: "present", knownSecrets: known.secrets } as const
  const clean = administratorReport({ ...input, address: `${address}?password=${password}#private`, model: "test/model" })
  expect(JSON.parse(clean)).toEqual({ network: "online", policy: "present", loginom: origin, model: "test/model" })
  const pathTokens = ["Zq81cqcfB6UvEr", "E5Nmr0QG7G30"]
  const contaminated = administratorReport({
    ...input,
    address: `${address}/s/${pathTokens[0]}/${encodeURIComponent(password)};jsessionid=${pathTokens[1]}`,
    model: `test/${key}`,
  })
  expect(JSON.parse(contaminated)).toMatchObject({ loginom: origin, model: "[redacted]" })
  for (const secret of [password, encodeURIComponent(password), key, "private conversation", ...pathTokens]) {
    expect(clean).not.toContain(secret)
    expect(contaminated).not.toContain(secret)
  }
})

test("administrator reports intentionally omit even unrecognized credentials in different installation paths", () => {
  const origin = "https://loginom.example.org:8443"
  const reports = ["/team-a/s/opaque-fixture-token/", "/team-b;jsessionid=fixture-session"].map((path) =>
    administratorReport({ network: "online", policy: "absent", address: origin + path, model: null, knownSecrets: [] }),
  )
  expect(reports[0]).toBe(reports[1])
  expect(JSON.parse(reports[0])).toEqual({ network: "online", policy: "absent", loginom: origin, model: null })
})

test("diagnostics distinguishes missing, readable and invalid administrator policy files", async () => {
  const file = join(profile().root, "policy.json")
  expect(await policyStatus(file)).toEqual({ state: "absent" })
  put(file, '{"updates":"off","channel":"stable","network":"device"}')
  expect(await policyStatus(file)).toEqual({ state: "present" })
  put(file, '{"updates":"disabled"}')
  expect(await policyStatus(file)).toEqual({ state: "invalid", issue: "updates" })
  put(file, '{"feedUrl":"http://updates.example.test/"}')
  expect(await policyStatus(file)).toEqual({ state: "invalid", issue: "feedUrl" })
  put(file, '{"channel":"invalid"}')
  expect(await policyStatus(file)).toEqual({ state: "invalid", issue: "channel" })
  put(file, '{"network":')
  expect(await policyStatus(file)).toEqual({ state: "invalid", issue: "syntax" })
  put(file, '[]')
  expect(await policyStatus(file)).toEqual({ state: "invalid", issue: "document" })
  put(file, '{"feedUrl":"https://login:synthetic-private-value@example.test/"}')
  expect(await policyStatus(file)).toEqual({ state: "invalid", issue: "feedUrl" })
  expect(await policyStatus(dirname(file))).toEqual({ state: "invalid", issue: "unreadable" })
})
test("Host diagnostics use the machine mode when present and the profile otherwise", async () => {
  const config = profile().root
  const file = join(config, "policy.json")
  expect(await effectiveNetwork(config, file)).toBe("online")
  put(file, '{"network":"intranet","feedUrl":"https://updates.example.test/feed/"}')
  expect(await effectiveNetwork(config, file)).toBe("intranet")
  expect(await policyStatus(file)).toEqual({ state: "present" })
  const settings = join(config, "loginom-ai-agent.json")
  put(settings, '{"network":"device"}')
  expect(await effectiveNetwork(config, file)).toBe("intranet")
  put(settings, '{"network":"intranet"}')
  put(file, '{"network":"online"}')
  expect(await effectiveNetwork(config, file)).toBe("online")
  put(file, '{}')
  expect(await effectiveNetwork(config, file)).toBe("intranet")
  put(file, '{"network":"device"}')
  expect(await effectiveNetwork(config, file)).toBe("device")
  put(file, '{"network":"intranet","feedUrl":"http://updates.example.test/feed/"}')
  expect(await effectiveNetwork(config, file)).toBe("device")
  expect(await policyStatus(file)).toEqual({ state: "invalid", issue: "feedUrl" })
})

const sha = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex")
function attemptDir(runtime: string, sessionID: string, attempt: string) {
  return join(runtime, "generations", "1", "chats", sha(sessionID), "attempts", attempt)
}
async function unpack(zip: Uint8Array) {
  const reader = new ZipReader(new Uint8ArrayReader(zip))
  try {
    const files = new Map<string, Uint8Array>()
    for (const entry of await reader.getEntries()) {
      if (!entry.directory) files.set(entry.filename, await entry.getData!(new Uint8ArrayWriter()))
    }
    const text = (name: string) => new TextDecoder().decode(files.get(name)!)
    return { files, text, manifest: JSON.parse(text("manifest.json")) }
  } finally {
    await reader.close()
  }
}

test("masks ten Windows home variants, including other profiles with spaces", () => {
  const username = "Probe Winspacetail"
  const home = win32.join("C:\\", "Users", username)
  const candidate = win32.join("c:\\", "users", username, "AppData", "report.log")
  const other = win32.join("D:\\", "uSeRs", "Other Profile", "AppData", "report.log")
  const expected = win32.join("~", "AppData", "report.log")
  const fileURL = "file:///" + encodeURI(candidate.replaceAll(win32.sep, "/"))
  const escaped = (value: string) => JSON.stringify(value).slice(1, -1)
  expect(exportHome(win32.join(home, "AppData", "report.log"), home)).toBe(expected)
  expect(exportHome(candidate, home)).toBe(expected)
  expect(exportHome(escaped(candidate), home)).toBe(escaped(expected))
  expect(exportHome(escaped(escaped(candidate)), home)).toBe(escaped(escaped(expected)))
  expect(exportHome(encodeURIComponent(candidate), home)).toBe(encodeURIComponent(expected))
  expect(exportHome(fileURL, home)).toBe("file:///~/AppData/report.log")
  expect(exportHome(other, home)).toBe(expected)
  expect(exportHome(other.replaceAll(win32.sep, "/"), home)).toBe("~/AppData/report.log")
  expect(exportHome(escaped(other), home)).toBe(escaped(expected))
  expect(exportHome(escaped(escaped(other)), home)).toBe(escaped(escaped(expected)))
})

test.each(["home", "Users"])("masks an unknown POSIX home under /%s up to the first space", (root) => {
  const otherHome = posix.join("/", root, "Other Profile")
  const ownHome = posix.join("/", root, "Current Profile")
  // The accepted compromise leaves the part of an unknown profile name after the first space.
  expect(exportHome(otherHome + "/data.csv", ownHome)).toBe("~ Profile/data.csv")
  expect(exportHome(otherHome + "\\data.csv", ownHome)).toBe("~ Profile\\data.csv")
})

test("masks the complete configured POSIX home when its name contains a space", () => {
  const home = posix.join("/", "home", "Current Profile")
  expect(exportHome(posix.join(home, "data.csv"), home)).toBe("~/data.csv")
})

test.each([
  ["cwd=" + posix.join("/", "home", "probe-other-user") + " exit=1 elapsed=3s", "cwd=~ exit=1 elapsed=3s"],
  [
    'message="watcher subscribe" path=' + posix.join("/", "Users", "ProbeOtherUser") + " type=entries ignores=0",
    'message="watcher subscribe" path=~ type=entries ignores=0',
  ],
  ["cleared cookies: 3 entries", "cleared cookies: 3 entries"],
  ["GET https://app.loginom.ai/app/api/users/42/profile", "GET https://app.loginom.ai/app/api/users/42/profile"],
  ["GET https://loginom.ai/home/index.html status=200", "GET https://loginom.ai/home/index.html status=200"],
  [
    'GET https://loginom.ai/app/Users/42 cwd="' + posix.join("/", "home", "probe-other-user", "reports") + '"',
    'GET https://loginom.ai/app/Users/42 cwd="~/reports"',
  ],
])("archives the full diagnostic line %s", async (line, expected) => {
  const p = profile()
  put(join(p.logs, "main.log"), line + "\n")
  const { text, manifest } = await unpack((await buildDiagnosticsArchive({
    logs: [{ dir: p.logs, prefix: "desktop" }],
  })).zip)
  expect(manifest.files).toContainEqual(expect.objectContaining({ name: "desktop/main.log", status: "included" }))
  expect(text("desktop/main.log")).toBe(expected + "\n")
})

test("masks a POSIX home in a file URL", () => {
  const file = "file://localhost" + posix.join("/", "home", "probe-other-user", "reports", "log")
  expect(exportHome(file)).toBe("file://localhost~/reports/log")
})

test("the archive and its residual scan protect 22 browser credential forms", async () => {
  const p = profile()
  const secret = "fixture-browser-credential"
  const cookieArray = JSON.stringify({ cookies: [{ name: "LGSID", value: secret }] })
  const cookieObject = JSON.stringify({ cookies: { LGSID: secret } })
  const sessionUrl = "https://app.loginom.ai/app/?sessionid=" + secret
  const cases = {
    cookie: "Cookie: LGSID=" + secret,
    setCookie: "Set-Cookie: LGSID=" + secret + "; Secure",
    bearer: "Authorization: Bearer " + secret,
    basic: "Authorization: Basic " + Buffer.from(secret).toString("base64"),
    cookiesAssignment: "cookies=" + secret,
    spacedCookiesAssignment: 'COOKIES = "' + secret + '"',
    inlineArray: 'cookies: ["' + secret + '"]',
    inlineObject: "cookies: " + JSON.stringify({ LGSID: secret }),
    cookieArray,
    cookieObject,
    cookieString: JSON.stringify({ cookies: secret }),
    escapedCookie: JSON.stringify(cookieArray),
    nestedEscapedCookie: JSON.stringify(JSON.stringify(cookieObject)),
    encodedCookie: encodeURIComponent(cookieArray),
    session: "https://app.loginom.ai/app/?session=" + secret,
    sessionId: sessionUrl,
    sessionUnderscore: "https://app.loginom.ai/app/?session_id=" + secret,
    sessionDash: "https://app.loginom.ai/app/?session-id=" + secret,
    sid: "https://app.loginom.ai/app/?sid=" + secret,
    encodedName: "https://app.loginom.ai/app/?%73id=" + secret,
    encodedValue: "https://app.loginom.ai/app/?sid=" + encodeURIComponent(secret + " +"),
    encodedUrl: encodeURIComponent(sessionUrl),
  }
  for (const [name, line] of Object.entries(cases)) {
    expect(hasExportSecret(line), name).toBe(true)
    put(join(p.logs, name + ".log"), line + "\n")
  }
  const { files, manifest } = await unpack((await buildDiagnosticsArchive({
    logs: [{ dir: p.logs, prefix: "desktop" }],
  })).zip)
  expect(manifest.files).toHaveLength(Object.keys(cases).length)
  const bytes = Buffer.concat([...files.values()])
  expect(bytes.includes(secret)).toBe(false)
  expect(bytes.includes(Buffer.from(secret).toString("base64"))).toBe(false)
})

test("archives mask cookie arrays and URL sessions while retaining Dock session IDs", async () => {
  const p = profile()
  const file = join(attemptDir(p.runtime, "ses_credentials", "a1"), "execution-events.jsonl")
  const cookie = 'fixture-cookie-"quoted"'
  const session = "fixture-browser-session-plain"
  const cookies = { cookies: [{ name: "LGSID", value: cookie }] }
  const toolPath = win32.join("c:\\", "users", "Probe Winspacetail", "AppData", "report.log")
  const encoded = encodeURIComponent(session + ' "quoted"')
  const url = `https://app.loginom.ai/app/?session=${session}&view=tree`
  const encodedUrl = `https://app.loginom.ai/app/?%73essionid=${encoded}&session_id=${encoded}&session-id=${encoded}&sid=${encoded}&view=tree`
  put(file, JSON.stringify({
    session_id: "fixture-dock-id", ...cookies,
    output: JSON.stringify({ cookies: [{ name: "LGSID", value: encodeURIComponent(cookie) }], url: encodedUrl, path: toolPath }),
    url,
  }) + "\n")
  put(join(p.logs, "encoded.log"), encodeURIComponent(JSON.stringify({ ...cookies, url: encodedUrl })) + "\n")
  const { files, text, manifest } = await unpack((await buildDiagnosticsArchive({
    runtime: p.runtime, logs: [{ dir: p.logs, prefix: "desktop" }],
  })).zip)
  expect(files.has("desktop/encoded.log")).toBe(false)
  expect(manifest.files).toContainEqual(expect.objectContaining({
    name: "desktop/encoded.log", status: "omitted", reason: "secret-after-redaction",
  }))
  const name = `runtime/generations/1/chats/${sha("ses_credentials")}/attempts/a1/execution-events.jsonl`
  expect(files.has(name)).toBe(true)
  const row = JSON.parse(text(name))
  expect(row.session_id).toBe("fixture-dock-id")
  expect(row.cookies).toBe("[redacted]")
  expect(row.url).toContain("?session=%5Bredacted%5D&view=tree")
  const output = JSON.parse(row.output)
  expect(output.cookies).toBe("[redacted]")
  expect(output.path).toBe(String.raw`~\AppData\report.log`)
  expect(output.url).toContain("?%73essionid=%5Bredacted%5D&session_id=%5Bredacted%5D&session-id=%5Bredacted%5D&sid=%5Bredacted%5D&view=tree")
  const exported = [...files].map(([entry, bytes]) => entry + Buffer.from(bytes).toString()).join("\n")
  for (const fragment of ["fixture-cookie-", "fixture-browser-session-", "Winspacetail"]) expect(exported).not.toContain(fragment)
  expect(hasExportSecret(url)).toBe(true)
  expect(hasExportSecret(JSON.stringify(cookies))).toBe(true)
  expect(hasExportSecret(JSON.stringify(JSON.stringify(cookies)))).toBe(true)
  expect(hasExportSecret(encodeURIComponent(JSON.stringify(cookies)))).toBe(true)
  expect(hasExportSecret(encodeURIComponent(encodedUrl))).toBe(true)
  expect(hasExportSecret(JSON.stringify({ session_id: "fixture-dock-id", cookies: "[redacted]", url: row.url }))).toBe(false)
  expect(hasExportSecret(JSON.stringify(JSON.stringify({ cookies: "[redacted]" })))).toBe(false)
  expect(hasExportSecret(encodeURIComponent(JSON.stringify({ cookies: "[redacted]" })))).toBe(false)
})

test("secrets planted in the real profile stores never reach any archived byte", async () => {
  const p = profile()
  const store = connectionStore(join(p.loginom, "connection"), credentials("linux"))
  await store.stage({
    generation: 1,
    revision: 1,
    url: "https://app.loginom.ai",
    username: "fixture-person",
    apiKey: "fixture-loginom-api-value",
    password: "fixture-loginom-pass-value",
  })
  await store.activate(1)
  put(
    join(p.data, "auth.json"),
    JSON.stringify({
      openai: { type: "oauth", access: "fixture-oauth-access-value", refresh: "fixture-oauth-refresh-value", expires: 1 },
      openrouter: { type: "api", key: "fixture-provider-key-value" },
    }),
  )
  put(
    join(p.data, "mcp-auth.json"),
    JSON.stringify({
      server: { tokens: { accessToken: "fixture-mcp-token-value" }, clientInfo: { clientId: "id", clientSecret: "fixture-mcp-client-value" } },
    }),
  )
  const planted = [
    "fixture-loginom-api-value",
    "fixture-loginom-pass-value",
    "fixture-oauth-access-value",
    "fixture-oauth-refresh-value",
    "fixture-provider-key-value",
    "fixture-mcp-token-value",
    "fixture-mcp-client-value",
    "fixture-sidecar-value",
  ]
  // Echoes under neutral keys, so only known values can catch them.
  const echo = planted.flatMap((value) => [value, encodeURIComponent(`q=${value}&`), JSON.stringify({ nested: value })])
  const hosts = [
    "proxy http://10.1.2.3:8080/api",
    "open https://loginom.corp.local/app",
    "stand https://app.loginom.ai/app/",
    "connect ECONNREFUSED 192.168.5.6:3128",
    "upload /fixture-person/input.csv",
    "bucket https://corp-data.s3.amazonaws.com/x",
    "tenant https://corp-tenant.azure.com/x",
    "model https://bedrock-runtime.us-east-1.amazonaws.com/model",
    "model https://fixture-res.openai.azure.com/openai",
  ]
  const target = attemptDir(p.runtime, "ses_target", "a1")
  put(
    join(target, "execution-events.jsonl"),
    [...echo, ...hosts].map((text) => JSON.stringify({ phase: "node_step_completed", text })).join("\n") + "\n",
  )
  put(join(target, "session.json"), JSON.stringify({ sessionId: "dock-1" }))
  put(join(p.runtime, "diagnostics", sha("dock:dock-1"), "events.jsonl"), JSON.stringify({ event: "tool.end", output: echo.join(" ") }) + "\n")
  put(join(attemptDir(p.runtime, "ses_other", "b1"), "execution-events.jsonl"), '{"text":"other-session-marker"}\n')
  put(join(p.logs, "run", "main.log"), [...echo, ...hosts].join("\n") + "\n")
  const chat = {
    info: { id: "ses_target", title: "fixture chat" },
    messages: [{ info: { id: "m1", role: "user" }, parts: [{ type: "text", text: [...echo, ...hosts].join(" ") }] }],
  }

  // Without a codec the stored connection cannot prime redaction; say so.
  expect((await profileSecrets({ loginom: p.loginom })).status).toBe("unavailable")
  const known = await profileSecrets({ loginom: p.loginom, data: p.data, codec: credentials("linux"), extra: ["fixture-sidecar-value"] })
  expect(known.status).toBe("ok")
  const { zip, manifest } = await buildDiagnosticsArchive({
    runtime: p.runtime,
    sessionID: "ses_target",
    chat,
    logs: [{ dir: p.logs, prefix: "desktop" }],
    knownSecrets: known.secrets,
    secretsRetiredAt: known.retiredAt,
    users: known.users,
    manifest: { version: "fixture" },
  })
  const archive = await unpack(zip)
  const bytes = Buffer.concat([...archive.files].flatMap(([name, data]) => [Buffer.from(name), Buffer.from(data)]))
  const all = bytes.toString("utf8")
  for (const value of planted)
    for (const variant of [value, encodeURIComponent(value), Buffer.from(value).toString("base64")]) {
      expect(bytes.includes(Buffer.from(variant))).toBe(false)
      expect(Buffer.from(zip).includes(Buffer.from(variant))).toBe(false)
    }
  for (const internal of ["10.1.2.3", "loginom.corp.local", "192.168.5.6", "fixture-person", "other-session-marker", "corp-data.s3", "corp-tenant"])
    expect(all).not.toContain(internal)
  expect(all).toContain("https://app.loginom.ai/app/")
  expect(all).toContain("https://bedrock-runtime.us-east-1.amazonaws.com/model")
  expect(all).toContain("https://fixture-res.openai.azure.com/openai")
  expect(all).toContain("http://host-")
  expect(all).toContain("/[user]/input.csv")
  expect(manifest.selection).toBe("session")
  const included = manifest.files.filter((file: any) => file.status === "included").map((file: any) => file.name).sort()
  expect(included).toEqual(
    [
      "chat/session.json",
      "desktop/run/main.log",
      `runtime/diagnostics/${sha("dock:dock-1")}/events.jsonl`,
      `runtime/generations/1/chats/${sha("ses_target")}/attempts/a1/execution-events.jsonl`,
      `runtime/generations/1/chats/${sha("ses_target")}/attempts/a1/session.json`,
    ].sort(),
  )
  for (const file of manifest.files.filter((file: any) => file.status === "included") as any[])
    expect(file).toMatchObject({ size: archive.files.get(file.name)!.length, sha256: sha(archive.files.get(file.name)!) })
})

test("profile secrets include every connection generation, not only the active one", async () => {
  const p = profile()
  const store = connectionStore(join(p.loginom, "connection"), credentials("linux"))
  const accounts = [
    { username: "fixture-account-a", apiKey: "fixture-key-of-a", password: "fixture-pass-of-a" },
    { username: "fixture-account-b", apiKey: "fixture-key-of-b", password: "fixture-pass-of-b" },
  ]
  for (const [i, account] of accounts.entries()) {
    await store.stage({ generation: i + 1, revision: 1, url: "https://app.loginom.ai", ...account })
    await store.activate(i + 1)
  }
  const known = await profileSecrets({ loginom: p.loginom, codec: credentials("linux") })
  expect(known.status).toBe("ok")
  expect(known.secrets).toEqual(expect.arrayContaining(accounts.flatMap((item) => [item.apiKey, item.password])))
  expect(known.users).toEqual(expect.arrayContaining(accounts.map((item) => item.username)))
  // An unreadable generation keeps the others and is reported, never silently "ok".
  put(join(p.loginom, "connection", "generations", "3.json"), "{not a record")
  const partial = await profileSecrets({ loginom: p.loginom, codec: credentials("linux") })
  expect(partial.status).toBe("unavailable")
  expect(partial.secrets).toEqual(expect.arrayContaining(["fixture-pass-of-a", "fixture-pass-of-b"]))
})

test("a linked active connection without generations is reported, never silently skipped", async () => {
  const p = profile()
  const directory = join(p.loginom, "connection")
  const store = connectionStore(directory, credentials("linux"))
  await store.stage({ generation: 1, revision: 1, url: "https://app.loginom.ai", username: "fixture-linked", apiKey: "fixture-linked-key", password: "fixture-linked-pass" })
  await store.activate(1)
  // Only the active record remains, and it is a link to a copy elsewhere.
  rmSync(join(directory, "generations", "1.json"))
  mkdirSync(join(p.root, "elsewhere"), { mode: 0o700 })
  renameSync(join(directory, "connection.json"), join(p.root, "elsewhere", "connection.json"))
  symlinkSync(join(p.root, "elsewhere", "connection.json"), join(directory, "connection.json"))
  const known = await profileSecrets({ loginom: p.loginom, codec: credentials("linux") })
  expect(known.status).toBe("unavailable")
})

test("masks a login only as a whole token and keeps generic logins and chat roles", async () => {
  const p = profile()
  const chat = {
    info: { id: "ses_login" },
    messages: [{ info: { id: "m1", role: "user" }, parts: [{ type: "text", text: "upload /ivan/input.csv by ivan for ivanov, users list" }] }],
  }
  const { zip } = await buildDiagnosticsArchive({ runtime: p.runtime, sessionID: "ses_login", chat, users: ["ivan", "user"] })
  const text = (await unpack(zip)).text("chat/session.json")
  expect(text).toContain('"role":"user"')
  expect(text).toContain("upload /[user]/input.csv by [user] for ivanov, users list")
})

// LAB-2380 п. 2: Linux Desktop erases the secrets of older generations (SEC-01), so they no longer prime redaction. A
// source that may have been written before then is omitted instead of exported with them unmasked. The Desktop codec
// reaches Secret Service through a stand-in `secret-tool`, never the user's keyring; Secret Service exists only on Linux.
test.skipIf(process.platform !== "linux")("LOG-01: logs from before older generations lost their secrets stay out of the archive", async () => {
  const p = profile()
  const directory = join(p.loginom, "connection")
  const environment = { PATH: process.env.PATH, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }
  Object.assign(process.env, (await secretTool(join(p.root, "keyring"))).environment)
  try {
    // A profile of an earlier Desktop: plaintext generations, the first with the previous password.
    const legacy = connectionStore(directory, cliCredentials("linux"))
    for (const [generation, password] of [[1, "fixture-previous-pass"], [2, "fixture-current-pass"]] as const) {
      await legacy.stage({ generation, revision: generation, url: "https://app.loginom.ai", username: "fixture-person", apiKey: "", password })
      await legacy.activate(generation)
    }
    put(join(p.logs, "run-1", "main.log"), "signed in with fixture-previous-pass, then fixture-current-pass\n")
    const codec = cliCredentials("linux", { root: p.loginom, resources: p.root, desktop: true })
    expect((await profileSecrets({ loginom: p.loginom, codec })).secrets).toContain("fixture-previous-pass")

    await connectionStore(directory, codec).protectDesktopCredentials()
    await Bun.sleep(20)
    appendFileSync(join(p.logs, "run-1", "main.log"), "still running after the erase\n")
    put(join(p.logs, "run-2", "main.log"), "signed in with fixture-current-pass\n")
    const known = await profileSecrets({ loginom: p.loginom, codec })
    expect(known.status).toBe("ok")
    expect(known.secrets).toEqual(["fixture-current-pass"])

    const { zip, manifest } = await buildDiagnosticsArchive({
      logs: [{ dir: p.logs, prefix: "desktop" }],
      knownSecrets: known.secrets,
      users: known.users,
      secretsRetiredAt: known.retiredAt,
    })
    const archive = await unpack(zip)
    const bytes = Buffer.concat([...archive.files].flatMap(([name, data]) => [Buffer.from(name), Buffer.from(data)]))
    for (const value of ["fixture-previous-pass", "fixture-current-pass"]) expect(bytes.includes(Buffer.from(value))).toBe(false)
    expect(manifest.files).toContainEqual(expect.objectContaining({ name: "desktop/run-1/main.log", status: "omitted", reason: "retired-secret" }))
    // A log begun afterwards is exported masked where the filesystem records when a file was created.
    if (statSync(join(p.logs, "run-2", "main.log")).birthtimeMs > 0)
      expect(archive.text("desktop/run-2/main.log")).toBe("signed in with [redacted]\n")
  } finally {
    for (const [key, value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[key]
      if (value !== undefined) process.env[key] = value
    }
  }
})

// Owner, 30.11: the erase time moves only when a saved secret is lost. Saving the same password again keeps the logs of
// the current run in the archive; a new password hides those begun before it.
test.skipIf(process.platform !== "linux")("LOG-01: the erase time moves only when a saved password is lost", async () => {
  const p = profile()
  const environment = { PATH: process.env.PATH, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }
  Object.assign(process.env, (await secretTool(join(p.root, "keyring"))).environment)
  try {
    const codec = cliCredentials("linux", { root: p.loginom, resources: p.root, desktop: true })
    const store = connectionStore(join(p.loginom, "connection"), codec)
    const save = async (generation: number, username: string, password: string) => {
      await store.stage({ generation, revision: generation, url: "https://app.loginom.ai", username, apiKey: "", password })
      await store.activate(generation)
    }
    const archive = async () => {
      const known = await profileSecrets({ loginom: p.loginom, codec })
      const { zip, manifest } = await buildDiagnosticsArchive({
        logs: [{ dir: p.logs, prefix: "desktop" }],
        knownSecrets: known.secrets,
        secretsRetiredAt: known.retiredAt,
        users: known.users,
      })
      const files = (await unpack(zip)).files
      const bytes = Buffer.concat([...files].flatMap(([name, data]) => [Buffer.from(name), Buffer.from(data)]))
      return { known, files, manifest, bytes }
    }
    await save(1, "fixture-first-login", "fixture-kept-pass")
    put(join(p.logs, "run-1", "main.log"), "fixture-first-login signed in with fixture-kept-pass\n")
    await Bun.sleep(20)

    // The same password under another login: the erased generation's login is still masked.
    await save(2, "fixture-second-login", "fixture-kept-pass")
    const same = await archive()
    expect(same.known.retiredAt).toBeUndefined()
    expect(new TextDecoder().decode(same.files.get("desktop/run-1/main.log"))).toBe("[user] signed in with [redacted]\n")

    await save(3, "fixture-second-login", "fixture-new-pass")
    const changed = await archive()
    expect(changed.known.retiredAt).toBeGreaterThan(0)
    expect(changed.known.secrets).toEqual(["fixture-new-pass"])
    expect(changed.bytes.includes(Buffer.from("fixture-kept-pass"))).toBe(false)
    expect(changed.manifest.files).toContainEqual(expect.objectContaining({ name: "desktop/run-1/main.log", reason: "retired-secret" }))
  } finally {
    for (const [key, value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[key]
      if (value !== undefined) process.env[key] = value
    }
  }
})

test("reading profile secrets creates nothing in a missing profile", async () => {
  const p = profile()
  const known = await profileSecrets({ loginom: p.loginom, data: p.data, codec: credentials("linux") })
  expect(known).toEqual({ secrets: [], users: [], status: "ok", retiredAt: undefined })
  expect(existsSync(p.loginom)).toBe(false)
  expect(existsSync(p.data)).toBe(false)
})

test("keeps a 2 MiB tail per file from a complete event and the archive within 20 MiB", async () => {
  const p = profile()
  const line = JSON.stringify({ event: "filler", text: "x".repeat(1000) }) + "\n"
  const journal = join(attemptDir(p.runtime, "ses_big", "a1"), "execution-events.jsonl")
  put(journal, line.repeat(3200) + '{"event":"latest-failure"}\n')
  for (let i = 0; i < 12; i++) put(join(p.logs, `run/${i}.log`), `log ${i}\n`.repeat(330_000))
  const chat = {
    info: { id: "ses_big" },
    messages: Array.from({ length: 40 }, (_, i) => ({ info: { id: `m${i}` }, parts: [{ type: "text", text: `${i}:` + "y".repeat(100_000) }] })),
  }
  const { zip, manifest } = await buildDiagnosticsArchive({ runtime: p.runtime, sessionID: "ses_big", chat, logs: [{ dir: p.logs, prefix: "desktop" }] })
  const archive = await unpack(zip)
  expect(zip.length).toBeLessThanOrEqual(DIAGNOSTICS_LIMITS.archiveBytes)
  expect(DIAGNOSTICS_LIMITS).toMatchObject({ fileBytes: 2 * 1024 * 1024, archiveBytes: 20 * 1024 * 1024 })
  const total = [...archive.files.values()].reduce((sum, data) => sum + data.length, 0)
  expect(total).toBeLessThanOrEqual(DIAGNOSTICS_LIMITS.archiveBytes)
  const name = `runtime/generations/1/chats/${sha("ses_big")}/attempts/a1/execution-events.jsonl`
  const events = archive.text(name).trim().split("\n").map((row) => JSON.parse(row))
  expect(archive.files.get(name)!.length).toBeLessThanOrEqual(DIAGNOSTICS_LIMITS.fileBytes)
  expect(events.at(-1)).toEqual({ event: "latest-failure" })
  expect(manifest.files.find((file: any) => file.name === name)).toMatchObject({ status: "included", truncated: true })
  // The chat keeps its newest complete messages.
  const kept = JSON.parse(archive.text("chat/session.json")).messages
  expect(kept.at(-1).info.id).toBe("m39")
  expect(kept.length).toBeLessThan(40)
  expect(manifest.files.find((file: any) => file.name === "chat/session.json")).toMatchObject({ status: "included", truncated: true })
  expect(manifest.files.some((file: any) => file.reason === "archive-budget")).toBe(true)
})

test("drops lower-priority sources first when the archive budget is short", async () => {
  const p = profile()
  const kib = (n: number, tag: string) => JSON.stringify({ tag, text: "z".repeat(n * 1024) }) + "\n"
  const attempt = attemptDir(p.runtime, "ses_order", "a1")
  put(join(attempt, "execution-events.jsonl"), kib(200, "attempt"))
  put(join(attempt, "session.json"), JSON.stringify({ sessionId: "dock-order" }))
  put(join(p.runtime, "diagnostics", sha("dock:dock-order"), "events.jsonl"), kib(100, "diagnostics"))
  put(join(p.runtime, "startup-failures.jsonl"), kib(100, "startup"))
  for (let i = 0; i < 2; i++) put(join(p.logs, `run/${i}.log`), "l".repeat(50 * 1024) + "\n")
  for (let i = 2; i < 6; i++) put(join(p.logs, `run/${i}.log`), "l".repeat(200 * 1024) + "\n")
  const chat = { info: { id: "ses_order" }, messages: [{ info: { id: "m1" }, parts: [{ type: "text", text: "c".repeat(100 * 1024) }] }] }
  const { manifest } = await buildDiagnosticsArchive({
    runtime: p.runtime,
    sessionID: "ses_order",
    chat,
    logs: [{ dir: p.logs, prefix: "desktop" }],
    limits: { fileBytes: 256 * 1024, archiveBytes: 1024 * 1024 + 520 * 1024 },
  })
  const status = (name: string) => manifest.files.find((file: any) => file.name === name)?.status
  expect(status(`runtime/generations/1/chats/${sha("ses_order")}/attempts/a1/execution-events.jsonl`)).toBe("included")
  expect(status("chat/session.json")).toBe("included")
  expect(status(`runtime/diagnostics/${sha("dock:dock-order")}/events.jsonl`)).toBe("included")
  expect(status("runtime/startup-failures.jsonl")).toBe("included")
  const omitted = manifest.files.filter((file: any) => file.status === "omitted")
  expect(omitted.map((file: any) => file.name).sort()).toEqual(
    Array.from({ length: 6 }, (_, index) => `desktop/run/${index}.log`),
  )
  for (const file of omitted) expect(file.reason).toBe("archive-budget")
})

// LAB-1776: Desktop keeps a directory per run; the archive takes the current and the previous run only.
test("a source limited to runs keeps the newest run directories only", async () => {
  const p = profile()
  const stamps = Array.from({ length: 8 }, (_, i) => `20261116T23${String(i).padStart(2, "0")}00`)
  for (const stamp of stamps) put(join(p.logs, stamp, "main.log"), `run ${stamp}\n`)
  put(join(p.logs, "session"), stamps[7])
  const { files, manifest } = await unpack((await buildDiagnosticsArchive({ logs: [{ dir: p.logs, prefix: "desktop", runs: 2 }] })).zip)
  const names = ["desktop/20261116T230700/main.log", "desktop/20261116T230600/main.log"]
  expect(manifest.files.map((file: any) => file.name).sort()).toEqual([...names].sort())
  expect([...files.keys()].filter((name) => name !== "manifest.json").sort()).toEqual([...names].sort())
})

test("attaches crash dumps unchanged only on explicit request", async () => {
  const p = profile()
  const dump = Buffer.concat([Buffer.from("MDMP"), Buffer.from([0, 1, 2, 255]), Buffer.from("raw-memory")])
  put(join(p.root, "crash", "pending", "a.dmp"), "")
  writeFileSync(join(p.root, "crash", "pending", "a.dmp"), dump)
  const sources = { runtime: p.runtime, logs: [{ dir: join(p.root, "crash"), prefix: "crashpad" }] }
  const off = await buildDiagnosticsArchive(sources)
  expect((await unpack(off.zip)).files.has("crashpad/pending/a.dmp")).toBe(false)
  expect(off.manifest.attachDumps).toBe(false)
  expect(off.manifest.files.find((file: any) => file.name === "crashpad/pending/a.dmp")).toMatchObject({
    status: "omitted",
    reason: "unreadable-or-not-redactable",
  })
  const on = await buildDiagnosticsArchive({ ...sources, attachDumps: true })
  const archive = await unpack(on.zip)
  expect(Buffer.from(archive.files.get("crashpad/pending/a.dmp")!)).toEqual(dump)
  expect(on.manifest.attachDumps).toBe(true)
  expect(on.manifest.files.find((file: any) => file.name === "crashpad/pending/a.dmp")).toMatchObject({
    status: "included",
    kind: "crash-dump",
    redacted: false,
    sha256: sha(dump),
  })
})

// Review #1075 (LAB-1553): every check reads the raw bytes of the archive.
async function archiveBytes(input: { lines: string[]; knownSecrets?: string[] }) {
  const p = profile()
  put(join(p.logs, "run", "main.log"), input.lines.join("\n") + "\n")
  put(
    join(attemptDir(p.runtime, "ses_review", "a1"), "execution-events.jsonl"),
    input.lines.map((text) => JSON.stringify({ phase: "node_step_completed", text })).join("\n") + "\n",
  )
  const { zip } = await buildDiagnosticsArchive({
    runtime: p.runtime,
    sessionID: "ses_review",
    logs: [{ dir: p.logs, prefix: "desktop" }],
    knownSecrets: input.knownSecrets ?? [],
    secretsRetiredAt: undefined,
  })
  const archive = await unpack(zip)
  return Buffer.concat([Buffer.from(zip), ...[...archive.files].flatMap(([name, data]) => [Buffer.from(name), Buffer.from(data)])])
}
const expectAbsent = (bytes: Buffer, values: string[]) => {
  for (const value of values) expect({ value, found: bytes.includes(Buffer.from(value)) }).toEqual({ value, found: false })
}

test("P1: bare proxy authorities, public IPv4 and global IPv6 are masked", async () => {
  const bytes = await archiveBytes({
    lines: [
      "system proxy: applied proxy.corp.example:3128",
      JSON.stringify({ proxy: "proxy.company.ru:3128" }),
      "connect 203.0.113.5:8080",
      "connect [2001:db8:85a3::8a2e:370:7334]:443 and 2001:db8::7",
      "trace at logging.ts:42:5, time 12:30:45, mac aa:bb:cc:dd:ee:ff, loopback 127.0.0.1:3000 and [::1]:9",
      "stand app.loginom.ai:443",
    ],
  })
  expectAbsent(bytes, ["proxy.corp.example", "proxy.company.ru", "203.0.113.5", "2001:db8:85a3", "2001:db8::7"])
  const text = bytes.toString("utf8")
  for (const kept of ["logging.ts:42:5", "12:30:45", "aa:bb:cc:dd:ee:ff", "127.0.0.1:3000", "[::1]:9", "app.loginom.ai:443"])
    expect(text).toContain(kept)
  expect(text).toMatch(/applied host-[0-9a-f]{8}:3128/)
})

test("short known values do not erase ordinary text from the diagnostics archive", async () => {
  const bytes = await archiveBytes({ lines: ["query accepted"], knownSecrets: ["q", "qu", "que"] })
  expect(bytes.toString("utf8")).toContain("query accepted")
})

test("P2.1: known values are masked in base64, base64url, double JSON and form encodings", async () => {
  const values = ["S3cretPw!", 'a"b\\c9x', "p ss!word", "url?safe>>key~"]
  const bytes = await archiveBytes({
    knownSecrets: values,
    lines: values.flatMap((value) => {
      const json = JSON.stringify(value).slice(1, -1)
      return [
        `b64 ${Buffer.from(value).toString("base64")}`,
        `b64url ${Buffer.from(value).toString("base64url")}`,
        `json2 ${JSON.stringify(json).slice(1, -1)}`,
        `form ${new URLSearchParams({ v: value }).toString().slice(2)}`,
      ]
    }),
  })
  expectAbsent(bytes, ["UzNjcmV0UHch", 'a\\\\\\"b\\\\\\\\c9x', "p+ss%21word"])
  for (const value of values)
    expectAbsent(bytes, [
      Buffer.from(value).toString("base64").replace(/=+$/, ""),
      Buffer.from(value).toString("base64url"),
      JSON.stringify(JSON.stringify(value).slice(1, -1)).slice(1, -1),
      new URLSearchParams({ v: value }).toString().slice(2),
    ])
})

test("known secret case variants are masked in the archived log and chat", async () => {
  const p = profile()
  const encoded = Buffer.from("FixtureEncodedValue").toString("base64")
  const value = `qz7.known+VALUE qz7.known ExistingValue cASE+VALUE%21 ${encoded}`
  const expected = "[redacted] qz7.known [redacted] [redacted] [redacted]"
  put(join(p.logs, "run", "main.log"), value + "\n")
  const { zip } = await buildDiagnosticsArchive({
    logs: [{ dir: p.logs, prefix: "desktop" }],
    chat: { messages: [{ role: "user", text: value }] },
    knownSecrets: ["QZ7.Known+Value", "ExistingValue", "Case Value!", "FixtureEncodedValue", encoded.slice(0, 8).toLowerCase()],
    secretsRetiredAt: undefined,
  })
  const archive = await unpack(zip)
  expect([
    archive.text("desktop/run/main.log").trimEnd(),
    JSON.parse(archive.text("chat/session.json")).messages[0].text,
  ]).toEqual([expected, expected])
})

test.each(["chat", "manifest"])("known secret case masks keep %s JSON syntax", async (entry) => {
  const { zip } = await buildDiagnosticsArchive({
    chat: entry === "chat" ? { messages: [{ role: "user", text: "QZ7CASETEXT", quoted: 'literal "QZ7CASETEXT"' }] } : undefined,
    manifest: entry === "manifest" ? { note: "QZ7CASETEXT", nested: { examples: ["QZ7CASETEXT"] } } : undefined,
    knownSecrets: ['"qz7casetext"'],
    secretsRetiredAt: undefined,
  })
  const archive = await unpack(zip)
  if (entry === "chat")
    expect(JSON.parse(archive.text("chat/session.json")).messages).toEqual([
      { role: "user", text: "QZ7CASETEXT", quoted: "literal [redacted]" },
    ])
  else {
    expect(archive.manifest.note).toBe("QZ7CASETEXT")
    expect(archive.manifest.nested.examples).toEqual(["QZ7CASETEXT"])
  }
})

test("known secret case masks cover the original overlapping spans", async () => {
  const p = profile()
  const evidence = "ABcdeFG ordinary qz7case"
  put(join(p.logs, "run", "main.log"), evidence + "\n")
  put(join(p.logs, "run", "native.jsonl"), JSON.stringify({ text: evidence }) + "\n")
  put(join(p.logs, "run", "native.json"), JSON.stringify({ text: evidence }))
  const { zip } = await buildDiagnosticsArchive({
    logs: [{ dir: p.logs, prefix: "desktop" }],
    chat: { messages: [{ role: "assistant", text: evidence }] },
    knownSecrets: ["ABCDE", "cdeFG"],
    secretsRetiredAt: undefined,
  })
  const archive = await unpack(zip)
  const chat = JSON.parse(archive.text("chat/session.json"))
  const masked = "[redacted][redacted] ordinary qz7case"
  expect(chat.messages[0].text).toBe(masked)
  expect(JSON.parse(archive.text("desktop/run/native.json")).text).toBe(masked)
  expect(JSON.parse(archive.text("desktop/run/native.jsonl")).text).toBe(masked)
  expect(archive.text("desktop/run/main.log")).toBe(masked + "\n")
})

test("known secret case masks compare the decoded Base64 and Base64URL secret", async () => {
  const p = profile()
  const case64 = Buffer.from("éXAMPLE/echo?").toString("base64")
  const case64url = Buffer.from("éXAMPLE/echo?").toString("base64url")
  const unrelated = case64.toLowerCase()
  const evidence = `pre${case64} suffix ${case64url} ${unrelated}`
  put(join(p.logs, "run", "main.log"), evidence + "\n")
  const { zip } = await buildDiagnosticsArchive({
    logs: [{ dir: p.logs, prefix: "desktop" }],
    chat: { messages: [{ role: "user", text: evidence }] },
    knownSecrets: ["Éxample/echo?"],
    secretsRetiredAt: undefined,
  })
  const archive = await unpack(zip)
  const masked = `pre[redacted] suffix [redacted] ${unrelated}`
  expect(archive.text("desktop/run/main.log")).toBe(masked + "\n")
  expect(JSON.parse(archive.text("chat/session.json")).messages[0].text).toBe(masked)
})

test("known numeric secrets are masked in the ZIP and its JSON stays valid", async () => {
  const p = profile()
  const evidence = { amount: 70013825, larger: 1700138259, partial: 7001382, output_tokens: 70013825, scale: 1e24 }
  const embedded = '{"amount":7.0013825e7,"partial":7001382,"id":9007199254740993}'
  const row = { ...evidence, embedded }
  const expected = { amount: "[redacted]", larger: "[redacted]", partial: 7001382, output_tokens: "[redacted]", scale: "[redacted]" }
  put(join(p.logs, "run", "main.log"), "observed 70013825 and 7001382\n")
  put(join(p.logs, "run", "native.json"), JSON.stringify(row))
  put(join(p.logs, "run", "native.jsonl"), JSON.stringify(row).replace('"amount":70013825', '"amount":7.0013825e7') + "\n")
  const { zip } = await buildDiagnosticsArchive({
    logs: [{ dir: p.logs, prefix: "desktop" }],
    chat: { messages: [{ role: "user", ...row }] },
    manifest: { measurements: evidence },
    knownSecrets: ["70013825", "1E+24", "9007199254740993"],
    secretsRetiredAt: undefined,
  })
  const archive = await unpack(zip)
  expect(archive.text("desktop/run/main.log")).toBe("observed [redacted] and 7001382\n")
  expect(archive.manifest.measurements).toEqual(expected)
  const chat = JSON.parse(archive.text("chat/session.json")).messages[0]
  for (const item of [chat, JSON.parse(archive.text("desktop/run/native.json")), JSON.parse(archive.text("desktop/run/native.jsonl"))]) {
    expect(item).toMatchObject(expected)
    expect(JSON.parse(item.embedded)).toEqual({ amount: "[redacted]", partial: 7001382, id: "[redacted]" })
  }
})

test("archive proxy masking keeps the original plain and JSON start-of-value behavior", async () => {
  const p = profile()
  put(join(p.logs, "run", "main.log"), "proxy.company.ru:3128\nproxy: proxy.company.ru:3128\n")
  put(join(p.logs, "run", "native.json"), JSON.stringify({ proxy: "proxy.company.ru:3128" }))
  const { zip } = await buildDiagnosticsArchive({ logs: [{ dir: p.logs, prefix: "desktop" }] })
  const archive = await unpack(zip)
  expect(archive.text("desktop/run/main.log")).toMatch(/^proxy\.company\.ru:3128\nproxy: host-[0-9a-f]{8}:3128\n$/)
  expect(JSON.parse(archive.text("desktop/run/native.json")).proxy).toMatch(/^host-[0-9a-f]{8}:3128$/)
})

test("P2.2: URL user info is removed for every scheme and the host is masked", async () => {
  const bytes = await archiveBytes({
    lines: ["proxy socks5://alice:S3cretPw@proxy.company.ru:1080", "db postgres://svc:Pg-Pass-77@10.9.8.7:5432/app"],
  })
  expectAbsent(bytes, ["alice", "S3cretPw", "proxy.company.ru", "svc:", "Pg-Pass-77", "10.9.8.7"])
  expect(bytes.toString("utf8")).toMatch(/socks5:\/\/\[redacted\]@host-[0-9a-f]{8}:1080/)
})

test("P2.3: the Dock configuration api_key is a known value", async () => {
  const p = profile()
  put(join(p.root, "dock", "config.json"), JSON.stringify({ api_key: "fixture-dock-api-value", account: "loginom-dock" }))
  put(join(p.root, "dock", "profiles", "hermes-user.json"), JSON.stringify({ api_key: "fixture-hermes-api-value" }))
  const known = await profileSecrets({ dockHome: join(p.root, "dock") })
  expect(known.secrets).toEqual(expect.arrayContaining(["fixture-dock-api-value", "fixture-hermes-api-value"]))
  const bytes = await archiveBytes({
    knownSecrets: known.secrets,
    lines: ["echo fixture-dock-api-value", "echo fixture-hermes-api-value"],
  })
  expectAbsent(bytes, ["fixture-dock-api-value", "fixture-hermes-api-value"])
})

test("diagnostics retains the journal containing a credential-bearing URL", async () => {
  const p = profile()
  const fakeKey = `AIza${"A".repeat(35)}`
  put(join(p.logs, "run", "main.log"), [
    "starting fixture",
    `request https://app.loginom.ai/app/?key=${fakeKey}&page=2&access_token=fixture-query-bearer#event`,
    "finished fixture",
  ].join("\n"))
  const { zip } = await buildDiagnosticsArchive({ logs: [{ dir: p.logs, prefix: "desktop" }] })
  const archive = await unpack(zip)
  const text = archive.text("desktop/run/main.log")
  for (const context of ["starting fixture", "finished fixture", "page=2"]) expect(text).toContain(context)
  expect(text).toContain("key=%5Bredacted%5D&page=2&access_token=%5Bredacted%5D#event")
  expect(text).not.toContain("fixture-query-bearer")
  expect(text).not.toContain(fakeKey)
})
