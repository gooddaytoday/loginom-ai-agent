import test from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { fork } from "node:child_process"
import { once } from "node:events"
import { createHash } from "node:crypto"
import { constants } from "node:fs"
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import { ACTION_CATALOG_ROOT } from "../client/lib/action-catalog.mjs"

const browserTest = {
  skip: (process.platform !== "linux" || !process.env.LOGINOM_DOCK_TEST_BROWSER) && "Linux fixture: set LOGINOM_DOCK_TEST_BROWSER to pinned Chromium",
  timeout: 30000,
}

async function managedLogin(t, respond) {
  const root = await mkdtemp(join(tmpdir(), "login-diagnostics-")), resources = join(root,"resources"), stateDir = join(root,"validation")
  let server, child
  t.after(async()=>{
    if(child && child.exitCode===null && child.signalCode===null){
      const exited=once(child,"exit");child.kill("SIGKILL");await exited
    }
    if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
    await chmod(stateDir,0o700).catch(()=>{})
    await rm(root,{recursive:true,force:true})
  })
  await mkdir(join(resources,"bin"),{recursive:true})
  await copyFile(process.execPath,join(resources,"bin/node"),constants.COPYFILE_FICLONE)
  // Real pinned Chromium and its adjacent shared libraries; no fake browser,
  // Loginom credentials or external stand is involved in this regression.
  await cp(dirname(process.env.LOGINOM_DOCK_TEST_BROWSER),join(resources,"browser"),{recursive:true,mode:constants.COPYFILE_FICLONE})
  const browser = "browser/"+basename(process.env.LOGINOM_DOCK_TEST_BROWSER)
  const files = await Promise.all(["bin/node",browser].map(async path => ({path,
    sha256:createHash("sha256").update(await readFile(join(resources,path))).digest("hex")})))
  await writeFile(join(resources,"resource-manifest.json"),JSON.stringify({protocol:1,nodeVersion:process.versions.node,node:"bin/node",browser,files}))
  server = createServer((request, response) => respond(request, response, stateDir))
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve))
  child = fork(fileURLToPath(new URL("../src/managed-entry.mjs",import.meta.url)),[],{
    execPath:join(resources,"bin/node"),execArgv:[],stdio:["ignore","ignore","ignore","ipc"],
  })
  const url = `http://127.0.0.1:${server.address().port}/app/`
  const request = (operation, input) => {
    const reply = once(child, "message", { signal: AbortSignal.timeout(20000) }).then(([message]) => message)
    child.send({ id: operation, operation, input })
    return reply
  }
  return {
    stateDir, url,
    start: (connection = {}, options = {}) => request("start", {
      protocol: 1, generation: 1, chat: "test", stateDir, resources, validation: true, headless: true,
      connection: { url, username: "secret-user", password: "secret-password", apiKey: "secret-key", ...connection },
      ...options,
    }),
    async close() {
      const exited = once(child, "exit", { signal: AbortSignal.timeout(5000) })
      assert.deepEqual(await request("close"), { id: "close", result: { closed: true } })
      assert.deepEqual(await exited, [0, null])
    },
    async phases({ all = false } = {}) {
      const names = all ? (await readdir(stateDir)).filter(name => /^startup-phases.*\.jsonl$/.test(name)) : ["startup-phases.jsonl"]
      const journals = await Promise.all(names.map(name => readFile(join(stateDir, name), "utf8")))
      return journals.flatMap(journal => journal.trimEnd().split("\n").map(line => JSON.parse(line)))
    },
  }
}

for (const writable of [true,false]) test("managed login retains sanitized navigation failure outside validation profile, writable="+writable, browserTest, async t => {
  const fixture = await managedLogin(t, async (_request, response, stateDir) => {
    if (!writable) await chmod(stateDir, 0o500)
    response.destroy()
  })
  const { stateDir, url } = fixture
  const failure = await fixture.start({ url: url + "?opaque=public secret-query#secret-fragment" })
  const cause=failure.startupDiagnostics?.[0]?.error?.cause
  assert.match(cause.code,/^net::ERR_/)
  assert.match(cause.message,/page.goto/)
  assert.ok(Number.isInteger(cause.duration_ms)&&cause.duration_ms>=0)
  assert.ok(cause.elapsed_ms>=cause.duration_ms)
  // Startup evidence is part of the private IPC contract, including when the
  // sanitized file cannot be retained. Keep the complete response assertion.
  assert.deepEqual(failure,{id:"start",error:"LOGINOM_LOGIN_UNAVAILABLE",startupDiagnostics:[{
    phase:"runtime.start",retry:false,error:{name:"Error",code:"",message:"LOGINOM_LOGIN_UNAVAILABLE",
      cause:{name:"Error",code:cause.code,message:cause.message,phase:"goto",duration_ms:cause.duration_ms,
        elapsed_ms:cause.elapsed_ms,url}},
  }]})
  for(const secret of ["secret-query","secret-fragment","secret-user","secret-password","secret-key","?"])
    assert.ok(!JSON.stringify(failure).includes(secret),secret)
  await fixture.close()
  // Host removes exactly this validation subtree after check; diagnostics
  // must remain readable without retaining the private browser profile.
  await chmod(stateDir,0o700)
  await rm(join(stateDir,"generations"),{recursive:true,force:true})
  const names=(await readdir(stateDir)).filter(name=>name.startsWith("login-failure-"))
  if(!writable){assert.deepEqual(names,[]);return}
  assert.equal(names.length,1)
  const path=join(stateDir,names[0]),text=await readFile(path,"utf8"),diagnostic=JSON.parse(text)
  assert.equal(diagnostic.code,"LOGINOM_LOGIN_UNAVAILABLE");assert.equal(diagnostic.phase,"goto")
  assert.match(diagnostic.original_code,/^net::ERR_/)
  assert.match(diagnostic.original_message,/page.goto/)
  assert.equal(diagnostic.url,url)
  assert.ok(Number.isInteger(diagnostic.duration_ms)&&diagnostic.duration_ms>=0)
  assert.ok(diagnostic.elapsed_ms>=diagnostic.duration_ms)
  if(process.platform!=="win32")assert.equal((await stat(path)).mode&0o777,0o600)
  for(const secret of ["secret-query","secret-fragment","secret-user","secret-password","secret-key","?"])
    assert.ok(!text.includes(secret),secret)
})

for (const [outcome, title, expected] of [
  ["success", "omits navigation after confirmed logout", ["login.logout ready"]],
  ["password", "journals navigation after an incorrect password", ["login.navigation starting", "login.navigation ready"]],
  ["logout", "journals navigation before an unconfirmed logout", ["login.navigation starting", "login.navigation ready", "login.logout failed"]],
]) test("managed validation " + title, browserTest, async t => {
    let logouts = 0
    const fixture = await managedLogin(t, (request, response) => {
      if (request.url === "/logout") {
        logouts++
        response.writeHead(outcome === "logout" ? 500 : 204).end()
        return
      }
      response.setHeader("Content-Type", "text/html")
      response.end(`<label data-tid="LoginForm;Login;edtUsername"><input id="user"></label>
        <label id="password-field" data-tid="LoginForm;Login;edtPassword"><input id="password" type="password"></label>
        <button data-tid="LoginForm;Login;btnLogin" onclick="login()">Log in</button>
        <button id="avatar" data-tid="MF;cntMain;tlbMainToolbar;btnAvatar" hidden onclick="logout.hidden = false">User</button>
        <button id="logout" data-tid="MF;AppMenuForm;btnLogOut" hidden onclick="signOut()">Log out</button>
        <script>
          function login() {
            if (password.value !== "fixture-password") {
              window.Ext = { getCmp: id => id === "password-field" ? {
                isVisible: () => true, getActiveErrors: () => ["Invalid credentials"]
              } : undefined }
              return
            }
            window.bg = { app: { Application: { FInstance: { FMainForm: { FMapTree: {
              FServerConnection: { UserName: user.value }
            } } } } } }
            user.parentElement.hidden = true
            avatar.hidden = false
          }
          async function signOut() {
            if (!(await fetch("/logout", { method: "POST" })).ok) return
            logout.hidden = avatar.hidden = true
            user.parentElement.hidden = false
          }
        </script>`)
    })
    const reply = await fixture.start({ password: outcome === "password" ? "wrong-password" : "fixture-password" }, { validationLogout: true })
    if (outcome === "success") assert.deepEqual(reply, { id: "start", result: { checked: true, protocol: 1, generation: 1 } })
    else assert.equal(reply.error, outcome === "password" ? "LOGINOM_LOGIN_REJECTED" : "LOGINOM_LOGOUT_UNCONFIRMED")
    const relevant = journal => journal.filter(row => ["login.navigation", "login.logout"].includes(row.phase))
      .map(row => row.phase + " " + row.status)
    assert.deepEqual(relevant(await fixture.phases()), expected)
    if (outcome === "success") assert.deepEqual(relevant(await fixture.phases({ all: true })), expected)
    assert.equal(logouts, outcome === "password" ? 0 : 1)
    await fixture.close()
  },
)

test("managed validation journals navigation when it times out", browserTest, async t => {
  let requests = 0
  const fixture = await managedLogin(t, () => { requests++ })
  const reply = await fixture.start({}, { startupDeadline: Date.now() + 8000 })
  assert.equal(reply.error, "LOGINOM_LOGIN_UNAVAILABLE")
  assert.match(reply.startupDiagnostics[0].error.cause.message, /page.goto: Timeout/)
  assert.ok(requests > 0)
  const journal = await fixture.phases()
  assert.deepEqual(journal.filter(row => row.phase === "login.navigation").map(row => row.status), ["starting", "failed"])
  await fixture.close()
})

for (const throwing of [false, true]) test(`a viewer startup refusal records fixed codes after login (exception=${throwing})`, {
  ...browserTest,
  skip: browserTest.skip || (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY),
}, async t => {
  const fixture = await managedLogin(t, (_request, response) => {
    response.setHeader("Content-Type", "text/html")
    response.end(`<button data-tid="MF;cntMain;tlbMainToolbar;btnAvatar" id="avatar" onclick="logout.hidden = false">User</button>
      <button data-tid="MF;AppMenuForm;btnLogOut" id="logout" hidden onclick="signOut()">Log out</button>
      <label data-tid="LoginForm;Login;edtUsername" id="loginForm" hidden>Login <input></label>
      <div data-tid="MF;cntMain;cntWorkspace;Workspace;t.br;tb" class="x-tab-active">Home</div>
      <button data-tid="MF;TF;HomePage;btnCreateUnsavedPackage">New package</button>
      ${throwing ? "" : '<div role="dialog">SYNTHETIC_PRIVATE_DIALOG</div>'}
      <script>
        const map = { PackageNodes: { Count: 0 }, FServerConnection: {
          UserName: "secret-user", Connected: true, Session: { get_FileStorage: () => ({
            FileExists(path) {
              if (${throwing} && path.endsWith("/Copy.lgp")) {
                const error = new Error("SYNTHETIC_PRIVATE_DIALOG")
                error.code = "SYNTHETIC_PRIVATE_CODE"
                error.stack = "SYNTHETIC_PRIVATE_STACK"
                throw error
              }
              return false
            },
          }) },
        } }
        window.bg = { app: { Version: "7.4.2", Application: { FInstance: {
          FMainForm: { FReconnecting: false, FMapTree: map },
        } } } }
        function signOut() {
          avatar.hidden = logout.hidden = true
          loginForm.hidden = false
        }
      </script>`)
  })
  const release = "2026.11.16-rest-save-linux-candidate"
  const manifest = await readFile(new URL(`../executor/catalog-releases/${release}/manifest.json`, import.meta.url))
  const reply = await fixture.start({}, {
    validation: false,
    headless: false,
    packageView: "/secret-user/Copy.lgp",
    actionManifestUri: `${ACTION_CATALOG_ROOT}/releases/${release}/manifest.json`,
    actionManifestSha256: createHash("sha256").update(manifest).digest("hex"),
  })
  await fixture.close()

  const journal = await readFile(join(fixture.stateDir, "startup-failures.jsonl"), "utf8")
  const [failure] = journal.trim().split("\n").map(line => JSON.parse(line))
  assert.equal(reply.error, "LOGINOM_PACKAGE_VIEW_FAILED", JSON.stringify(failure.error))
  const phases = await fixture.phases()
  assert.ok(phases.some(row => row.phase === "login" && row.status === "ready"))
  assert.equal(failure.phase, "package-view.open")
  const privateData = /secret-user|secret-password|secret-key|SYNTHETIC_PRIVATE_/
  assert.ok(!privateData.test(journal), "startup journal contains data from the exception or dialog")
  assert.ok(!privateData.test(JSON.stringify(reply)), "startup diagnostics sent to Host contain private data")
  const reason = throwing ? "PREPARATION_INTERRUPTED" : "UI_BLOCKED"
  const phase = throwing ? "check_missing_package" : "workspace_entry_ready"
  assert.deepEqual(failure.error, {
    code: "LOGINOM_PACKAGE_VIEW_FAILED", message: "LOGINOM_PACKAGE_VIEW_FAILED",
    cause: { code: reason, message: reason, phase },
  })
})
