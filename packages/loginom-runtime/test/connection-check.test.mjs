import test from "node:test"
import assert from "node:assert/strict"
import { loginBrowser, loginomAddress, loginPage, trackLoginNetwork } from "../src/connection-check.mjs"
import { EventEmitter } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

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

test("public Loginom root bypasses the redirect that drops query parameters", () => {
  assert.equal(loginomAddress("https://app.loginom.ai"), "https://app.loginom.ai/app/?agent=true")
  assert.equal(loginomAddress("https://app.loginom.ai/?lang=ru"), "https://app.loginom.ai/app/?lang=ru&agent=true")
  assert.equal(loginomAddress("https://app.loginom.ai/custom/"), "https://app.loginom.ai/custom/?agent=true")
  assert.equal(loginomAddress("https://private.example/"), "https://private.example/?agent=true")
})

test("Loginom URL preserves parameters and replaces automation parameters without credentials", () => {
  assert.equal(
    loginomAddress("http://example.test/app/?TeStAbLe=true&AGENT=false&a=b&agent=false&testable=false&a=c"),
    "http://example.test/app/?a=b&a=c&agent=true",
  )
  assert.throws(() => loginomAddress("file:///tmp/app"))
  assert.throws(() => loginomAddress("http://user:secret@example.test/app/"))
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
      const address = password ? "http://example.test/app/?TeStAbLe=true&AGENT=false&lang=ru" : "http://example.test/app/"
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
        async waitForFunction() {
          return { jsonValue: async () => "authenticated", dispose: async () => {} }
        },
        async goto(url) {
          assert.equal(url, password ? "http://example.test/app/?lang=ru&agent=true" : "http://example.test/app/?agent=true")
        },
        locator(selector) {
          assert.ok(selector.includes("LoginForm;Login;") || selector.includes("btnAvatar"))
          return locator(selector)
        },
        async evaluate() {
          return account
        },
      }
      assert.deepEqual(await loginPage(page, { url: address, username: account, password }), {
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
        loginPage(page, { url: address, username: "Other", password: "secret" }),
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

for (const scenario of ["ready", "open-package", "foreign-menu", "session-changed", "aborted"]) {
  test("loginPage logoutAfterLogin enforces safety guards: " + scenario, async () => {
    const clicks = [], phases = []
    const controller = new AbortController()
    let loggedOut = false, evalCalls = 0
    const locator = (selector) => ({
      locator() { return this },
      async count() { return 1 },
      async isVisible() {
        if (selector.includes("btnAvatar")) return !loggedOut
        return true
      },
      async innerText() {
        return scenario === "foreign-menu" ? "Other" : "User"
      },
      async click() {
        clicks.push(selector)
        if (selector.includes("btnAvatar") && scenario === "aborted") {
          controller.abort(Error("LOGINOM_HOST_CLOSED"))
          throw controller.signal.reason
        }
        if (selector.includes("btnLogOut")) loggedOut = true
      },
      or() { return this },
      first() { return this },
      async waitFor() {},
    })
    const page = {
      async goto() {},
      locator,
      async evaluate(fn) {
        const src = fn.toString()
        if (src.includes("themeStylesheetMissing")) return false
        if (src.includes("FServerConnection?.UserName ?? null")) return "User"
        evalCalls++
        if (scenario === "open-package") return false
        if (scenario === "session-changed" && evalCalls === 2) return false
        return true
      },
    }
    const call = loginPage(page, { url: "http://example.test/app/", username: "User", password: "" }, {
      logoutAfterLogin: true,
      signal: controller.signal,
      onPhase: event => { if (event.phase === "login.logout") phases.push(event.status) },
    })
    if (scenario === "aborted") {
      await assert.rejects(call, /LOGINOM_LOGIN_UNAVAILABLE/)
      assert.equal(controller.signal.aborted, true)
      return
    }
    assert.deepEqual(await call, { authenticated: true })
    if (scenario === "ready") {
      assert.deepEqual(clicks, ['[data-tid="MF;cntMain;tlbMainToolbar;btnAvatar"]', '[data-tid="MF;AppMenuForm;btnLogOut"]'])
      assert.deepEqual(phases, ["starting", "ready"])
      assert.equal(loggedOut, true)
      return
    }
    if (scenario === "open-package") {
      assert.deepEqual(clicks, [])
      assert.deepEqual(phases, ["starting", "skipped"])
      return
    }
    assert.deepEqual(clicks, ['[data-tid="MF;cntMain;tlbMainToolbar;btnAvatar"]'])
    assert.deepEqual(phases, ["starting", "failed"])
    assert.equal(loggedOut, false)
  })
}

for (const stall of ["evaluate", "count", "isVisible"]) {
  test("loginPage logoutAfterLogin enforces whole-attempt deadline on stalled " + stall, async () => {
    const phases = [], clicks = []
    let releaseStall
    const stalled = () => new Promise(resolve => { releaseStall = resolve })
    const locator = (selector) => ({
      locator() { return this },
      async count() { return stall === "count" && selector.includes("btnAvatar") ? stalled() : 1 },
      async isVisible() {
        if (stall === "isVisible" && selector.includes("btnAvatar") && clicks.some(c => c.includes("btnLogOut"))) return stalled()
        return true
      },
      async innerText() { return "User" },
      async click() { clicks.push(selector) },
      or() { return this },
      first() { return this },
      async waitFor() {},
    })
    const page = {
      async goto() {},
      locator,
      async evaluate(fn) {
        const src = fn.toString()
        if (src.includes("themeStylesheetMissing")) return false
        if (src.includes("FServerConnection?.UserName ?? null")) return "User"
        if (stall === "evaluate") return stalled()
        return true
      },
    }
    const started = Date.now()
    const deadline = started + 15_080
    const result = await loginPage(page, { url: "http://example.test/app/", username: "User", password: "" }, {
      logoutAfterLogin: true,
      deadline,
      onPhase: event => { if (event.phase === "login.logout") phases.push(event.status) },
    })
    const elapsed = Date.now() - started
    assert.deepEqual(result, { authenticated: true })
    assert.deepEqual(phases, ["starting", "failed"])
    assert.ok(elapsed < 1000, `stalled ${stall} must settle within reserved logout budget, took ${elapsed}ms`)
    assert.ok(deadline - Date.now() >= 14_000, "close and reply headroom must remain before deadline")
    // Releasing the late stall must not issue any post-timeout clicks or duplicate phases.
    const clicksBeforeRelease = clicks.length
    releaseStall?.(true)
    await new Promise(resolve => setTimeout(resolve, 25))
    assert.equal(clicks.length, clicksBeforeRelease)
    assert.deepEqual(phases, ["starting", "failed"])
  })
}

test("loginPage logoutAfterLogin skips logout when remaining deadline is within close reserve", async () => {
  const phases = [], clicks = []
  let logoutEvaluations = 0
  const locator = () => ({
    locator() { return this },
    async count() { return 1 },
    async isVisible() { return true },
    async click() { clicks.push("click") },
    or() { return this },
    first() { return this },
    async waitFor() {},
  })
  const page = {
    async goto() {},
    locator,
    async evaluate(fn) {
      const src = fn.toString()
      if (src.includes("themeStylesheetMissing")) return false
      if (src.includes("FServerConnection?.UserName ?? null")) return "User"
      logoutEvaluations++
      return new Promise(() => {})
    },
  }
  const started = Date.now()
  const deadline = started + 14_000
  const result = await loginPage(page, { url: "http://example.test/app/", username: "User", password: "" }, {
    logoutAfterLogin: true,
    deadline,
    onPhase: event => { if (event.phase === "login.logout") phases.push(event.status) },
  })
  assert.deepEqual(result, { authenticated: true })
  assert.deepEqual(phases, ["skipped"])
  assert.equal(logoutEvaluations, 0)
  assert.deepEqual(clicks, [])
  assert.ok(Date.now() - started < 500, "reserve skip must return immediately without touching page")
})

for (const dismissAt of ["waitFor", "title", "click"]) {
  test("loginPage logoutAfterLogin reopens AppMenuForm when Studio dismisses it at " + dismissAt, async () => {
    const clicks = [], phases = []
    let opens = 0, menuVisible = false, loggedOut = false
    const locator = (selector) => ({
      locator() { return this },
      async count() {
        if (selector.includes("p.h;p.t") && dismissAt === "title" && opens === 1) {
          menuVisible = false
          return 0
        }
        return 1
      },
      async isVisible() {
        if (selector.includes("btnAvatar")) return !loggedOut
        if (selector.includes("btnLogOut")) return menuVisible
        return true
      },
      async innerText() { return "User" },
      async click() {
        clicks.push(selector)
        if (selector.includes("btnAvatar")) {
          opens++
          menuVisible = true
          return
        }
        if (selector.includes("btnLogOut")) {
          if (dismissAt === "click" && opens === 1) {
            menuVisible = false
            throw Error("Timeout: element is not visible")
          }
          loggedOut = true
          menuVisible = false
        }
      },
      or() { return this },
      first() { return this },
      async waitFor() {
        if (selector.includes("btnLogOut") && dismissAt === "waitFor" && opens === 1) {
          menuVisible = false
          throw Error("Timeout: waiting for logout button")
        }
      },
    })
    const page = {
      async goto() {},
      locator,
      async evaluate(fn) {
        const src = fn.toString()
        if (src.includes("themeStylesheetMissing")) return false
        if (src.includes("FServerConnection?.UserName ?? null")) return "User"
        return true
      },
    }
    const result = await loginPage(page, { url: "http://example.test/app/", username: "User", password: "" }, {
      logoutAfterLogin: true,
      onPhase: event => { if (event.phase === "login.logout") phases.push(event.status) },
    })
    assert.deepEqual(result, { authenticated: true })
    assert.equal(loggedOut, true)
    assert.equal(opens, 2)
    assert.deepEqual(phases, ["starting", "ready"])
    assert.equal(clicks.filter(c => c.includes("btnAvatar")).length, 2)
  })
}
