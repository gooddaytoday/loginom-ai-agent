#!/usr/bin/env node
import crypto from "node:crypto"
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { safeStudioLogin } from "./studio-safe-login.mjs"

export const PERMANENT_ACCOUNT_SPECS = Object.freeze([
  { username: "qa-r6", group: "qa", role: "designer", testable: false, label: "Проверяющий Studio (runner-6)" },
  { username: "qa-r6-2", group: "qa", role: "designer", testable: false, label: "Проверяющий Studio · r6-2 (runner-6)" },
  { username: "qa-r6-3", group: "qa", role: "designer", testable: false, label: "Проверяющий Studio · r6-3 (runner-6)" },
  { username: "qa-r7", group: "qa", role: "designer", testable: false, label: "Проверяющий Studio · 3 (runner-7)" },
  { username: "qa-r8", group: "qa", role: "designer", testable: false, label: "Проверяющий Studio · 2 (runner-8)" },
  { username: "qa-r10", group: "qa", role: "designer", testable: false, label: "Проверяющий Studio · 4 (runner-10)" },
  { username: "map-openai-r6", group: "map-openai", role: "designer", testable: true, label: "Исследователь Studio (runner-6)" },
  { username: "map-openai-r5", group: "map-openai", role: "designer", testable: true, label: "Исследователь Studio · 2 (runner-5)" },
  { username: "map-gemini-r2", group: "map-gemini", role: "designer", testable: true, label: "Исследователь Studio — Gemini Neon (runner-2)" },
  { username: "map-gemini-work", group: "map-gemini", role: "designer", testable: true, label: "Исследователь Studio — Gemini Neon · 2 (work)" },
])

const SYSTEM_ACCOUNTS = new Set(["admin", "studio-admin", "user", "viewer", "service"])
const PERMANENT_SET = new Set([
  ...SYSTEM_ACCOUNTS,
  ...PERMANENT_ACCOUNT_SPECS.map((spec) => spec.username),
])

const VALID_ACTIONS = new Set(["inspect", "ensure-user", "delete-user", "close-idle-session"])
const USERNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/

export function roleFlags(role) {
  if (role === "designer") {
    return {
      IsAdmin: false,
      IsDesigner: true,
      IsViewer: true,
      AllowPublish: true,
      UseGlobalFileStorage: false,
      SchedulerFullAccess: false,
      Blocked: false,
    }
  }
  if (role === "viewer") {
    return {
      IsAdmin: false,
      IsDesigner: false,
      IsViewer: true,
      AllowPublish: false,
      UseGlobalFileStorage: false,
      SchedulerFullAccess: false,
      Blocked: false,
    }
  }
  if (role === "admin") {
    return {
      IsAdmin: true,
      IsDesigner: true,
      IsViewer: true,
      AllowPublish: true,
      UseGlobalFileStorage: false,
      SchedulerFullAccess: true,
      Blocked: false,
    }
  }
  throw new Error(`INVALID_ROLE:${role}`)
}

export function isProtectedPermanentUser(username) {
  return PERMANENT_SET.has(String(username || "").toLowerCase())
}

function normalizeLocalUrl(raw) {
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error("INVALID_URL:parse")
  }
  if (
    parsed.protocol !== "http:" ||
    !["127.0.0.1", "localhost"].includes(parsed.hostname) ||
    parsed.pathname !== "/app/" ||
    parsed.username ||
    parsed.password ||
    parsed.hash
  ) {
    throw new Error("INVALID_URL:must_be_local_http_app")
  }
  return `http://${parsed.host}/app/`
}

export function adminNavigationUrl(raw) {
  return `${normalizeLocalUrl(raw)}?testable=true`
}

export function parseCliArgs(argv) {
  const args = Array.from(argv)
  const action = args.shift()
  if (!VALID_ACTIONS.has(action)) {
    throw new Error(`INVALID_ACTION:${action ?? ""}`)
  }
  const out = {
    action,
    url: normalizeLocalUrl(process.env.STUDIO_USERS_DEFAULT_URL || "http://127.0.0.1:18500/app/"),
    adminFile: process.env.STUDIO_USERS_ADMIN_FILE || "",
    username: "",
    role: "designer",
    passwordOut: "",
    session: "",
    testable: false,
    rotate: false,
    forcePermanent: false,
  }
  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i]
    if (flag === "--testable") {
      out.testable = true
      continue
    }
    if (flag === "--rotate") {
      out.rotate = true
      continue
    }
    if (flag === "--force-permanent") {
      out.forcePermanent = true
      continue
    }
    const val = args[i + 1]
    if (val === undefined) throw new Error(`MISSING_VALUE:${flag}`)
    if (flag === "--url") out.url = normalizeLocalUrl(val)
    else if (flag === "--admin-file") out.adminFile = val
    else if (flag === "--username") {
      if (!USERNAME_RE.test(val)) throw new Error(`INVALID_USERNAME:${val}`)
      out.username = val
    } else if (flag === "--role") {
      roleFlags(val)
      out.role = val
    } else if (flag === "--password-out") out.passwordOut = val
    else if (flag === "--session") out.session = val
    else throw new Error(`UNKNOWN_FLAG:${flag}`)
    i += 1
  }
  if (["ensure-user", "delete-user", "close-idle-session"].includes(action) && !out.username) {
    throw new Error("MISSING_USERNAME")
  }
  if (action === "close-idle-session" && !out.session) {
    throw new Error("MISSING_SESSION")
  }
  if (action === "ensure-user" && out.rotate && !out.passwordOut) {
    throw new Error("PASSWORD_OUT_REQUIRED")
  }
  return out
}

export function stagePrivateConfig(filePath, { url, testable, username, password }) {
  const normalized = normalizeLocalUrl(url)
  const finalUrl = testable ? `${normalized}?testable=true` : normalized
  const resolved = path.resolve(filePath)
  try {
    const st = fs.lstatSync(resolved)
    if (!st.isFile() || st.isSymbolicLink()) {
      throw new Error("PASSWORD_OUT_INVALID_TARGET")
    }
  } catch (err) {
    if (err && err.code !== "ENOENT") throw err
  }
  const dir = path.dirname(resolved)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${resolved}.pending.${process.pid}.${crypto.randomBytes(4).toString("hex")}`
  const fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600)
  try {
    fs.writeFileSync(fd, JSON.stringify({ url: finalUrl, username, password }, null, 2) + "\n", "utf8")
    fs.fsyncSync(fd)
  } catch (err) {
    fs.closeSync(fd)
    fs.rmSync(tmpPath, { force: true })
    throw err
  }
  fs.closeSync(fd)
  fs.chmodSync(tmpPath, 0o600)
  return { resolved, stagedPath: tmpPath }
}

export function commitStagedPrivateConfig(stagedPath, filePath) {
  const resolved = path.resolve(filePath)
  try {
    const st = fs.lstatSync(resolved)
    if (!st.isFile() || st.isSymbolicLink()) {
      throw new Error("PASSWORD_OUT_INVALID_TARGET")
    }
  } catch (err) {
    if (err && err.code !== "ENOENT") throw err
  }
  fs.renameSync(stagedPath, resolved)
}

export function writePrivateConfig(filePath, payload) {
  const { resolved, stagedPath } = stagePrivateConfig(filePath, payload)
  commitStagedPrivateConfig(stagedPath, resolved)
}

function readAdminCredentials(filePath) {
  if (!filePath) throw new Error("ADMIN_FILE_REQUIRED")
  const resolved = path.resolve(filePath)
  const st = fs.lstatSync(resolved)
  if (!st.isFile() || st.isSymbolicLink() || (st.mode & 0o077) !== 0) {
    throw new Error("ADMIN_FILE_NOT_PRIVATE_0600")
  }
  const data = JSON.parse(fs.readFileSync(resolved, "utf8"))
  if (typeof data?.username !== "string" || !data.username || typeof data?.password !== "string" || !data.password) {
    throw new Error("ADMIN_CREDENTIALS_INVALID")
  }
  return { username: data.username, password: data.password }
}

function resolveBrowserRuntime() {
  const require = createRequire(import.meta.url)
  const pwCandidates = [
    process.env.STUDIO_USERS_PLAYWRIGHT_PATH,
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../packages/loginom-runtime/client/node_modules/playwright-core"),
    "playwright-core",
  ].filter(Boolean)

  let playwrightCore
  for (const candidate of pwCandidates) {
    try {
      playwrightCore = require(candidate)
      break
    } catch {}
  }
  if (!playwrightCore?.chromium) throw new Error("PLAYWRIGHT_NOT_FOUND")

  const chromeCandidates = [
    process.env.STUDIO_USERS_BROWSER,
    path.join(os.homedir(), ".cache/ms-playwright/chromium-1246/chrome-linux64/chrome"),
    "/opt/google/chrome/chrome",
  ].filter(Boolean)
  const executablePath = chromeCandidates.find((p) => fs.existsSync(p))
  if (!executablePath) throw new Error("BROWSER_NOT_FOUND")
  return { chromium: playwrightCore.chromium, executablePath }
}

async function withAdminPage(url, adminFile, fn) {
  const credentials = readAdminCredentials(adminFile)
  const { chromium, executablePath } = resolveBrowserRuntime()
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-users-prof-"))
  fs.chmodSync(profileDir, 0o700)
  let context
  try {
    context = await chromium.launchPersistentContext(profileDir, {
      executablePath,
      headless: true,
      args: ["--no-sandbox"],
      timeout: 30_000,
    })
    const page = context.pages()[0] ?? (await context.newPage())
    page.setDefaultTimeout(30_000)
    await page.goto(adminNavigationUrl(url), { timeout: 30_000 })
    await safeStudioLogin(page, credentials, { timeout: 30_000 })
    await page.waitForFunction(
      () => typeof bg !== "undefined" && Boolean(bg.app?.Application?.FInstance?.FServerConnection?.ServerContainer?.Session),
      null,
      { timeout: 30_000 },
    )
    const result = await fn(page)
    await page.evaluate(async () => {
      try {
        const s = bg.app.Application.FInstance.FServerConnection.ServerContainer.FServerConnector.$FSession
        if (s && typeof s.Disconnect === "function") await s.Disconnect()
        window.onpagehide = null
      } catch {}
    })
    return result
  } finally {
    if (context) await context.close().catch(() => {})
    fs.rmSync(profileDir, { recursive: true, force: true })
  }
}

async function opInspect(page) {
  return page.evaluate(async () => {
    const session = await bg.app.Application.FInstance.FServerConnection.ServerContainer.Session
    const curUser = await session.CurrentUser
    if (!(await curUser.IsAdmin)) throw new Error("ADMIN_REQUIRED")

    const ver = await session.Version
    const settings = await cast(await session.Settings, bg.IBGSocketDeductorServerSettings)
    const server = {
      platformEdition: await ver.PlatformEdition,
      expirationDate: await ver.ExpirationDate,
      isWindows: await ver.IsWindows,
      packagePoolSize: await settings.PackagePoolSize,
    }

    const manager = await (await bg.ScopeGetObjectAsync(session, bg.IBGDeductorSessionsManagerContainer)).GetSessionsManager()
    await manager.UpdateSessionInfos()
    const sessions = []
    for (let i = 0; i < (await manager.Count); i += 1) {
      const row = await manager.SessionInfo(i)
      sessions.push({
        name: await row.Name,
        createdAt: await row.CreateTime,
        pendingDisconnect: await row.PendingDisconnect,
        packageCount: await row.Count,
        sessionType: await row.SessionType,
      })
    }

    const users = []
    const collection = await session.GetUsers()
    const enumerator = await collection.GetEnumerator(bg.TBGDeductorUserKinds.dukUser)
    try {
      while (await enumerator.MoveNext()) {
        const u = await cast(await enumerator.Current, bg.IBGDeductorUser)
        users.push({
          name: await u.Name,
          isAdmin: await u.IsAdmin,
          isDesigner: await u.IsDesigner,
          isViewer: await u.IsViewer,
          allowPublish: await u.AllowPublish,
          blocked: await u.Blocked,
          useGlobalFileStorage: await u.UseGlobalFileStorage,
          schedulerFullAccess: await u.SchedulerFullAccess,
          authMode: await u.AuthMode,
        })
      }
    } finally {
      await ReleaseObject(enumerator, true)
    }

    const sharedDirectories = []
    const dirs = await session.GetSharedDirectories()
    const dirEnum = await dirs.GetEnumerator()
    try {
      while (await dirEnum.MoveNext()) {
        const d = await dirEnum.Current
        const perms = []
        const permEnum = await (await d.Permissions).GetEnumerator()
        try {
          while (await permEnum.MoveNext()) {
            const p = await permEnum.Current
            perms.push({ name: await p.Name, userKind: await p.UserKind })
          }
        } finally {
          await ReleaseObject(permEnum, true)
        }
        sharedDirectories.push({ name: await d.Name, permissions: perms })
      }
    } finally {
      await ReleaseObject(dirEnum, true)
    }

    return { server, ownUser: await curUser.Name, sessions, users, sharedDirectories }
  })
}

export async function ensureUserInBrowser({ username, flags, password, rotate, hasPasswordOut }) {
  const session = await bg.app.Application.FInstance.FServerConnection.ServerContainer.Session
  const curUser = await session.CurrentUser
  if (!(await curUser.IsAdmin)) throw new Error("ADMIN_REQUIRED")
  const users = await session.GetUsers()
  const enumerator = await users.GetEnumerator(bg.TBGDeductorUserKinds.dukAll)
  let existing = null
  try {
    while (await enumerator.MoveNext()) {
      const item = await enumerator.Current
      if ((await item.Name).toLowerCase() === username.toLowerCase()) {
        existing = item
        break
      }
    }
  } finally {
    await ReleaseObject(enumerator, true)
  }

  const created = !existing
  const passwordSet = created || rotate
  if (passwordSet && !hasPasswordOut) {
    throw new Error("PASSWORD_OUT_REQUIRED")
  }
  if (!passwordSet && hasPasswordOut) {
    throw new Error("PASSWORD_NOT_SET_USE_ROTATE_TO_REWRITE_CONFIG")
  }
  const user = await cast(
    created ? await users.Add(username, bg.TBGDeductorUserKind.dukUser) : existing,
    bg.IBGDeductorUser,
  )
  // Only switch AuthMode to Local when creating an account or explicitly rotating
  // its password; converting an existing non-local user during a role-only update
  // would reset its credentials without assigning/persisting a replacement.
  if (passwordSet && (await user.AuthMode) !== bg.TBGDeductorUserAuthMode.uamLocal) {
    await user.set_AuthMode(bg.TBGDeductorUserAuthMode.uamLocal)
  }
  if (passwordSet) {
    await user.SetPassword(password)
  }
  for (const [key, value] of Object.entries(flags)) {
    if ((await user[key]) !== value) {
      await user[`set_${key}`](value)
    }
  }
  return {
    created,
    passwordSet,
    user: {
      name: await user.Name,
      isAdmin: await user.IsAdmin,
      isDesigner: await user.IsDesigner,
      isViewer: await user.IsViewer,
      allowPublish: await user.AllowPublish,
      blocked: await user.Blocked,
      useGlobalFileStorage: await user.UseGlobalFileStorage,
      schedulerFullAccess: await user.SchedulerFullAccess,
    },
  }
}

const PRE_MUTATION_ENSURE_ERRORS = [
  "ADMIN_REQUIRED",
  "PASSWORD_OUT_REQUIRED",
  "PASSWORD_NOT_SET_USE_ROTATE_TO_REWRITE_CONFIG",
]

export async function opEnsureUser(page, opts) {
  const flags = roleFlags(opts.role)
  const generatedPassword = crypto.randomBytes(18).toString("base64url")
  const staged = opts.passwordOut
    ? stagePrivateConfig(opts.passwordOut, {
        url: opts.url,
        testable: opts.testable,
        username: opts.username,
        password: generatedPassword,
      })
    : null

  let result
  try {
    result = await page.evaluate(ensureUserInBrowser, {
      username: opts.username,
      flags,
      password: generatedPassword,
      rotate: opts.rotate,
      hasPasswordOut: Boolean(opts.passwordOut),
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (staged) {
      if (PRE_MUTATION_ENSURE_ERRORS.some((code) => msg.includes(code))) {
        fs.rmSync(staged.stagedPath, { force: true })
        throw err
      }
      throw new Error(`${msg} | CREDENTIAL_STAGED_AT:${staged.stagedPath}`)
    }
    throw err
  }

  let configWritten = null
  if (staged) {
    if (!result.passwordSet) {
      fs.rmSync(staged.stagedPath, { force: true })
      throw new Error("PASSWORD_NOT_SET_USE_ROTATE_TO_REWRITE_CONFIG")
    }
    try {
      commitStagedPrivateConfig(staged.stagedPath, staged.resolved)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      throw new Error(`${msg} | CREDENTIAL_STAGED_AT:${staged.stagedPath}`)
    }
    configWritten = opts.passwordOut
  }
  return { action: "ensure-user", role: opts.role, ...result, configWritten }
}

async function opDeleteUser(page, opts) {
  if (isProtectedPermanentUser(opts.username) && !opts.forcePermanent) {
    throw new Error(`PROTECTED_PERMANENT_USER:${opts.username}`)
  }
  return page.evaluate(async ({ username }) => {
    const session = await bg.app.Application.FInstance.FServerConnection.ServerContainer.Session
    const curUser = await session.CurrentUser
    if (!(await curUser.IsAdmin)) throw new Error("ADMIN_REQUIRED")
    if ((await curUser.Name).toLowerCase() === username.toLowerCase()) {
      throw new Error("CANNOT_DELETE_SELF")
    }
    const manager = await (await bg.ScopeGetObjectAsync(session, bg.IBGDeductorSessionsManagerContainer)).GetSessionsManager()
    await manager.UpdateSessionInfos()
    for (let i = 0; i < (await manager.Count); i += 1) {
      const row = await manager.SessionInfo(i)
      const sname = String(await row.Name)
      if (sname.toLowerCase().startsWith(`${username.toLowerCase()}:`)) {
        throw new Error(`USER_HAS_ACTIVE_SESSION:${sname}`)
      }
    }
    const users = await session.GetUsers()
    const enumerator = await users.GetEnumerator(bg.TBGDeductorUserKinds.dukUser)
    let target = null
    try {
      while (await enumerator.MoveNext()) {
        const item = await enumerator.Current
        if ((await item.Name).toLowerCase() === username.toLowerCase()) {
          target = item
          break
        }
      }
    } finally {
      await ReleaseObject(enumerator, true)
    }
    if (!target) return { action: "delete-user", username, deleted: false, reason: "not_found" }
    await users.Delete(target)
    return { action: "delete-user", username, deleted: true }
  }, { username: opts.username })
}

export async function closeIdleSessionInBrowser({ username, sessionName }) {
  const session = await bg.app.Application.FInstance.FServerConnection.ServerContainer.Session
  const curUser = await session.CurrentUser
  if (!(await curUser.IsAdmin) || (await curUser.Name).toLowerCase() === username.toLowerCase()) {
    throw new Error("ADMIN_IDENTITY_INVALID")
  }
  if (!sessionName.startsWith(`${username}:`)) {
    throw new Error("SESSION_USERNAME_MISMATCH")
  }
  const manager = await (await bg.ScopeGetObjectAsync(session, bg.IBGDeductorSessionsManagerContainer)).GetSessionsManager()
  await manager.UpdateSessionInfos()
  const matches = []
  for (let i = 0; i < (await manager.Count); i += 1) {
    const row = await manager.SessionInfo(i)
    if ((await row.Name) === sessionName) {
      matches.push(row)
    }
  }
  if (matches.length === 0) {
    return { action: "close-idle-session", session: sessionName, closed: false, reason: "not_found" }
  }
  if (matches.length > 1) {
    throw new Error("SESSION_IDENTITY_AMBIGUOUS")
  }
  const match = matches[0]
  if ((await match.PendingDisconnect) !== true) {
    throw new Error("SESSION_NOT_IDLE")
  }
  // PendingDisconnect can still be true while a backend package operation is running;
  // conservatively refuse closing any session that retains packages.
  if ((await match.Count) !== 0) {
    throw new Error("SESSION_HAS_PACKAGES")
  }
  const ok = await manager.CloseSession(match, 5000)
  return { action: "close-idle-session", session: sessionName, closed: Boolean(ok) }
}

async function opCloseIdleSession(page, opts) {
  return page.evaluate(closeIdleSessionInBrowser, { username: opts.username, sessionName: opts.session })
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2))
  const out = await withAdminPage(opts.url, opts.adminFile, async (page) => {
    if (opts.action === "inspect") return opInspect(page)
    if (opts.action === "ensure-user") return opEnsureUser(page, opts)
    if (opts.action === "delete-user") return opDeleteUser(page, opts)
    if (opts.action === "close-idle-session") return opCloseIdleSession(page, opts)
    throw new Error(`UNSUPPORTED_ACTION:${opts.action}`)
  })
  process.stdout.write(JSON.stringify(out, null, 2) + "\n")
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    const msg = err instanceof Error ? err.message : "STUDIO_USERS_FAILED"
    process.stderr.write(JSON.stringify({ error: msg }) + "\n")
    process.exitCode = 2
  })
}
