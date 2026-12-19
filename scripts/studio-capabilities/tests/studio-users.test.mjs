import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import vm from "node:vm"
import {
  PERMANENT_ACCOUNT_SPECS,
  adminNavigationUrl,
  closeIdleSessionInBrowser,
  ensureUserInBrowser,
  parseCliArgs,
  roleFlags,
  isProtectedPermanentUser,
  writePrivateConfig,
} from "../studio-users.mjs"

test("roleFlags maps designer, viewer, and admin to expected Loginom Studio permissions", () => {
  assert.deepEqual(roleFlags("designer"), {
    IsAdmin: false,
    IsDesigner: true,
    IsViewer: true,
    AllowPublish: true,
    UseGlobalFileStorage: false,
    SchedulerFullAccess: false,
    Blocked: false,
  })
  assert.deepEqual(roleFlags("viewer"), {
    IsAdmin: false,
    IsDesigner: false,
    IsViewer: true,
    AllowPublish: false,
    UseGlobalFileStorage: false,
    SchedulerFullAccess: false,
    Blocked: false,
  })
  assert.deepEqual(roleFlags("admin"), {
    IsAdmin: true,
    IsDesigner: true,
    IsViewer: true,
    AllowPublish: true,
    UseGlobalFileStorage: false,
    SchedulerFullAccess: true,
    Blocked: false,
  })
  assert.throws(() => roleFlags("superuser"), /INVALID_ROLE/)
})

test("isProtectedPermanentUser protects system accounts and all 8 permanent Studio agent accounts", () => {
  assert.equal(PERMANENT_ACCOUNT_SPECS.length, 8)
  for (const spec of PERMANENT_ACCOUNT_SPECS) {
    assert.equal(isProtectedPermanentUser(spec.username), true)
  }
  assert.equal(isProtectedPermanentUser("admin"), true)
  assert.equal(isProtectedPermanentUser("studio-admin"), true)
  assert.equal(isProtectedPermanentUser("tmp-reports-viewer"), false)
})

test("parseCliArgs validates subcommands, usernames, roles, and localhost-only URLs", () => {
  const parsed = parseCliArgs([
    "ensure-user",
    "--username",
    "tmp-viewer-1",
    "--role",
    "viewer",
    "--url",
    "http://127.0.0.1:18500/app/",
    "--testable",
  ])
  assert.equal(parsed.action, "ensure-user")
  assert.equal(parsed.username, "tmp-viewer-1")
  assert.equal(parsed.role, "viewer")
  assert.equal(parsed.url, "http://127.0.0.1:18500/app/")
  assert.equal(parsed.testable, true)

  assert.throws(() => parseCliArgs(["ensure-user", "--username", "../bad"]), /INVALID_USERNAME/)
  assert.throws(() => parseCliArgs(["inspect", "--url", "https://app.loginom.ai/app/"]), /INVALID_URL/)
  assert.throws(() => parseCliArgs(["drop-all"]), /INVALID_ACTION/)
})

test("writePrivateConfig writes 0600 JSON without symlink traversal and formats testable URL", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-users-test-"))
  try {
    const outFile = path.join(dir, "agent-config.json")
    writePrivateConfig(outFile, {
      url: "http://127.0.0.1:18500/app/",
      testable: true,
      username: "map-openai-r5",
      password: "synthetic-test-value",
    })
    const st = fs.lstatSync(outFile)
    assert.equal(st.mode & 0o777, 0o600)
    const data = JSON.parse(fs.readFileSync(outFile, "utf8"))
    assert.deepEqual(data, {
      url: "http://127.0.0.1:18500/app/?testable=true",
      username: "map-openai-r5",
      password: "synthetic-test-value",
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("adminNavigationUrl appends ?testable=true so safeStudioLogin data-tid selectors are always active", () => {
  assert.equal(adminNavigationUrl("http://127.0.0.1:18500/app/"), "http://127.0.0.1:18500/app/?testable=true")
  assert.equal(adminNavigationUrl("http://127.0.0.1:18535/app/?testable=true"), "http://127.0.0.1:18535/app/?testable=true")
})

test("parseCliArgs rejects ensure-user --rotate without --password-out so credentials are never lost", () => {
  assert.throws(
    () => parseCliArgs(["ensure-user", "--username", "tmp-v1", "--role", "viewer", "--rotate"]),
    /PASSWORD_OUT_REQUIRED/,
  )
  const ok = parseCliArgs([
    "ensure-user",
    "--username",
    "tmp-v1",
    "--role",
    "viewer",
    "--rotate",
    "--password-out",
    "/tmp/tmp-v1.json",
  ])
  assert.equal(ok.passwordOut, "/tmp/tmp-v1.json")
})

test("closeIdleSessionInBrowser refuses disconnected sessions with retained packages and closes only empty idle sessions", async () => {
  function runInBrowser(rows) {
    const closed = []
    const manager = {
      get Count() {
        return rows.length
      },
      async SessionInfo(index) {
        return rows[index]
      },
      async UpdateSessionInfos() {},
      async CloseSession(row, timeout) {
        closed.push({ name: row.Name, timeout })
        return true
      },
    }
    const bg = {
      IBGDeductorSessionsManagerContainer: Symbol("mgr"),
      app: {
        Application: {
          FInstance: {
            FServerConnection: {
              ServerContainer: {
                Session: { CurrentUser: { IsAdmin: true, Name: "studio-admin" } },
              },
            },
          },
        },
      },
      async ScopeGetObjectAsync() {
        return { async GetSessionsManager() { return manager } }
      },
    }
    const fn = vm.runInNewContext(`(${closeIdleSessionInBrowser.toString()})`, { bg })
    return { fn, closed }
  }

  const retained = runInBrowser([{ Name: "qa-r6:7", PendingDisconnect: true, Count: 1 }])
  await assert.rejects(
    () => retained.fn({ username: "qa-r6", sessionName: "qa-r6:7" }),
    /SESSION_HAS_PACKAGES/,
  )
  assert.deepEqual(retained.closed, [])

  const active = runInBrowser([{ Name: "qa-r6:7", PendingDisconnect: false, Count: 0 }])
  await assert.rejects(
    () => active.fn({ username: "qa-r6", sessionName: "qa-r6:7" }),
    /SESSION_NOT_IDLE/,
  )
  assert.deepEqual(active.closed, [])

  const emptyIdle = runInBrowser([{ Name: "qa-r6:7", PendingDisconnect: true, Count: 0 }])
  const res = await emptyIdle.fn({ username: "qa-r6", sessionName: "qa-r6:7" })
  assert.deepEqual({ ...res }, { action: "close-idle-session", session: "qa-r6:7", closed: true })
  assert.deepEqual(emptyIdle.closed, [{ name: "qa-r6:7", timeout: 5000 }])
})

test("ensureUserInBrowser preserves non-local AuthMode on role-only update and switches to uamLocal only when setting password", async () => {
  function makeEnv(initialUsers) {
    const events = []
    const items = initialUsers.map((u) => {
      const state = { ...u }
      return {
        state,
        get Name() { return state.Name },
        get AuthMode() { return state.AuthMode },
        get IsAdmin() { return state.IsAdmin },
        get IsDesigner() { return state.IsDesigner },
        get IsViewer() { return state.IsViewer },
        get AllowPublish() { return state.AllowPublish },
        get Blocked() { return state.Blocked },
        get UseGlobalFileStorage() { return state.UseGlobalFileStorage },
        get SchedulerFullAccess() { return state.SchedulerFullAccess },
        async set_AuthMode(v) { events.push(["set_AuthMode", state.Name, v]); state.AuthMode = v },
        async SetPassword(v) { events.push(["SetPassword", state.Name, Boolean(v)]) },
        async set_IsAdmin(v) { state.IsAdmin = v },
        async set_IsDesigner(v) { state.IsDesigner = v },
        async set_IsViewer(v) { state.IsViewer = v },
        async set_AllowPublish(v) { state.AllowPublish = v },
        async set_Blocked(v) { state.Blocked = v },
        async set_UseGlobalFileStorage(v) { state.UseGlobalFileStorage = v },
        async set_SchedulerFullAccess(v) { state.SchedulerFullAccess = v },
      }
    })
    const users = {
      async GetEnumerator() {
        let idx = -1
        return {
          async MoveNext() { idx += 1; return idx < items.length },
          get Current() { return items[idx] },
        }
      },
      async Add(name) {
        events.push(["Add", name])
        throw new Error("UNEXPECTED_ADD")
      },
    }
    const bg = {
      TBGDeductorUserKinds: { dukAll: 0 },
      TBGDeductorUserKind: { dukUser: 1 },
      TBGDeductorUserAuthMode: { uamLocal: "uamLocal" },
      IBGDeductorUser: Symbol("user"),
      app: {
        Application: {
          FInstance: {
            FServerConnection: {
              ServerContainer: {
                Session: {
                  CurrentUser: { IsAdmin: true, Name: "studio-admin" },
                  async GetUsers() { return users },
                },
              },
            },
          },
        },
      },
    }
    const fn = vm.runInNewContext(`(${ensureUserInBrowser.toString()})`, {
      bg,
      ReleaseObject: async () => {},
      cast: async (x) => x,
    })
    return { fn, items, events }
  }

  const roleOnly = makeEnv([{
    Name: "ext-user",
    AuthMode: "uamOpenId",
    IsAdmin: false,
    IsDesigner: true,
    IsViewer: true,
    AllowPublish: true,
    Blocked: false,
    UseGlobalFileStorage: false,
    SchedulerFullAccess: false,
  }])
  const res1 = await roleOnly.fn({
    username: "ext-user",
    flags: roleFlags("viewer"),
    password: "ignored",
    rotate: false,
    hasPasswordOut: false,
  })
  assert.equal(res1.passwordSet, false)
  assert.equal(roleOnly.items[0].state.AuthMode, "uamOpenId")
  assert.equal(roleOnly.items[0].state.IsDesigner, false)
  assert.equal(roleOnly.items[0].state.IsViewer, true)
  assert.deepEqual(roleOnly.events, [])

  const newMissingOut = makeEnv([])
  await assert.rejects(
    () => newMissingOut.fn({
      username: "brand-new",
      flags: roleFlags("viewer"),
      password: "secret",
      rotate: false,
      hasPasswordOut: false,
    }),
    /PASSWORD_OUT_REQUIRED/,
  )
  assert.deepEqual(newMissingOut.events, [])

  const rotateExt = makeEnv([{
    Name: "ext-user",
    AuthMode: "uamOpenId",
    IsAdmin: false,
    IsDesigner: false,
    IsViewer: true,
    AllowPublish: false,
    Blocked: false,
    UseGlobalFileStorage: false,
    SchedulerFullAccess: false,
  }])
  const res2 = await rotateExt.fn({
    username: "ext-user",
    flags: roleFlags("viewer"),
    password: "new-password",
    rotate: true,
    hasPasswordOut: true,
  })
  assert.equal(res2.passwordSet, true)
  assert.equal(rotateExt.items[0].state.AuthMode, "uamLocal")
  assert.deepEqual(rotateExt.events, [
    ["set_AuthMode", "ext-user", "uamLocal"],
    ["SetPassword", "ext-user", true],
  ])
})
