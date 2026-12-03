import test from "node:test"
import { createContext, runInContext } from "node:vm"
import assert from "node:assert/strict"
import { loginPage, reauthenticateReloadedPage } from "../src/connection-check.mjs"

const candidate = { url: "https://example.test/app/?opaque=private-query#private-fragment",
  username: "private-user", password: 'tiny"pass', apiKey: "private-key" }

test("successful login separates network, form, credentials and server response without retaining data", async () => {
  const f = fixture(undefined, undefined), phases = []
  const goto = f.page.goto
  f.page.goto = async (...args) => {
    await goto(...args)
    return { request: () => ({ timing: () => ({ domainLookupStart:0,domainLookupEnd:2,
      connectStart:2,secureConnectionStart:4,connectEnd:10,requestStart:11,responseStart:31,responseEnd:41,
      url:candidate.url,authorization:candidate.password }) }) }
  }
  assert.deepEqual(await loginPage(f.page,candidate,{onPhase:event=>phases.push(event)}),{authenticated:true})
  assert.deepEqual(phases.filter(e=>e.status==='ready').map(e=>e.phase),[
    'login.navigation','login.network','login.form','login.form.network','login.theme','login.username','login.password','login.submit','login.response','login.identity',
  ])
  assert.deepEqual(phases.find(e=>e.phase==='login.network'),{
    phase:'login.network',status:'ready',dns_ms:2,tcp_ms:2,tls_ms:6,server_ms:20,transfer_ms:10,
  })
  for(const e of phases.filter(e=>e.duration_ms!==undefined))assert.ok(Number.isInteger(e.duration_ms)&&e.duration_ms>=0)
  for(const secret of [candidate.username,candidate.password,candidate.apiKey,'private-query','private-fragment'])
    assert.ok(!JSON.stringify(phases).includes(secret))
})

const packagePath = "/cases/saved.lgp"
const reloadBinding = { origin: "https://example.test", account: candidate.username, packagePath }

function reloadedPage() {
  const calls = []
  const state = { formVisible: false, avatarVisible: false, url: candidate.url, navigation: "reload", epoch: 42 }
  const connection = { Connected: true }
  const packages = []
  const map = { FServerConnection: connection, PackageNodes: {
    get Count() { return packages.length },
    Items: i => ({ PackageFileName: packages[i] }),
  } }
  const form = { FMapTree: map }
  const visible = { getBoundingClientRect: () => ({ width: 10, height: 10 }) }
  const document = {
    querySelectorAll: () => [],
    querySelector: selector => selector.includes("edtUsername") && state.formVisible
      || selector.includes("btnAvatar") && state.avatarVisible ? visible : null,
  }
  const browser = createContext({ document, getComputedStyle: () => ({ visibility: "visible" }),
    bg: { app: { Application: { FInstance: { FMainForm: form } } } },
    performance: { get timeOrigin() { return state.epoch }, getEntriesByType: () => [{ type: state.navigation }] },
  })
  const evaluate = async (fn, arg) => {
    browser.location = new URL(state.url)
    browser.arg = arg
    return runInContext("(" + fn.toString() + ")(arg)", browser)
  }
  const signIn = (account = candidate.username) => {
    connection.UserName = account
    state.formVisible = false
    state.avatarVisible = true
  }
  const page = {
    isClosed: () => false,
    url: () => state.url,
    locator: selector => {
      const name = selector.split(";").at(-1).split('"')[0]
      const field = {
        locator: () => field,
        first: () => ({ waitFor: async () => {
          state.formVisible = true
          state.onForm?.()
        } }),
        isVisible: async () => state.avatarVisible,
        fill: async () => { calls.push(name); state.onFill?.(name) },
        press: async () => { state.onTab?.() },
        click: async () => { calls.push(name); signIn(); state.onSubmit?.() },
      }
      return field
    },
    evaluate,
    waitForFunction: async (fn, arg) => {
      state.onPoll?.(arg)
      const result = await evaluate(fn, arg)
      if (!result) throw Error("Fixture condition did not become true")
      return { jsonValue: async () => result, dispose: async () => {} }
    },
  }
  const context = { pages: () => [page] }
  return { calls, state, connection, form, packages, browser, signIn, context,
    recover: (options = {}, saved = candidate) => reauthenticateReloadedPage(context, saved,
      { ...reloadBinding, deadline: Date.now() + 120_000, ...options }) }
}

test("reload waits for the native form and authenticates on the original document", async () => {
  const f = reloadedPage()
  assert.equal(await f.recover(), true)
  assert.deepEqual(f.calls, ["edtUsername", "edtPassword", "btnLogin"])
})

for (const [name, change, options, saved] of [
  ["saved server differs", () => {}, { origin: "https://other.test" }],
  ["saved account differs", () => {}, {}, { ...candidate, username: "other" }],
  ["live origin differs", f => { f.state.url = "https://other.test/app/" }],
  ["live pathname differs", f => { f.state.url = "https://example.test/other/" }],
  ["navigation is not reload", f => { f.state.navigation = "navigate" }],
  ["reload document already changed", () => {}, { reload: { timeOrigin: 41 } }],
  ["prepared by another call", f => { f.browser.__loginomDockPreparationV1 = { document: f.browser.document } }],
  ["manual account differs", f => f.signIn("other")],
]) test("reload refuses before credentials when " + name, async () => {
  const f = reloadedPage()
  change(f)
  assert.equal(await f.recover(options, saved), false)
  assert.deepEqual(f.calls, [])
})

for (const [name, change, calls] of [
  ["form disappeared", f => { f.state.onForm = () => { f.state.formVisible = false } }, []],
  ["human touched the form during the wait", f => { f.state.onForm = () => { f.browser.__loginomThemeStartupInteracted = true } }, []],
  ["document changed during the wait", f => { f.state.onForm = () => { f.state.epoch++ } }, []],
  ["same-server path changed before password", f => { f.state.onTab = () => { f.state.url = "https://example.test/other/" } }, ["edtUsername"]],
  ["origin changed before submit", f => { f.state.onFill = name => {
    if (name === "edtPassword") f.state.url = "https://other.test/app/"
  } }, ["edtUsername", "edtPassword"]],
]) test("reload stops credential gestures when " + name, async () => {
  const f = reloadedPage()
  change(f)
  await assert.rejects(f.recover(), /LOGINOM_LOGIN_UNAVAILABLE/)
  assert.deepEqual(f.calls, calls)
})

test("reload adopts verified manual login and an already open exact saved package", async () => {
  const f = reloadedPage()
  f.browser.__loginomThemeStartupInteracted = true
  f.signIn()
  f.packages.push("cases\\saved.lgp")
  assert.equal(await f.recover(), true)
  assert.deepEqual(f.calls, [])
})

for (const [name, change] of [
  ["foreign open package", f => f.packages.push("/other/saved.lgp")],
  ["more than one open package", f => f.packages.push(packagePath, "/other.lgp")],
  ["disconnected native account", f => { f.connection.Connected = false }],
  ["reconnecting native account", f => { f.form.FReconnecting = true }],
  ["account changed before receipt", f => { f.connection.UserName = "other" }],
  ["document changed before receipt", f => { f.state.epoch++ }],
  ["origin changed before receipt", f => { f.state.url = "https://other.test/app/" }],
  ["pathname changed before receipt", f => { f.state.url = "https://example.test/other/" }],
]) test("manual login refuses " + name, async () => {
  const f = reloadedPage()
  f.signIn()
  f.state.onPoll = () => change(f)
  await assert.rejects(f.recover(), /Fixture condition/)
  assert.deepEqual(f.calls, [])
})

test("a canceled reload retains the document and accepts later manual sign-in", async () => {
  const f = reloadedPage()
  const signal = new AbortController(), reload = {}
  f.state.onForm = () => signal.abort()
  await assert.rejects(f.recover({ reload, signal: signal.signal }))
  assert.deepEqual(reload, { timeOrigin: 42 })
  assert.deepEqual(f.calls, [])
  f.signIn()
  assert.equal(await f.recover({ reload }), true)
  assert.deepEqual(f.calls, [])
})

test("cancellation after submit never submits a second time", async () => {
  const f = reloadedPage()
  const signal = new AbortController(), reload = {}
  f.state.onSubmit = () => { f.connection.UserName = undefined; signal.abort() }
  await assert.rejects(f.recover({ reload, signal: signal.signal }))
  assert.deepEqual(reload, { timeOrigin: 42, loginSubmitted: true })
  f.state.onPoll = () => f.signIn()
  assert.equal(await f.recover({ reload }), true)
  assert.deepEqual(f.calls, ["edtUsername", "edtPassword", "btnLogin"])
})

function fixture(failure, error, authenticated = false, rejected = false) {
  const calls = []
  let loggedIn = authenticated
  const run = async (phase, action, value) => {
    calls.push({ phase, action, value })
    if (failure === phase + ":" + action) throw error
  }
  const field = selector => ({
    locator: () => field(selector),
    fill: value => run("submit", "fill", value),
    press: value => run("submit", "press", value),
    inputValue: async () => { await run("submit", "password"); return "" },
    click: async () => { await run("submit", "click"); loggedIn = true },
  })
  const avatar = {
    first: () => ({ waitFor: async options => {
      assert.deepEqual(options, {state:"visible",timeout:60000}); await run("form", "wait")
    } }),
    isVisible: async () => { await run("form", "visible"); return loggedIn },
    waitFor: async options => { assert.deepEqual(options, {state:"visible",timeout:30000}); await run("submit", "wait") },
  }
  const page = {
    waitForFunction: async (fn, arg, options) => {
      assert.equal(arg, null)
      assert.deepEqual(options, {timeout:30000})
      if (!rejected) await run("submit", "wait")
      const context = createContext({
        document: { querySelector: selector => selector.includes("btnAvatar")
          ? rejected ? null : { getBoundingClientRect: () => ({ width: 10, height: 10 }) }
          : { id: selector } },
        getComputedStyle: () => ({ visibility: "visible" }),
        Ext: { getCmp: () => ({ isVisible: () => true, getActiveErrors: () => [rejected] }) },
      })
      const status = runInContext(`(${fn})()`, context)
      assert.ok(status)
      return { jsonValue: async () => status, dispose: async () => {} }
    },
    goto: async (url, options) => { assert.equal(url, "https://example.test/app/?opaque=private-query&testable=true#private-fragment")
      assert.deepEqual(options, {waitUntil:"commit",timeout:60000}); await run("goto", "navigate") },
    locator: selector => selector.includes("btnAvatar") ? avatar : field(selector),
    evaluate: async fn => {
      if (fn.name === "themeStylesheetMissing") return false
      await run("identity", "read"); return failure === "identity:mismatch" ? "other" : candidate.username
    },
  }
  return { calls, page }
}

for (const [failure, code] of [
  ["goto:navigate", "LOGINOM_LOGIN_UNAVAILABLE"], ["form:wait", "LOGINOM_LOGIN_UNAVAILABLE"],
  ["form:visible", "LOGINOM_LOGIN_UNAVAILABLE"], ["submit:fill", "LOGINOM_LOGIN_UNAVAILABLE"],
  ["submit:click", "LOGINOM_LOGIN_UNAVAILABLE"], ["submit:wait", "LOGINOM_LOGIN_UNAVAILABLE"],
  ["identity:read", "LOGINOM_LOGIN_UNAVAILABLE"], ["identity:mismatch", "LOGINOM_ACCOUNT_MISMATCH"],
]) test("login diagnostic retains the failed phase without retry: " + failure, async () => {
  const original = Object.assign(Error("socket failed net::ERR_CONNECTION_RESET"), { name:"TimeoutError", code:"ECONNRESET" })
  const f = fixture(failure, original)
  const before = performance.now()
  await assert.rejects(loginPage(f.page, candidate), error => {
    assert.equal(error.message, code)
    const diagnostic = error.cause.login
    assert.equal(diagnostic.phase, failure.split(":")[0])
    assert.ok(Number.isInteger(diagnostic.duration_ms) && diagnostic.duration_ms >= 0)
    assert.ok(diagnostic.elapsed_ms >= diagnostic.duration_ms && diagnostic.elapsed_ms <= performance.now() - before + 2)
    assert.equal(diagnostic.url, "https://example.test/app/")
    assert.equal(diagnostic.original_code, failure.endsWith("mismatch") ? null : "ECONNRESET")
    assert.equal(diagnostic.original_name, failure.endsWith("mismatch") ? "Error" : "TimeoutError")
    assert.equal(diagnostic.original_message, failure.endsWith("mismatch") ? code : original.message)
    assert.ok(!("stack" in diagnostic))
    return true
  })
  assert.equal(f.calls.filter(call => call.phase === "goto").length, 1)
  assert.ok(f.calls.filter(call => call.action === "click").length <= 1)
  assert.ok(f.calls.every(call => ["goto","form","submit","identity"].indexOf(call.phase) <= ["goto","form","submit","identity"].indexOf(failure.split(":")[0])))
})

test("an observed login form error remains rejected without retaining its text", async () => {
  const f = fixture("submit:wait", Object.assign(Error("avatar timeout"), { name: "TimeoutError" }), false, "Неверный пароль")
  await assert.rejects(loginPage(f.page, candidate), error => {
    assert.equal(error.message, "LOGINOM_LOGIN_REJECTED")
    assert.equal(error.cause.login.phase, "submit")
    assert.equal(error.cause.login.original_name, "Error")
    return true
  })
})

for (const native of [
  "Превышено количество сессий, допустимых по вашей лицензии (private detail)",
  "The maximum number of sessions allowed by your license has been exceeded (private detail)",
]) test("the short session recognizes a localized license limit without copying the native message", async () => {
  const f = fixture(undefined, undefined, false, native)
  await assert.rejects(loginPage(f.page, candidate, { reportSessionLimit: true }), error => {
    assert.equal(error.message, "LOGINOM_SESSION_LIMIT")
    assert.ok(!JSON.stringify(error.cause).includes(native))
    return true
  })
  await assert.rejects(loginPage(fixture(undefined, undefined, false, native).page, candidate), {
    message: "LOGINOM_LOGIN_REJECTED",
  })
})

test("login failure strips query, fragment, userinfo, credentials and authorization before retaining text", async () => {
  const message = `page.goto: net::ERR_CERT_AUTHORITY_INVALID at https://url-user:url-pass@example.test/app/?unknown=not-a-known-secret#fragment-token
encoded ${encodeURIComponent("https://example.test/app/?unknown=encoded-query#encoded-fragment")}; relative /app/?opaque=relative-query#relative-fragment
candidate ${candidate.url}; username ${candidate.username}; password ${candidate.password}; encoded ${encodeURIComponent(candidate.password)}; escaped ${JSON.stringify(candidate.password)}
api_key=${candidate.apiKey}
Authorization: Bearer unknown-header-secret
Cookie: session=unknown-cookie-secret`
  const f = fixture("goto:navigate", Error(message))
  await assert.rejects(loginPage(f.page, candidate), error => {
    const diagnostic = error.cause.login, serialized = JSON.stringify(error.cause)
    assert.equal(error.message, "LOGINOM_LOGIN_UNAVAILABLE")
    assert.equal(diagnostic.original_code, "net::ERR_CERT_AUTHORITY_INVALID")
    assert.match(diagnostic.original_message, /https:\/\/example.test\/app\//)
    for (const secret of [candidate.username,candidate.password,encodeURIComponent(candidate.password),candidate.apiKey,
      "private-query","private-fragment","url-user","url-pass","not-a-known-secret","fragment-token","encoded-query","encoded-fragment",
      "relative-query","relative-fragment","unknown-header-secret","unknown-cookie-secret"])
      assert.ok(!serialized.includes(secret),secret)
    assert.ok(!diagnostic.original_message.includes("?"))
    return true
  })
})

test("failed-phase duration excludes earlier successful navigation", async () => {
  const f = fixture("identity:read", Error("identity failed"))
  const goto = f.page.goto
  f.page.goto = async (...args) => { await new Promise(resolve=>setTimeout(resolve,25)); return goto(...args) }
  await assert.rejects(loginPage(f.page,candidate), error => {
    assert.equal(error.cause.login.phase,"identity")
    assert.ok(error.cause.login.elapsed_ms >= error.cause.login.duration_ms + 15)
    return true
  })
})

test("structured error messages cannot retain unknown cookie or token fields", async () => {
  const f = fixture("form:wait", Error(JSON.stringify({error:"form failed",cookie:"unknown-cookie",token:"unknown-token"})))
  await assert.rejects(loginPage(f.page,candidate), error => {
    const message=error.cause.login.original_message
    assert.match(message,/form failed/)
    assert.ok(!message.includes("unknown-cookie")); assert.ok(!message.includes("unknown-token"))
    return true
  })
})

test("candidate URL query with raw spaces is canonicalized as one complete URL", async () => {
  const f=fixture("goto:navigate",Error("Navigation unavailable"))
  // Synthetic raw query whitespace accepted by the URL parser.
  f.page.goto=async()=>{throw Error("Navigation unavailable")}
  await assert.rejects(loginPage(f.page,{...candidate,url:"https://example.test/app/?opaque=public SYNTHETIC_PRIVATE_QUERY#SYNTHETIC_FRAGMENT"}),error=>{
    assert.equal(error.cause.login.url,"https://example.test/app/")
    assert.doesNotMatch(JSON.stringify(error.cause),/SYNTHETIC_PRIVATE_QUERY|SYNTHETIC_FRAGMENT/)
    return true
  })
})

test("partly encoded and whitespace-bearing message URLs cannot retain query tails", async () => {
  for(const url of ["https:%2F%2Fexample.test%2Fapp%2F?opaque=public SYNTHETIC_PRIVATE_QUERY#SYNTHETIC_FRAGMENT",
    "https%253A%252F%252Fexample.test%252Fapp?opaque=SYNTHETIC_PRIVATE_QUERY#SYNTHETIC_FRAGMENT",
    "https://[invalid/?opaque=public SYNTHETIC_PRIVATE_QUERY#SYNTHETIC_FRAGMENT",
    "https://example.test/app/?opaque=public SYNTHETIC_PRIVATE_QUERY#SYNTHETIC_FRAGMENT"]){
    const f=fixture("goto:navigate",Error("Navigation failed "+url))
    await assert.rejects(loginPage(f.page,candidate),error=>{
      assert.doesNotMatch(JSON.stringify(error.cause),/SYNTHETIC_PRIVATE_QUERY|SYNTHETIC_FRAGMENT/)
      return true
    })
  }
})

test("syntax-like short credentials cannot defeat structured redaction", async () => {
  for(const password of ['"',"\\","{","k"]){
    const f=fixture("goto:navigate",Error(JSON.stringify({error:"form failed",nested:[{cookie:"SYNTHETIC_PRIVATE_COOKIE",token:"SYNTHETIC_PRIVATE_TOKEN"}]})))
    await assert.rejects(loginPage(f.page,{...candidate,password}),error=>{
      const message=error.cause.login.original_message
      assert.doesNotMatch(message,/SYNTHETIC_PRIVATE_COOKIE|SYNTHETIC_PRIVATE_TOKEN/)
      assert.doesNotThrow(()=>JSON.parse(message))
      return true
    })
  }
})

test("nested JSON strings retain structural redaction while their URL query is removed", async () => {
  const nested=JSON.stringify({cookie:"SYNTHETIC_PRIVATE_COOKIE",url:"https://example.test/?opaque=public SYNTHETIC_PRIVATE_QUERY#SYNTHETIC_FRAGMENT",token:"SYNTHETIC_PRIVATE_TOKEN"})
  const f=fixture("goto:navigate",Error(JSON.stringify({detail:nested})))
  await assert.rejects(loginPage(f.page,{...candidate,password:'"'}),error=>{
    assert.doesNotMatch(error.cause.login.original_message,/SYNTHETIC_PRIVATE_COOKIE|SYNTHETIC_PRIVATE_TOKEN|SYNTHETIC_PRIVATE_QUERY|SYNTHETIC_FRAGMENT/)
    assert.doesNotThrow(()=>JSON.parse(error.cause.login.original_message))
    return true
  })
})

test("login redacts short credentials and bounds arbitrary error fields", async () => {
  for (const password of ["z!", "ab"]) {
    const f = fixture("submit:click", Object.assign(Error((password + " ").repeat(3000)), {code:password,name:password}))
    await assert.rejects(loginPage(f.page, {...candidate,password}), error => {
      const diagnostic = error.cause.login
      for (const value of [diagnostic.original_message,diagnostic.original_code,diagnostic.original_name]) {
        assert.ok(!value.includes(password)); assert.ok(value.length <= 1024)
      }
      return true
    })
  }
})

test("login diagnostics mask known secret case variants including short credentials", async () => {
  const f = fixture("submit:click", Error("aB qz7casevalue qz7case"));
  await assert.rejects(loginPage(f.page, {...candidate,password:"Ab",apiKey:"QZ7CASEVALUE"}), error => {
    assert.equal(error.cause.login.original_message, "[redacted] [redacted] qz7case");
    return true
  })
})

test("successful and already authenticated logins keep the original gestures and result", async () => {
  for (const authenticated of [false,true]) {
    const f = fixture(null, null, authenticated)
    assert.deepEqual(await loginPage(f.page, candidate), {authenticated:true})
    assert.equal(f.calls.filter(call => call.action === "click").length, authenticated ? 0 : 1)
    assert.equal(f.calls.filter(call => call.phase === "identity").length, 1)
  }
})
