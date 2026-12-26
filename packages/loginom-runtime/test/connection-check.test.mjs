import test from "node:test"
import assert from "node:assert/strict"
import { loginBrowser, loginomAddress, loginPage, trackLoginNetwork } from "../src/connection-check.mjs"
import { EventEmitter } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createRequire } from "node:module"

test("login network diagnostics retain the whole login chain and remain bounded without secrets", async () => {
  const page = new EventEmitter(), trace = await trackLoginNetwork(page)
  const sensitive = () => { throw Error("PRIVATE_REQUEST_URL_HEADERS_BODY") }
  const request = (type = "script") => ({ resourceType: () => type,
    timing: () => ({ domainLookupStart: 0, domainLookupEnd: 2, connectStart: 2, secureConnectionStart: 3,
      connectEnd: 6, requestStart: 7, responseStart: 17, responseEnd: 22 }),
    url: sensitive, headers: sensitive, postData: sensitive, failure: sensitive, response: sensitive })
  const ok = request(), failed = request("fetch"), pending = request("PRIVATE-UNEXPECTED-TYPE")
  for (const r of [ok, failed, pending]) page.emit("request", r)
  page.emit("requestfinished", ok)
  page.emit("requestfailed", failed)
  const event = trace.snapshot()
  assert.equal(event.requests, 3)
  assert.equal(event.completed.length, 2)
  assert.equal(event.completed[0].server_ms, 10)
  assert.equal(event.completed[0].transfer_ms, 5)
  assert.equal(event.completed[1].failed, true)
  assert.equal(event.pending[0].type, "other")
  assert.equal(JSON.stringify(event).includes("PRIVATE"), false)
  for (let i = 0; i < 600; i++) { const r = request(); page.emit("request", r); page.emit("requestfinished", r) }
  const bounded = trace.snapshot()
  assert.equal(bounded.completed.length + bounded.pending.length, 603)
  assert.equal(bounded.dropped, 0)
  for (let i = 0; i < 4000; i++) { const r = request(); page.emit("request", r); page.emit("requestfinished", r) }
  assert.equal(trace.snapshot().completed.length + trace.snapshot().pending.length, 4096)
  assert.equal(trace.snapshot().dropped, 507)
  await trace.close()
  assert.equal(page.listenerCount("request"), 0)
  assert.equal(page.listenerCount("requestfinished"), 0)
  assert.equal(page.listenerCount("requestfailed"), 0)
  assert.equal(event.completed.length, 2)
})

test("Chromium network diagnostics retain MIME, 304 and byte counts without touching private fields", async () => {
  const session = new EventEmitter(), commands = []
  let detached = 0
  session.send = async command => commands.push(command)
  session.detach = async () => { detached++ }
  const trace = await trackLoginNetwork({ context: () => ({ newCDPSession: async () => session }) })
  const secret = () => { throw Error("PRIVATE-NETWORK-SECRET") }
  const headers = { "Cache-Control": "no-cache" }
  Object.defineProperty(headers, "Set-Cookie", { enumerable: true, get: secret })
  const request = { requestId: "private-id", type: "XHR", timestamp: 10 }
  Object.defineProperty(request, "request", { get: secret })
  session.emit("Network.requestWillBeSent", request)
  session.emit("Network.responseReceivedExtraInfo", { requestId: "private-id", statusCode: 304 })
  const response = { mimeType: "application/javascript", status: 200, headers,
    timing: { requestTime: 10, dnsStart: 0, dnsEnd: 1, connectStart: 1, connectEnd: 4, sslStart: 2, sslEnd: 4, sendEnd: 5, receiveHeadersStart: 7, receiveHeadersEnd: 8 } }
  Object.defineProperty(response, "url", { get: secret })
  session.emit("Network.responseReceived", { requestId: "private-id", timestamp: 10.008, response })
  session.emit("Network.loadingFinished", { requestId: "private-id", timestamp: 10.020, encodedDataLength: 423 })
  const result = trace.snapshot()
  assert.equal(result.source, "chromium")
  assert.equal(result.observer_errors, 0)
  assert.deepEqual(commands, ["Network.enable"])
  assert.equal(result.completed[0].mime, "javascript")
  assert.equal(result.completed[0].wire_status, 304)
  assert.equal(result.completed[0].no_cache, true)
  assert.equal(result.completed[0].wire_bytes, 423)
  assert.equal(result.completed[0].server_ms, 2)
  assert.equal(JSON.stringify(result).includes("private"), false)
  await trace.close(); await trace.close()
  assert.equal(detached, 1)
  assert.equal(session.eventNames().length, 0)
})

test("Chromium network diagnostics close is bounded by page or context close when detach never answers", async () => {
  const fixture = () => {
    const session = new EventEmitter(), context = new EventEmitter(), page = new EventEmitter()
    let closed = false, detaches = 0
    session.send = async () => {}
    session.detach = () => { detaches++; return new Promise(() => {}) }
    context.newCDPSession = async () => session
    page.context = () => context
    page.isClosed = () => closed
    return { session, context, page, detaches: () => detaches, markClosed: () => { closed = true } }
  }
  const pending = promise => Promise.race([promise.then(() => "settled"), new Promise(resolve => setTimeout(resolve, 50, "pending"))])
  const listeners = ({ page, context }) => page.listenerCount("close") + context.listenerCount("close")
  // A live page (keepOpen/MCP) keeps waiting for detach.
  for (const closer of ["page", "context"]) {
    const live = fixture(), trace = await trackLoginNetwork(live.page)
    const closing = trace.close()
    assert.equal(await pending(closing), "pending")
    assert.equal(listeners(live), 2)
    live.markClosed(); live[closer].emit("close")
    assert.equal(await pending(closing), "settled")
    assert.equal(listeners(live), 0)
    assert.equal(live.session.eventNames().length, 0)
    assert.equal(live.detaches(), 1)
  }
  // A page closed before close() emits no further event; it must not wait.
  const gone = fixture(), trace = await trackLoginNetwork(gone.page)
  gone.markClosed()
  assert.equal(await pending(trace.close()), "settled")
  assert.equal(listeners(gone), 0)
  assert.equal(gone.detaches(), 1)
})

test("browser launch retains a sanitized cause and phase before normalizing the error", async () => {
  const directory = await mkdtemp(join(tmpdir(), "loginom-launch-failure-"))
  const phases = []
  const secret = "PRIVATE-LAUNCH-PASSWORD"
  try {
    await assert.rejects(loginBrowser({ browserPath: join(directory, secret, "missing-browser"),
      profile: join(directory, "profile"), candidate: { url: `https://example.test/?key=${secret}`,
        username: "PRIVATE-LAUNCH-USER", password: secret }, onPhase: async event => { phases.push(event) },
    }), error => {
      assert.equal(error.message, "LOGINOM_BROWSER_START_FAILED")
      assert.match(error.cause.message, /[Ee]xecutable doesn't exist/)
      assert.equal(JSON.stringify(error.cause).includes(secret), false)
      return true
    })
    assert.deepEqual(phases.filter(event=>event.status==='starting').map(event=>event.phase),[
      "browser.dependencies","browser.profile","browser.launch",
    ])
    assert.equal(phases.at(-1).status, "failed")
    assert.ok(phases.at(-1).duration_ms >= 0)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("public Loginom root bypasses the redirect that drops testable", () => {
  assert.equal(loginomAddress("https://app.loginom.ai"), "https://app.loginom.ai/app/?testable=true")
  assert.equal(loginomAddress("https://app.loginom.ai/?lang=ru"), "https://app.loginom.ai/app/?lang=ru&testable=true")
  assert.equal(loginomAddress("https://app.loginom.ai/custom/"), "https://app.loginom.ai/custom/?testable=true")
  assert.equal(loginomAddress("https://private.example/"), "https://private.example/?testable=true")
})

test("Loginom URL preserves parameters and replaces testable without credentials", () => {
  assert.equal(
    loginomAddress("http://example.test/app/?a=b&testable=false"),
    "http://example.test/app/?a=b&testable=true",
  )
  assert.throws(() => loginomAddress("file:///tmp/app"))
  assert.throws(() => loginomAddress("http://user:secret@example.test/app/"))
})

function loginAddressFixture({
  afterGoto, gotoFails, afterForm, formTimesOut, afterUsername, afterThemeReload, afterSubmit,
} = {}) {
  const candidate = { url: "https://example.test/", username: "fixture-user", password: "fixture-password" }
  const gestures = []
  let url = "about:blank"
  let submitted = false
  const page = {
    url: () => url,
    async goto(address) {
      url = afterGoto ?? (gotoFails ? "about:blank" : address)
      if (gotoFails) throw Error("net::ERR_CONNECTION_RESET")
    },
    locator(selector) {
      const field = selector.split(";").at(-1).split('"')[0]
      return {
        or() { return this },
        first() { return this },
        locator() { return this },
        async waitFor() {
          if (afterForm) url = afterForm
          if (formTimesOut) throw Error("Timeout while waiting for login form")
        },
        async isVisible() { return submitted },
        async fill() { gestures.push(field) },
        async press() { if (afterUsername) url = afterUsername },
        async click() {
          gestures.push(field)
          submitted = true
          if (afterSubmit) url = afterSubmit
        },
      }
    },
    async waitForEvent() {},
    async waitForFunction() {
      return { jsonValue: async () => "authenticated", dispose: async () => {} }
    },
    async evaluate(fn) {
      if (fn.name === "themeStylesheetMissing") return !!afterThemeReload && url !== afterThemeReload
      if (afterThemeReload && !submitted) url = afterThemeReload
      return candidate.username
    },
  }
  return { page, candidate, gestures }
}

for (const [label, navigation, expected] of [
  ["after goto", { afterGoto: "https://other.example/app/" }, []],
  ["on a different port", { afterGoto: "https://example.test:444/app/" }, []],
  ["after protocol downgrade", { afterGoto: "http://example.test/app/" }, []],
  ["with an invalid address", { afterGoto: "invalid" }, []],
  ["with a non-HTTP URL", { afterGoto: "blob:https://example.test/token" }, []],
  ["after theme reload", { afterThemeReload: "https://other.example/app/" }, []],
  ["between username and password", { afterUsername: "https://other.example/app/" }, ["edtUsername"]],
  ["before identity verification", { afterSubmit: "https://other.example/app/" }, ["edtUsername", "edtPassword", "btnLogin"]],
]) test("login stops when the page address changes " + label, async () => {
  const f = loginAddressFixture(navigation)
  await assert.rejects(loginPage(f.page, f.candidate), { message: "LOGINOM_LOGIN_UNAVAILABLE" })
  assert.deepEqual(f.gestures, expected)
})

test("initial login allows a redirect to another path on the same origin", async () => {
  const f = loginAddressFixture({ afterGoto: "https://example.test/app/" })
  assert.deepEqual(await loginPage(f.page, f.candidate), { authenticated: true })
  assert.deepEqual(f.gestures, ["edtUsername", "edtPassword", "btnLogin"])
})

test("login checks the origin after finding the form and before evaluating the theme", async (t) => {
  const f = loginAddressFixture({ afterForm: "https://other.example/app/" })
  const evaluate = t.mock.method(f.page, "evaluate")
  await assert.rejects(loginPage(f.page, f.candidate), { message: "LOGINOM_LOGIN_UNAVAILABLE" })
  assert.equal(evaluate.mock.callCount(), 0)
  assert.deepEqual(f.gestures, [])
})

const otherOrigin = "https://other.example/app/"
for (const [label, navigation, keepOpen, attempts] of [
  ["origin mismatch closes without retry (keepOpen=false)", { afterGoto: otherOrigin }, false, 1],
  ["origin mismatch closes without retry (keepOpen=true)", { afterGoto: otherOrigin }, true, 1],
  ["form timeout after an origin mismatch closes without retry", { afterForm: otherOrigin, formTimesOut: true }, false, 1],
  ["failed goto to a different origin closes without retry", { afterGoto: otherOrigin, gotoFails: true }, false, 1],
  ["failed goto on about:blank still retries", { gotoFails: true }, false, 2],
  ["failed goto on a browser error page still retries", { afterGoto: "chrome-error://chromewebdata/", gotoFails: true }, false, 2],
]) test(label, async (t) => {
  const f = loginAddressFixture(navigation)
  const directory = await mkdtemp(join(tmpdir(), "loginom-login-origin-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const { chromium } = createRequire(new URL("../client/package.json", import.meta.url))("playwright-core")
  let closed = 0
  const retries = []
  const launch = t.mock.method(chromium, "launchPersistentContext", async () => ({
    pages: () => [f.page],
    async addInitScript() {},
    async close() { closed++ },
  }))
  await assert.rejects(loginBrowser({
    profile: directory, candidate: f.candidate, headless: true, keepOpen,
    onRetry: event => retries.push(event),
  }), { message: "LOGINOM_LOGIN_UNAVAILABLE" })
  assert.equal(launch.mock.callCount(), attempts)
  assert.equal(closed, attempts)
  assert.deepEqual(retries.map(event => event.attempt), attempts === 1 ? [] : [2])
  assert.deepEqual(f.gestures, [])
})

for (const [initial, password, expected] of [
  ["", "", []],
  ["stale", "", [""]],
  ["", "secret", ["secret"]],
]) {
  test(
    "private login uses only login controls and verifies account: " +
      (password ? "password" : initial ? "clear stale" : "empty readonly"),
    async () => {
      const fills = [],
        clicks = [],
        calls = []
      let visible = false
      const account = "User"
      const locator = (selector) => ({
        locator(child) {
          assert.equal(child, "input")
          return this
        },
        async inputValue() {
          return initial
        },
        async fill(value) {
          if (selector.includes("edtPassword") && initial === "" && password === "") throw Error("FIELD_READONLY")
          fills.push([selector, value])
          calls.push(["fill", value])
        },
        async press(key) {
          assert.ok(selector.includes("edtUsername"))
          assert.equal(key, "Tab")
          calls.push(["press", key])
        },
        async click() {
          clicks.push(selector)
          calls.push(["click"])
          visible = true
        },
        async isVisible() {
          return visible
        },
        or(other) {
          return this
        },
        first() {
          return this
        },
        async waitFor() {},
      })
      const page = {
        url: () => "http://example.test/app/?testable=true",
        async waitForFunction() {
          return { jsonValue: async () => "authenticated", dispose: async () => {} }
        },
        async goto(url) {
          assert.equal(url, "http://example.test/app/?testable=true")
        },
        locator(selector) {
          assert.ok(selector.includes("LoginForm;Login;") || selector.includes("btnAvatar"))
          return locator(selector)
        },
        async evaluate() {
          return account
        },
      }
      assert.deepEqual(await loginPage(page, { url: "http://example.test/app/", username: account, password }), {
        authenticated: true,
      })
      assert.deepEqual(
        fills.map((row) => row[1]),
        [account, ...expected],
      )
      assert.equal(clicks.length, 1)
      assert.deepEqual(calls, [
        ["fill", account],
        ["press", "Tab"],
        ...expected.map((value) => ["fill", value]),
        ["click"],
      ])
      await assert.rejects(
        loginPage(page, { url: "http://example.test/app/", username: "Other", password: "secret" }),
        /LOGINOM_ACCOUNT_MISMATCH/,
      )
      assert.equal(
        fills.length,
        1 + expected.length,
        "an already authenticated foreign session is never silently reused",
      )
    },
  )
}
