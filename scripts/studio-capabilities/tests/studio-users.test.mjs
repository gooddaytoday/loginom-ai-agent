import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import {
  PERMANENT_ACCOUNT_SPECS,
  adminNavigationUrl,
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
