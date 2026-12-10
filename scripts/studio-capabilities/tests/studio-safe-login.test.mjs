import assert from "node:assert/strict"
import test from "node:test"
import { safeStudioLogin } from "../studio-safe-login.mjs"

function createMockPage(overrides = {}) {
  const calls = []
  let avatarVisible = overrides.avatarVisible ?? false
  const readonlyAttr = overrides.readonlyAttr ?? null
  const failPasswordFill = overrides.failPasswordFill ?? false

  const makeLocator = (selector) => ({
    first() { return this },
    or() { return this },
    async waitFor() { calls.push(["waitFor", selector]) },
    async isVisible() { return selector.includes("btnAvatar") ? avatarVisible : true },
    async fill(value) {
      calls.push(["fill", selector, value])
      if (failPasswordFill && selector.includes("edtPassword")) {
        throw new Error(`locator.fill(${JSON.stringify(value)}): Timeout 30000ms exceeded`)
      }
    },
    async press(key) { calls.push(["press", selector, key]) },
    async getAttribute(name) {
      calls.push(["getAttribute", selector, name])
      return selector.includes("edtPassword") && name === "readonly" ? readonlyAttr : null
    },
    async click() {
      calls.push(["click", selector])
      if (selector.includes("btnLogin")) avatarVisible = true
    },
  })

  return {
    calls,
    locator(selector) { return makeLocator(selector) },
    async evaluate(_fn, arg) {
      calls.push(["evaluate", arg])
      return overrides.evaluateResult ?? true
    },
  }
}

test("safeStudioLogin fills username, tabs, fills editable password, and submits", async () => {
  const page = createMockPage()
  const result = await safeStudioLogin(page, { username: "qa-user", password: "dummy-value" })
  assert.deepEqual(result, { authenticated: true, alreadyAuthenticated: false })
  assert.deepEqual(
    page.calls.map(([op, target]) => [op, target]),
    [
      ["waitFor", '[data-tid="MF;cntMain;tlbMainToolbar;btnAvatar"]'],
      ["fill", '[data-tid="LoginForm;Login;edtUsername"] input'],
      ["press", '[data-tid="LoginForm;Login;edtUsername"] input'],
      ["getAttribute", '[data-tid="LoginForm;Login;edtPassword"] input'],
      ["fill", '[data-tid="LoginForm;Login;edtPassword"] input'],
      ["click", '[data-tid="LoginForm;Login;btnLogin"]'],
      ["waitFor", '[data-tid="MF;cntMain;tlbMainToolbar;btnAvatar"]'],
    ],
  )
})

test("safeStudioLogin falls back to evaluate when edtPassword is readonly", async () => {
  const page = createMockPage({ readonlyAttr: "readonly" })
  const result = await safeStudioLogin(page, { username: "qa-user", password: "dummy-readonly" })
  assert.deepEqual(result, { authenticated: true, alreadyAuthenticated: false })
  assert.equal(page.calls.some(([op, sel]) => op === "fill" && sel.includes("edtPassword")), false)
  assert.equal(page.calls.some(([op, arg]) => op === "evaluate" && arg === "dummy-readonly"), true)
})

test("safeStudioLogin never leaks password text when Playwright fill times out", async () => {
  const canary = ["canary", "pass", "value"].join("-")
  const page = createMockPage({ failPasswordFill: true })
  await assert.rejects(
    () => safeStudioLogin(page, { username: "qa-user", password: canary }),
    (error) => {
      assert.equal(error.message, "STUDIO_LOGIN_FAILED:password")
      assert.equal(error.cause, undefined)
      assert.equal(String(error.stack).includes(canary), false)
      return true
    },
  )
})

test("safeStudioLogin returns immediately when already authenticated", async () => {
  const page = createMockPage({ avatarVisible: true })
  const result = await safeStudioLogin(page, { username: "qa-user", password: "unused" })
  assert.deepEqual(result, { authenticated: true, alreadyAuthenticated: true })
  assert.equal(page.calls.length, 1)
})
