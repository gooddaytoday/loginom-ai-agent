import { createRequire } from "node:module"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { browserDownloadScript } from "../client/lib/browser-downloads.mjs"
import { pageSha256Script } from "../client/lib/page-sha256.mjs"
import { browserDownloadEnvironment, browserLaunch, chromiumFeatureOptions, prepareBrowserProfile } from "../client/lib/browser-launch.mjs"
import { allowsAddress, browserNetworkArguments } from "../client/lib/browser-network.mjs"
import { createRedactor } from "../client/lib/redact.mjs"
import { createExecutionJournal } from "../client/lib/execution-journal.mjs"
import { connectionTimelineScript } from "../client/lib/connection-recovery.mjs"
import { loginSubmitTimeout, loginResponseTimeout, loginLogoutTimeout } from "./short-login-timeouts.mjs"

const require = createRequire(new URL("../client/package.json", import.meta.url))

export function browserEnvironment(profile, environment = process.env, platform = process.platform) {
  const env = { ...environment, CHROME_LOG_FILE: join(profile, "chrome-debug.log") }
  if (platform === "win32") return env
  // SingletonSocket lives in Chromium's private temp directory, symlinked
  // from the profile. Reserve 64 bytes for its generated name, socket and NUL
  // within the conservative sockaddr_un SDK budget (104 bytes on macOS,
  // 108 on Linux). Count UTF-8 bytes. macOS Chromium has its own override.
  const temporary = (platform === "darwin" && environment.MAC_CHROMIUM_TMPDIR) || environment.TMPDIR || "/tmp"
  const safe = temporary.startsWith("/") && Buffer.byteLength(temporary) + 64 <= (platform === "darwin" ? 104 : 108)
    ? temporary : "/tmp"
  return { ...env, TMPDIR: safe, TMP: safe, TEMP: safe,
    ...(platform === "darwin" ? { MAC_CHROMIUM_TMPDIR: safe } : {}) }
}

export function browserLoggingArguments(profile) {
  return ["--disable-logging", `--log-file=${join(profile, "chrome-debug.log")}`]
}

export function loginomAddress(value) {
  const url = new URL(value)
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw Error("LOGINOM_URL_INVALID")
  // Public root and /app redirect to /app/; keep login and preparation on that exact path.
  if (url.origin === "https://app.loginom.ai" && ["/", "/app"].includes(url.pathname)) url.pathname = "/app/"
  url.searchParams.set("testable", "true")
  return url.href
}

// The passive Network domain observes the existing owned page. Retain only
// numbers, fixed classes and cache flags; URLs, cookies and bodies never enter diagnostics.
export async function trackLoginNetwork(page) {
  const session = await page.context?.()?.newCDPSession?.(page).catch(() => undefined)
  if (!session) return trackPageNetwork(page)
  const active = new Map(), observed = new Map(), completed = [], hooks = []
  const types = new Set(["document", "stylesheet", "image", "media", "font", "script", "texttrack", "xhr", "fetch", "eventsource", "websocket", "manifest"])
  let origin, firstAt, requests = 0, dropped = 0, errors = 0, closing
  const relative = timestamp => Math.max(0, Math.round((timestamp - (origin ?? timestamp)) * 1000))
  const span = (a, b) => Number.isFinite(a) && Number.isFinite(b) && a >= 0 && b >= a ? Math.round(b - a) : null
  const mime = value => /javascript|ecmascript/i.test(value) ? "javascript" : /^text\/css/i.test(value) ? "css"
    : /^image\//i.test(value) ? "image" : /font|woff/i.test(value) ? "font" : /json/i.test(value) ? "json" : /html/i.test(value) ? "html" : "other"
  const response = (entry, value, timestamp) => {
    const header = Object.keys(value.headers ?? {}).find(key => key.toLowerCase() === "cache-control")
    const policy = header ? String(value.headers[header]) : ""
    const age = /\bmax-age\s*=\s*"?(\d+)/i.exec(policy)
    Object.assign(entry.row, { mime: mime(value.mimeType ?? ""), status: value.status,
      disk: value.fromDiskCache === true, worker: value.fromServiceWorker === true,
      no_cache: /\bno-cache\b/i.test(policy), no_store: /\bno-store\b/i.test(policy),
      max_age: age ? Math.min(Number(age[1]), 315360000) : null })
    const t = value.timing
    entry.responseAt = t?.receiveHeadersEnd >= 0 ? t.requestTime + t.receiveHeadersEnd / 1000 : timestamp
    if (t) Object.assign(entry.row, { dns_ms: span(t.dnsStart, t.dnsEnd),
      tcp_ms: span(t.connectStart, t.sslStart >= 0 ? t.sslStart : t.connectEnd),
      tls_ms: span(t.sslStart, t.sslEnd), server_ms: span(t.sendEnd, t.receiveHeadersStart) })
  }
  const end = (id, timestamp, failed) => {
    const entry = active.get(id)
    if (!entry) return
    active.delete(id)
    completed.push(Object.assign(entry.row, { finished_ms: relative(timestamp),
      duration_ms: Math.max(0, relative(timestamp) - entry.row.started_ms),
      transfer_ms: Number.isFinite(entry.responseAt) ? Math.max(0, Math.round((timestamp - entry.responseAt) * 1000)) : null, failed }))
  }
  const on = (name, handler) => {
    const safe = event => { try { handler(event) } catch { errors++ } }
    hooks.push([name, safe]); session.on(name, safe)
  }
  on("Network.requestWillBeSent", event => {
    origin ??= event.timestamp; firstAt ??= performance.now(); requests++
    if (event.redirectResponse && active.has(event.requestId)) {
      response(active.get(event.requestId), event.redirectResponse, event.timestamp)
      end(event.requestId, event.timestamp, false)
    }
    if (active.size + completed.length >= 4096) { dropped++; return }
    const type = String(event.type ?? "").toLowerCase()
    active.set(event.requestId, { row: { id: requests, type: types.has(type) ? type : "other",
      started_ms: relative(event.timestamp), wire_bytes: 0, served_cache: false } })
    observed.set(event.requestId, active.get(event.requestId).row)
  })
  on("Network.requestServedFromCache", event => { const entry = active.get(event.requestId); if (entry) entry.row.served_cache = true })
  on("Network.responseReceived", event => { const entry = active.get(event.requestId); if (entry) response(entry, event.response, event.timestamp) })
  on("Network.responseReceivedExtraInfo", event => { const row = observed.get(event.requestId); if (row) row.wire_status = event.statusCode })
  on("Network.loadingFinished", event => { const entry = active.get(event.requestId); if (entry) entry.row.wire_bytes = event.encodedDataLength; end(event.requestId, event.timestamp, false) })
  on("Network.loadingFailed", event => end(event.requestId, event.timestamp, true))
  const close = () => closing ??= (async () => {
    for (const [name, handler] of hooks) session.off(name, handler)
    const detached = session.detach().catch(() => undefined)
    // A detach racing a closing page/browser may never be answered. A live page
    // still awaits it; a closed one (before or during this wait) ends it.
    if (page.isClosed?.()) return
    const context = page.context?.()
    let ended
    const closed = new Promise(resolve => { ended = resolve })
    page.once?.("close", ended); context?.once?.("close", ended)
    try { await Promise.race([detached, closed]) }
    finally { page.off?.("close", ended); context?.off?.("close", ended) }
  })()
  try { await session.send("Network.enable") }
  catch { await close(); return trackPageNetwork(page) }
  return {
    snapshot() { return { phase: "login.form.network", status: "ready", scope: "navigation_to_form", source: "chromium",
      requests, dropped, observer_errors: errors, completed: completed.map(row => ({ ...row })),
      pending: [...active.values()].map(entry => ({ ...entry.row, age_ms: Math.max(0, Math.round(performance.now() - (firstAt ?? performance.now())) - entry.row.started_ms) })) } },
    close,
  }
}

function trackPageNetwork(page) {
  const started = performance.now(), active = new Map(), completed = []
  const types = new Set(["document", "stylesheet", "image", "media", "font", "script", "texttrack", "xhr", "fetch", "eventsource", "websocket", "manifest"])
  let requests = 0, dropped = 0
  const begin = request => {
    try {
      requests++
      if (active.size + completed.length >= 4096) { dropped++; return }
      const type = request.resourceType()
      active.set(request, { type: types.has(type) ? type : "other", started_ms: Math.round(performance.now() - started) })
    } catch { /* Optional observer. */ }
  }
  const end = (request, failed) => {
    const row = active.get(request)
    if (!row) return
    active.delete(request)
    const finished_ms = Math.round(performance.now() - started)
    const result = { ...row, finished_ms, duration_ms: Math.max(0, finished_ms - row.started_ms), failed }
    try {
      const t = request.timing()
      const span = (a, b) => Number.isFinite(a) && Number.isFinite(b) && a >= 0 && b >= a ? Math.round(b - a) : null
      Object.assign(result, { dns_ms: span(t.domainLookupStart, t.domainLookupEnd),
        tcp_ms: span(t.connectStart, t.secureConnectionStart >= 0 ? t.secureConnectionStart : t.connectEnd),
        tls_ms: span(t.secureConnectionStart, t.connectEnd), server_ms: span(t.requestStart, t.responseStart),
        transfer_ms: span(t.responseStart, t.responseEnd) })
    } catch { /* Some failed requests have no timing. */ }
    completed.push(result)
  }
  const finished = request => end(request, false), failed = request => end(request, true)
  page.on?.("request", begin)
  page.on?.("requestfinished", finished)
  page.on?.("requestfailed", failed)
  return {
    snapshot() {
      const elapsed = Math.round(performance.now() - started)
      return { phase: "login.form.network", status: "ready", scope: "navigation_to_form", requests, dropped,
        completed: completed.map(row => ({ ...row })),
        pending: [...active.values()].map(row => ({ ...row, age_ms: Math.max(0, elapsed - row.started_ms) })) }
    },
    close() {
      page.off?.("request", begin)
      page.off?.("requestfinished", finished)
      page.off?.("requestfailed", failed)
      active.clear()
    },
  }
}

// This function is reachable only from the private host channel, never from model tools.
// It performs login and identity read-back only; no file panel or folder permission probe.
export async function loginPage(page, candidate, { deadline = Infinity, themeState = { reloaded: false }, onThemeReload, onPhase, reload, signal, sameOrigin = false, onSubmit, reportSessionLimit = false } = {}) {
  const started = performance.now()
  let phase = "goto", phaseStarted = started, original
  const emit = async event => { try { await onPhase?.(event) } catch { /* Diagnostics cannot change login. */ } }
  const measure = async (name, action) => {
    const start = performance.now()
    await emit({ phase: name, status: "starting" })
    try {
      const result = await action()
      await emit({ phase: name, status: "ready", duration_ms: Math.round(performance.now() - start) })
      return result
    } catch (error) {
      await emit({ phase: name, status: "failed", duration_ms: Math.round(performance.now() - start) })
      throw error
    }
  }
  const remaining = limit => {
    const left = deadline - Date.now()
    if (left <= 0) throw Error("LOGINOM_LOGIN_UNAVAILABLE")
    return Math.min(limit, left)
  }
  const requireLoginAddress = () => {
    if (!reload) return
    signal?.throwIfAborted()
    const expected = new URL(loginomAddress(candidate.url))
    const current = new URL(page.url())
    if (current.origin !== expected.origin || current.pathname !== expected.pathname) throw Error("LOGINOM_LOGIN_UNAVAILABLE")
  }
  const network = await trackLoginNetwork(page)
  // Chromium on macOS can abort every in-flight load about a second after launch
  // (net::ERR_CERT_VERIFIER_CHANGED). Loginom never re-requests a failed module, so its form never appears.
  const loginomOrigin = new URL(loginomAddress(candidate.url)).origin
  let moduleFailure = Promise.withResolvers()
  const moduleFailed = request => {
    // Leaving a document aborts its pending loads (net::ERR_ABORTED); that is not a failed module.
    if (request.resourceType?.() === "script" && request.failure?.()?.errorText !== "net::ERR_ABORTED"
      && new URL(request.url()).origin === loginomOrigin) moduleFailure.resolve("module_failed")
  }
  page.on?.("requestfailed", moduleFailed)
  try {
    const response = reload ? null : await measure("login.navigation", () => page.goto(loginomAddress(candidate.url),
      { waitUntil: "commit", timeout: remaining(60_000) }))
    try {
      const timing = response?.request?.()?.timing?.()
      if (timing) {
        const span = (a,b) => Number.isFinite(a) && Number.isFinite(b) && a >= 0 && b >= a ? Math.round(b-a) : null
        await emit({ phase:"login.network", status:"ready", dns_ms:span(timing.domainLookupStart,timing.domainLookupEnd),
          tcp_ms:span(timing.connectStart,timing.secureConnectionStart >= 0 ? timing.secureConnectionStart : timing.connectEnd),
          tls_ms:span(timing.secureConnectionStart,timing.connectEnd), server_ms:span(timing.requestStart,timing.responseStart),
          transfer_ms:span(timing.responseStart,timing.responseEnd) })
      }
    } catch { /* Network timings are optional and contain no URL, headers or body. */ }
    const fieldSelector = (name) => `[data-tid="LoginForm;Login;${name}"]`
    const field = (name) => page.locator(fieldSelector(name))
    const avatarSelector = '[data-tid="MF;cntMain;tlbMainToolbar;btnAvatar"]'
    const avatar = page.locator(avatarSelector)
    const ready = page.locator(`${avatarSelector}:visible, ${fieldSelector("edtUsername")}:visible`).first()
    for (;;) {
      phase = "form"; phaseStarted = performance.now()
      let shown
      try {
        shown = await measure("login.form", () => Promise.race([
          ready.waitFor({ state: "visible", timeout: remaining(60_000) }).then(() => "form"),
          moduleFailure.promise,
        ]))
      } finally {
        await emit(network.snapshot())
      }
      const failedModule = shown === "module_failed"
      phase = "theme"; phaseStarted = performance.now()
      const missing = failedModule || await measure("login.theme", async () => {
        function themeStylesheetMissing() {
          const missing = [...document.querySelectorAll('link[rel~="stylesheet"][href]')].some(link => {
            const url = new URL(link.href, location.href)
            if (url.origin !== location.origin || !/\/packages\/deductor-theme\/build\/resources\/deductor-theme-all(?:-debug)?\.css$/.test(url.pathname)) return false
            try { return !link.sheet || link.sheet.cssRules.length === 0 }
            catch { return true }
          })
          return missing && globalThis.__loginomThemeStartupInteracted === true ? "interacted" : missing
        }
        const observed = await page.evaluate(themeStylesheetMissing)
        if (!observed || reload) return observed
        // At commit a stylesheet may still be loading. Confirm failure before reloading.
        await page.waitForLoadState("domcontentloaded", { timeout: remaining(60_000) })
        return page.evaluate(themeStylesheetMissing)
      })
      if (missing !== true && missing !== "interacted") break
      themeState.failed = true
      if (reload || themeState.reloaded || missing === "interacted" || await avatar.isVisible()) throw Error("LOGINOM_LOGIN_UNAVAILABLE")
      // No credential or workspace gesture has happened. Never reload a page
      // handed to MCP, and never give this recovery a fresh time allowance.
      remaining(60_000)
      themeState.reloaded = true
      await onThemeReload?.({ phase: "theme_reload", reason: failedModule ? "login_module_load_failed" : "theme_stylesheet_rules_missing" })
      moduleFailure = Promise.withResolvers()
      await Promise.all([
        page.waitForEvent("domcontentloaded", { timeout: remaining(60_000) }),
        page.evaluate(() => {
          // Keep the final human-input check and navigation in one browser task:
          // a journal write must not open a window for discarding new input.
          if (globalThis.__loginomThemeStartupInteracted === true) throw Error("LOGINOM_LOGIN_UNAVAILABLE")
          location.reload()
        }),
      ])
    }
    await network.close()
    phase = "form"; phaseStarted = performance.now()
    if (sameOrigin && new URL(page.url()).origin !== new URL(candidate.url).origin)
      throw Error("LOGINOM_LOGIN_UNAVAILABLE")
    let alreadyAuthenticated = false
    if (reload) {
      const fresh = await observeReloadedLoginPage(page, candidate.url, reload)
      if (!fresh || fresh.account && fresh.account !== candidate.username
        || !fresh.account && (!fresh.formVisible || fresh.interacted)) throw Error("LOGINOM_LOGIN_UNAVAILABLE")
      alreadyAuthenticated = fresh.account === candidate.username
    }
    if (!alreadyAuthenticated && !(await avatar.isVisible())) {
      phase = "submit"; phaseStarted = performance.now()
      await measure("login.username", async () => {
        requireLoginAddress()
        await field("edtUsername").locator("input").fill(candidate.username, { timeout: remaining(30_000) })
        await field("edtUsername").locator("input").press("Tab", { timeout: remaining(30_000) })
      })
      const password = field("edtPassword").locator("input")
      // Passwordless accounts may make an already empty field readonly after username lookup.
      await measure("login.password", async () => {
        requireLoginAddress()
        if (candidate.password !== "" || (await password.inputValue()) !== "") await password.fill(candidate.password, { timeout: remaining(30_000) })
      })
      let submitted = false
      await measure("login.submit", () => {
        requireLoginAddress()
        signal?.throwIfAborted()
        if (reload) reload.loginSubmitted = true
        if (onSubmit) {
          onSubmit()
          submitted = true
        }
        return field("btnLogin").click({ timeout: remaining(onSubmit ? loginSubmitTimeout : 30_000) })
      }).catch(error => {
        // A failed click can already have delivered the credential submission.
        if (!submitted) throw error
      })
      const response = await measure("login.response", () => page.waitForFunction(function loginResponse() {
        const avatar = document.querySelector('[data-tid="MF;cntMain;tlbMainToolbar;btnAvatar"]')
        if (avatar && avatar.getBoundingClientRect().width > 0 && avatar.getBoundingClientRect().height > 0 && getComputedStyle(avatar).visibility !== "hidden") return "authenticated"
        // ShowAuthError marks these native Loginom fields. Read only the
        // presence of an error, never return its text across the boundary.
        try {
          const errors = ["edtUsername", "edtPassword", "pnlLoginFormFields"].flatMap(name => {
            const element = document.querySelector(`[data-tid="LoginForm;Login;${name}"]`)
            const field = element && globalThis.Ext?.getCmp(element.id)
            return field?.isVisible?.(true) === true ? field.getActiveErrors?.() ?? [] : []
          }).filter(message => typeof message === "string" && message.trim().length > 0)
          if (errors.some(message => /превышено количество сессий[, ]+допустимых по вашей лицензии|(?:too many|no more) (?:concurrent |active )?sessions|(?:maximum|limit|exceed)[^.!?]*sessions|sessions[^.!?]*(?:license|licence|limit|exceed)/iu.test(message)))
            return "session_limit"
          return errors.length ? "rejected" : false
        } catch { return false }
      }, null, { timeout: remaining(loginResponseTimeout) })).catch(error => {
        original = error
        throw Error("LOGINOM_LOGIN_UNAVAILABLE")
      })
      try {
        const status = await response.jsonValue()
        if (status === "session_limit" && reportSessionLimit) throw Error("LOGINOM_SESSION_LIMIT")
        if (status === "rejected" || status === "session_limit") throw Error("LOGINOM_LOGIN_REJECTED")
      } finally { await response.dispose() }
    }
    phase = "identity"; phaseStarted = performance.now()
    const identity = await measure("login.identity", () => page.evaluate(
      () => globalThis.bg?.app?.Application?.FInstance?.FMainForm?.FMapTree?.FServerConnection?.UserName ?? null,
    ))
    if (identity !== candidate.username) throw Error("LOGINOM_ACCOUNT_MISMATCH")
    return { authenticated: true }
  } catch (error) {
    const ended = performance.now()
    // Only the sanitized diagnostic crosses the browser/host boundary. Never
    // retain the original Error/stack: Playwright call logs can echo inputs.
    const code = ["LOGINOM_LOGIN_REJECTED", "LOGINOM_ACCOUNT_MISMATCH", "LOGINOM_SESSION_LIMIT"].includes(error?.message) ? error.message : "LOGINOM_LOGIN_UNAVAILABLE"
    throw Error(code, { cause: { login: loginFailure(original ?? error, candidate,
      phase, ended - phaseStarted, ended - started) } })
  } finally {
    page.off?.("requestfailed", moduleFailed)
    await network.close()
  }
}

async function observeReloadedLoginPage(page, url, reload) {
  const { origin, pathname } = new URL(loginomAddress(url))
  return page.evaluate(({ origin, pathname, timeOrigin, openDispatched }) => {
    if (location.origin !== origin || location.pathname !== pathname
      || performance.getEntriesByType("navigation")[0]?.type !== "reload"
      || !Number.isFinite(performance.timeOrigin) || timeOrigin !== undefined && performance.timeOrigin !== timeOrigin
      || globalThis.__loginomDockPreparationV1?.document === document && !openDispatched) return null
    const element = document.querySelector('[data-tid="LoginForm;Login;edtUsername"]')
    return { timeOrigin: performance.timeOrigin,
      account: globalThis.bg?.app?.Application?.FInstance?.FMainForm?.FMapTree?.FServerConnection?.UserName || null,
      interacted: globalThis.__loginomThemeStartupInteracted === true,
      formVisible: !!element && element.getBoundingClientRect().width > 0 && getComputedStyle(element).visibility !== "hidden" }
  }, { origin, pathname, timeOrigin: reload.timeOrigin, openDispatched: reload.openDispatched })
}

export async function reauthenticateReloadedPage(context, candidate, { origin, account, packagePath, deadline, signal, reload = {} }) {
  const target = new URL(loginomAddress(candidate.url))
  signal?.throwIfAborted()
  if (target.origin !== origin || candidate.username !== account) return false
  const pages = context.pages().filter(page => !page.isClosed())
  if (pages.length !== 1) return false
  const page = pages[0]
  // The old call can fail as soon as the new document commits. loginPage
  // waits for the new form and checks it again immediately before filling it.
  const observed = await observeReloadedLoginPage(page, candidate.url, reload)
  if (!observed) return false
  reload.timeOrigin = observed.timeOrigin
  signal?.throwIfAborted()
  if (observed.account && observed.account !== account) return false
  if (!observed.account && !observed.interacted && !reload.loginSubmitted)
    await loginPage(page, candidate, { deadline, reload, signal })
  signal?.throwIfAborted()
  const receipt = await page.waitForFunction(({ origin, pathname, account, packagePath, timeOrigin }) => {
    const form = globalThis.bg?.app?.Application?.FInstance?.FMainForm, map = form?.FMapTree
    if (location.origin !== origin || location.pathname !== pathname || performance.timeOrigin !== timeOrigin
      || map?.FServerConnection?.Connected !== true || form.FReconnecting === true
      || map.FServerConnection.UserName !== account) return false
    if (map.PackageNodes?.Count === 0) return true
    const file = map.PackageNodes?.Count === 1 && map.PackageNodes.Items?.(0)?.PackageFileName
    return typeof file === "string" && "/" + file.replaceAll("\\", "/").replace(/^\/+/, "") === packagePath
  }, { origin, pathname: target.pathname, account, packagePath, timeOrigin: reload.timeOrigin },
  { timeout: Math.max(1, Math.min(8000, deadline - Date.now())) })
  await receipt.dispose()
  signal?.throwIfAborted()
  return Date.now() < deadline
}

function loginFailure(error, candidate, phase, duration, elapsed) {
  try {
    const url = new URL(candidate.url)
    const known = [candidate.username, candidate.password, candidate.apiKey, url.username, url.password, ...url.searchParams.values()]
      .filter(value => typeof value === "string" && value.length)
    const redactor = createRedactor(known)
    const endpoint = raw => {
      try {
        const parsed = new URL(raw)
        if (!["http:","https:","ws:","wss:"].includes(parsed.protocol)) return "[URL omitted]"
        parsed.username = ""; parsed.password = ""; parsed.search = ""; parsed.hash = ""
        return parsed.href
      } catch { return "[URL omitted]" }
    }
    const strings = (item, transform) => typeof item === "string" ? transform(item)
      : Array.isArray(item) ? item.map(value=>strings(value,transform))
        : item && typeof item === "object" ? Object.fromEntries(Object.entries(item).map(([key,value])=>[transform(key),strings(value,transform)])) : item
    const urls = value => {
      // Keep nested JSON strings valid until the shared structural policy runs.
      if (/^[\s]*[\[{]/.test(value)) {
        try { return JSON.stringify(strings(JSON.parse(value),urls)) }
        catch { return "[structured login diagnostic omitted]" }
      }
      // A query/fragment may contain raw spaces. Consume its whole line;
      // unsupported/mixed encoded URLs are omitted instead of keeping a tail.
      return value.replace(/\b(?:https?|wss?)(?::|%)[^\r\n]*/gi, endpoint)
        .replace(/\/[^\r\n?#]*[?#][^\r\n]*/g, "[URL omitted]")
    }
    const cleanText = value => {
      let text = value
      // The shared redactor intentionally ignores very short known values;
      // replace only data strings, never serialized JSON syntax or keys before
      // the structured credential policy has run.
      const variants = known.sort((a,b) => b.length - a.length)
        .flatMap(secret => [...new Set([secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1,-1)])])
      for (const variant of variants) text = text.replaceAll(variant, "[redacted]")
      return redactor.maskKnownCases(redactor.text(text), variants)
    }
    const clean = value => {
      let input = String(value)
      if (/^[\s]*[\[{]/.test(input)) {
        try { input = JSON.parse(input) }
        catch { return "[structured login diagnostic omitted]" }
      }
      const redacted = redactor.redact(strings(input,urls))
      if (redacted?.type === "redaction_failure") return "[login diagnostic unavailable]"
      const cleaned = strings(redacted,cleanText)
      return (typeof cleaned === "string" ? cleaned : JSON.stringify(cleaned)).slice(0, 1024)
    }
    return { phase, duration_ms: Math.max(0, Math.round(duration)), elapsed_ms: Math.max(0, Math.round(elapsed)),
      url: clean(endpoint(candidate.url)), original_name: clean(error?.name ?? "Error"),
      original_code: clean(error?.code ?? /net::ERR_[A-Z0-9_]+/.exec(error?.message ?? "")?.[0] ?? "") || null,
      original_message: clean(error?.message ?? error) }
  } catch {
    return { phase, duration_ms: Math.max(0, Math.round(duration)), elapsed_ms: Math.max(0, Math.round(elapsed)),
      original_code: null, original_message: "[login diagnostic unavailable]" }
  }
}

export async function loginBrowser({ browserPath, profile, candidate, httpCachePath, headless = false, keepOpen = false, signal, onContextCreated, onWindowPage, downloadsPath, desktopWindow, windowBounds, network,
  deadline = Date.now() + 150_000, onRetry, onPhase, validationLogout = false, readAuthenticated, reportSessionLimit = false,
  cleanupAbandonedLogin = false }) {
  signal?.throwIfAborted()
  if (!allowsAddress(network, candidate.url)) throw Error("LOGINOM_NETWORK_CLOSED")
  const phase = onPhase ?? (async () => {})
  const dependenciesStarted = performance.now()
  await phase({ phase: "browser.dependencies", status: "starting" })
  const { chromium } = require("playwright-core")
  await phase({ phase: "browser.dependencies", status: "ready", duration_ms: Math.round(performance.now() - dependenciesStarted) })
  const launch = browserLaunch(headless, process.platform, process.env, desktopWindow, windowBounds)
  const chromiumOptions = await chromiumFeatureOptions([
    // Browser traffic is always direct; backend proxy policy is independent.
    ...browserNetworkArguments(network),
    ...browserLoggingArguments(profile),
    ...(httpCachePath && !keepOpen ? [`--disk-cache-dir=${httpCachePath}`, "--disk-cache-size=16777216"] : []),
    ...launch.args,
    ...(!headless && process.platform === "linux" && process.env.WAYLAND_DISPLAY &&
      (process.env.XDG_SESSION_TYPE === "wayland" || !process.env.DISPLAY) ? ["--ozone-platform=wayland"] : []),
  ])
  const profileStarted = performance.now()
  await phase({ phase: "browser.profile", status: "starting" })
  await prepareBrowserProfile(profile, downloadsPath)
  if (httpCachePath && !keepOpen) await mkdir(httpCachePath, { recursive: true, mode: 0o700 })
  await phase({ phase: "browser.profile", status: "ready", duration_ms: Math.round(performance.now() - profileStarted), http_cache: !!httpCachePath && !keepOpen })
  signal?.throwIfAborted()
  // Both attempts share the original admission deadline and the same profile.
  const record = onRetry ?? createExecutionJournal({ directory: profile, metadata: { sessionId: null } })
  // Retry observers run only after confirmed browser close; phase observers
  // run during startup and must never be routed through that callback.
  const themeState = { reloaded: false }
  for (let attempt = 0; attempt < 2; attempt++) {
  signal?.throwIfAborted()
  if (Date.now() >= deadline) throw Error("LOGINOM_LOGIN_UNAVAILABLE")
  const launched = performance.now()
  await phase({ phase: "browser.launch", status: "starting", attempt: attempt + 1 })
  const context = await chromium
    .launchPersistentContext(profile, {
      executablePath: browserPath,
      ...(downloadsPath?{downloadsPath}:{}),
      timeout: Math.max(1, Math.min(30_000, deadline - Date.now())),
      headless,
      chromiumSandbox: true,
      // A retained context belongs to its runtime/cold owner. Its native
      // package close/logout must finish before Playwright closes Chromium.
      handleSIGINT: !keepOpen,
      handleSIGTERM: !keepOpen,
      handleSIGHUP: !keepOpen,
      // Chrome for Testing otherwise writes debug.log beside chrome.exe on
      // Windows, mutating the signed/manifested application payload. Keep all
      // browser state and diagnostics inside the disposable session profile.
      env: { ...browserEnvironment(profile), ...browserDownloadEnvironment(downloadsPath && profile) },
      ...chromiumOptions,
      viewport: launch.viewport,
    })
    .catch(async error => {
      const diagnostic = loginFailure(error, candidate, "browser.launch", performance.now() - launched, performance.now() - launched)
      await phase({ phase: "browser.launch", status: "failed", attempt: attempt + 1, duration_ms: diagnostic.duration_ms })
      throw Error("LOGINOM_BROWSER_START_FAILED", { cause: { name: diagnostic.original_name,
        code: diagnostic.original_code, message: diagnostic.original_message } })
    })
  await phase({ phase: "browser.launch", status: "ready", attempt: attempt + 1,
    duration_ms: Math.round(performance.now() - launched) })
  // launchPersistentContext resolves only after the browser's CDP handshake.
  // This is a readiness milestone, not a second browser or a guessed CDP duration.
  await phase({ phase: "browser.cdp", status: "ready", attempt: attempt + 1 })
  const closing = { promise: undefined }
  const close = () => closing.promise ??= context.close()
  let submitted = false
  const guardedLogin = validationLogout || cleanupAbandonedLogin
  const loginDeadline = guardedLogin ? deadline - loginLogoutTimeout : deadline
  // After submission the browser owns a possibly admitted server session.
  // Drain the login response and let the guarded logout run before closing it.
  const cancel = () => { if (!submitted) void close().catch(() => undefined) }
  signal?.addEventListener("abort", cancel, { once: true })
  const timer = setTimeout(cancel, Math.max(1, deadline - Date.now()))
  try {
    signal?.throwIfAborted()
    // This authenticated page predates MCP; its capability choice must already
    // match the executor's download/byte-verification path on the first load.
    await context.addInitScript({ content: browserDownloadScript(candidate.url) })
    await context.addInitScript({ content: pageSha256Script(candidate.url) })
    if (keepOpen) await context.addInitScript({ content: connectionTimelineScript(candidate.url) })
    await context.addInitScript(() => {
      // A human can interact with the headed startup page before host login.
      // Once that happens, failing startup is safer than reloading their state.
      for (const type of ["pointerdown", "keydown", "input", "change"])
        addEventListener(type, event => {
          if (event.isTrusted) globalThis.__loginomThemeStartupInteracted = true
        }, { capture: true })
    })
    if (onContextCreated) await onContextCreated(context)
    const loginStarted = performance.now()
    await phase({ phase: "login", status: "starting", attempt: attempt + 1 })
    const page = context.pages()[0] ?? (await context.newPage())
    await onWindowPage?.(page)
    let rejected = false, retained = false, result
    try {
      try {
        result = await loginPage(page, candidate, { deadline: loginDeadline, themeState, onThemeReload: record, onPhase: phase,
          sameOrigin: validationLogout || reportSessionLimit, reportSessionLimit,
          ...(guardedLogin ? { signal, onSubmit: () => { submitted = true } } : {}) })
        if (guardedLogin) submitted = true
        await phase({ phase: "login", status: "ready", attempt: attempt + 1, duration_ms: Math.round(performance.now() - loginStarted) })
      } catch (error) {
        rejected = ["LOGINOM_LOGIN_REJECTED", "LOGINOM_SESSION_LIMIT", "LOGINOM_ACCOUNT_MISMATCH"].includes(error?.message)
        await phase({ phase: "login", status: "failed", attempt: attempt + 1, duration_ms: Math.round(performance.now() - loginStarted) })
        throw error
      }
      signal?.throwIfAborted()
      if (readAuthenticated) result = await readAuthenticated(page, loginDeadline)
      else if (validationLogout) {
        // A server can send its root to another path, usually /app/. Work looks for this exact page, so the check names it.
        const opened = new URL(page.url())
        if (opened.pathname !== new URL(loginomAddress(candidate.url)).pathname)
          result = { ...result, address: opened.origin + opened.pathname }
      }
      retained = keepOpen
    } finally {
      if (submitted && !rejected && (validationLogout || cleanupAbandonedLogin && !retained))
        await logoutLoginom(page, candidate, deadline, { onPhase: phase, requireEmpty: cleanupAbandonedLogin })
    }
    if (!keepOpen) {
      await close()
      return result
    }
    // MCP receives this same live context through its public contextGetter API.
    return { ...result, context, page }
  } catch (error) {
    await close().catch(() => { throw Error("LOGINOM_RUNTIME_CLEANUP_FAILED", error?.cause?.login ? { cause: error.cause } : undefined) })
    if (error?.message === "LOGINOM_LOGOUT_UNCONFIRMED" || error?.message === "LOGINOM_RUNTIME_CLEANUP_FAILED") throw error
    signal?.throwIfAborted()
    // Only a classified transient login failure may retry, after confirmed close.
    if (attempt === 0 && !themeState.failed && error?.message === "LOGINOM_LOGIN_UNAVAILABLE" && Date.now() < loginDeadline) {
      await record({ phase: "login_retry", attempt: 2, reason: error.message, login: error.cause?.login ?? null })
      continue
    }
    if (["LOGINOM_ACCOUNT_MISMATCH", "LOGINOM_LOGIN_REJECTED", "LOGINOM_FOCUS_SETUP_FAILED", "LOGINOM_SESSION_LIMIT",
      "LOGINOM_PACKAGE_FOLDER_UNAVAILABLE", "LOGINOM_PACKAGE_INSPECT_FAILED", "LOGINOM_PACKAGE_INSPECT_TIMEOUT",
      "LOGINOM_PACKAGE_NOT_FOUND", "LOGINOM_PACKAGE_ACCESS_DENIED",
      "LOGINOM_PACKAGE_UPLOAD_UNCONFIRMED", "LOGINOM_PACKAGE_UPLOAD_NAME_TAKEN", "LOGINOM_PACKAGE_UPLOAD_UNCERTAIN",
    ].includes(error?.message)) throw error
    throw Error("LOGINOM_LOGIN_UNAVAILABLE", error?.cause?.login ? { cause: error.cause } : undefined)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener("abort", cancel)
  }
  }
}

const logoutMenuTimeout = 2_000

export async function logoutLoginom(page, candidate, deadline, { onPhase = async () => {}, requireEmpty = false } = {}) {
  const started = performance.now()
  const at = tid => page.locator(`[data-tid="${tid}"]`)
  const logoutDeadline = Math.min(Date.now() + loginLogoutTimeout, deadline)
  const timeout = () => {
    const left = logoutDeadline - Date.now()
    if (left <= 0) throw Error("LOGINOM_LOGOUT_UNCONFIRMED")
    return left
  }
  let stage = "owner"
  try {
    const origin = new URL(candidate.url).origin
    if (new URL(page.url()).origin !== origin) throw Error("LOGINOM_LOGOUT_UNCONFIRMED")
    const avatar = at("MF;cntMain;tlbMainToolbar;btnAvatar").filter({ visible: true })
    const owner = await page.waitForFunction(({ origin, username, requireEmpty }) => {
      const map = globalThis.bg?.app?.Application?.FInstance?.FMainForm?.FMapTree
      return location.origin === origin && map?.FServerConnection?.UserName === username
        && (!requireEmpty || map.PackageNodes?.Count === 0)
    }, { origin, username: candidate.username, requireEmpty }, { timeout: timeout() })
    await owner.dispose()
    const command = at("MF;AppMenuForm;btnLogOut").filter({ visible: true })
    // Loginom still finishing its start closes a menu opened meanwhile, so a menu that went away is opened again.
    for (let pressed = false; !pressed;) {
      stage = "avatar"
      if (!await command.isVisible()) await avatar.click({ timeout: timeout() })
      stage = "command"
      pressed = await command.click({ timeout: Math.min(logoutMenuTimeout, timeout()) }).then(() => true, async error => {
        if (error?.name !== "TimeoutError") throw error
        // A press cut off by the limit may still have worked: without the avatar, the login form below decides.
        return !await avatar.isVisible()
      })
    }
    stage = "login-form"
    // The old form can still be mounted when its visible replacement appears.
    await page.locator("html").filter({
      has: at("LoginForm;Login;edtUsername").filter({ visible: true }),
      hasNot: avatar,
    }).waitFor({ state: "attached", timeout: timeout() })
    if (new URL(page.url()).origin !== origin) throw Error("LOGINOM_LOGOUT_UNCONFIRMED")
    await onPhase({ phase: "login.logout", status: "ready", duration_ms: Math.round(performance.now() - started) })
  } catch {
    await onPhase({ phase: "login.logout", status: "failed", stage, duration_ms: Math.round(performance.now() - started) })
    throw Error("LOGINOM_LOGOUT_UNCONFIRMED")
  }
}
