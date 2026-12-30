import test from "node:test"
import assert from "node:assert/strict"
import { validateStartInput } from "../src/start-input.mjs"

const base = { protocol: 1, generation: 1, chat: "chat-1", stateDir: "/tmp/state" }

test("managed start without cleanup input stays a product launch", () => {
  assert.deepEqual(validateStartInput(base), { acceptanceCleanupPackage: null, closeSavedPackageOnShutdown: false, browserRecovery: false, validationHttpCache: false, validationLogout: false })
  assert.deepEqual(validateStartInput({ ...base, acceptanceCleanupPackage: undefined }), { acceptanceCleanupPackage: null, closeSavedPackageOnShutdown: false, browserRecovery: false, validationHttpCache: false, validationLogout: false })
})

test("managed startup journals stay under the owned runtime directory", () => {
  assert.doesNotThrow(() => validateStartInput({ ...base, startupLogDir: "/tmp/state/startup-123" }))
  for (const startupLogDir of [null, "/tmp/startup-123", "/tmp/state/other", "/tmp/state/../startup-123"])
    assert.throws(() => validateStartInput({ ...base, startupLogDir }), /^Error: LOGINOM_START_INVALID$/)
})

test("Host journal ownership is an explicit validation option", () => {
  assert.doesNotThrow(() => validateStartInput({ ...base, validation: true, validationJournalByHost: true }))
  assert.throws(() => validateStartInput({ ...base, validationJournalByHost: true }), /LOGINOM_START_INVALID/)
  for (const validationJournalByHost of [null, 1, "true"])
    assert.throws(() => validateStartInput({ ...base, validation: true, validationJournalByHost }), /LOGINOM_START_INVALID/)
})

test("managed start accepts an exact saved package path for acceptance cleanup", () => {
  const path = "/user/loginom-ai-agent-acceptance-run-A.lgp"
  assert.deepEqual(validateStartInput({ ...base, acceptanceCleanupPackage: path }), { acceptanceCleanupPackage: path, closeSavedPackageOnShutdown: false, browserRecovery: false, validationHttpCache: false, validationLogout: false })
  assert.equal(validateStartInput({ ...base, acceptanceCleanupPackage: "/a b/пакет.lgp" }).acceptanceCleanupPackage, "/a b/пакет.lgp")
})

test("private normal shutdown policy accepts only an explicit boolean", () => {
  for (const value of [undefined, false, true])
    assert.equal(validateStartInput({ ...base, closeSavedPackageOnShutdown: value }).closeSavedPackageOnShutdown, value === true)
  for (const value of [null, "true", 1, {}, []])
    assert.throws(() => validateStartInput({ ...base, closeSavedPackageOnShutdown: value }), /^Error: LOGINOM_START_INVALID$/)
})

test("HTTP cache capability is private to validation and accepts only booleans", () => {
  assert.equal(validateStartInput({ ...base, validation: true, validationHttpCache: true }).validationHttpCache, true)
  for (const patch of [{}, { validation: false }, { validation: true, chat: "readiness" }])
    assert.throws(() => validateStartInput({ ...base, ...patch, validationHttpCache: true }), /LOGINOM_START_INVALID/)
  for (const value of [null, 0, "true", {}, []])
    assert.throws(() => validateStartInput({ ...base, validation: true, validationHttpCache: value }), /LOGINOM_START_INVALID/)
})

test("connection settings logout is private to validation and accepts only booleans", () => {
  for (const value of [undefined, false])
    assert.equal(validateStartInput({ ...base, validation: true, validationLogout: value }).validationLogout, false)
  assert.equal(validateStartInput({ ...base, validation: true, validationLogout: true }).validationLogout, true)
  for (const patch of [{}, { validation: false }, { validation: true, chat: "readiness" }])
    assert.throws(() => validateStartInput({ ...base, ...patch, validationLogout: true }), /^Error: LOGINOM_START_INVALID$/)
  for (const value of [null, 0, "true", {}, []])
    assert.throws(() => validateStartInput({ ...base, validation: true, validationLogout: value }), /^Error: LOGINOM_START_INVALID$/)
})

test("normal cleanup cannot borrow acceptance identity or run in validation/readiness", () => {
  for (const patch of [{ acceptanceCleanupPackage: "/user/package.lgp" }, { validation: true }, { chat: "readiness" }])
    assert.throws(() => validateStartInput({ ...base, ...patch, closeSavedPackageOnShutdown: true }), /^Error: LOGINOM_START_INVALID$/)
})

for (const [label, value] of [
  ["relative", "user/pkg.lgp"],
  ["wrong extension", "/user/pkg.txt"],
  ["dot segment", "/user/./pkg.lgp"],
  ["parent segment", "/user/../pkg.lgp"],
  ["empty segment", "/user//pkg.lgp"],
  ["control character", "/user/pkg\u0001.lgp"],
  ["backslash", "/user\\pkg.lgp"],
  ["trailing slash", "/user/pkg.lgp/"],
  ["too long", "/" + "a".repeat(1021) + ".lgp"],
  ["not a string", 42],
  ["empty string", ""],
])
  test("managed start rejects an invalid cleanup package: " + label, () => {
    assert.throws(() => validateStartInput({ ...base, acceptanceCleanupPackage: value }), /^Error: LOGINOM_START_INVALID$/)
  })

for (const [label, patch] of [
  ["protocol", { protocol: 2 }],
  ["generation", { generation: 0 }],
  ["chat", { chat: "bad chat" }],
  ["stateDir", { stateDir: "relative" }],
])
  test("managed start rejects invalid " + label, () => {
    assert.throws(() => validateStartInput({ ...base, ...patch }), /^Error: LOGINOM_START_INVALID$/)
  })

test("private browser recovery capability accepts only an explicit boolean", () => {
  for (const value of [undefined, false, true])
    assert.equal(validateStartInput({ ...base, browserRecovery: value }).browserRecovery, value === true)
  for (const value of [null, "true", 1, {}, []])
    assert.throws(() => validateStartInput({ ...base, browserRecovery: value }), /^Error: LOGINOM_START_INVALID$/)
})

test("browser recovery never reaches validation or Help readiness", () => {
  for (const patch of [{ validation: true }, { chat: "readiness" }])
    assert.throws(() => validateStartInput({ ...base, ...patch, browserRecovery: true }), /^Error: LOGINOM_START_INVALID$/)
  assert.equal(validateStartInput({ ...base, validation: true, browserRecovery: false }).browserRecovery, false)
})

test("only chat launches accept the Desktop window policy", () => {
  assert.doesNotThrow(() => validateStartInput({ ...base, desktopWindow: true }))
  for (const value of [null, {}, "true"])
    assert.throws(() => validateStartInput({ ...base, desktopWindow: value }), /LOGINOM_START_INVALID/)
  assert.throws(() => validateStartInput({ ...base, desktopWindow: true, validation: true }), /LOGINOM_START_INVALID/)
})

test("package inspection requires its own stored-package start", () => {
  const inspection = { ...base, packageFolder: "/user", packagePath: "/user/package.lgp", packageInspect: true }
  assert.doesNotThrow(() => validateStartInput({ ...inspection, packageScan: false, validation: false }))
  for (const patch of [
    { packagePath: undefined }, { packagePath: null }, { packageInspect: false }, { packageInspect: "true" },
    { packageDownload: true }, { packageQuery: "" }, { packageUpload: {} },
    { packageScan: true }, { packageView: inspection.packagePath }, { validation: true },
  ]) {
    assert.throws(() => validateStartInput({ ...inspection, ...patch }), /^Error: LOGINOM_START_INVALID$/)
  }
})
