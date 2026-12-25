import test from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { productBrowserExecutable } from "../client/test/support/chromium-fixture.mjs"
import { loginBrowser } from "../src/connection-check.mjs"
import { readStoredPackage } from "../src/package-folder.mjs"

const browserPath = process.env.LOGINOM_DOCK_TEST_BROWSER
const storedDownload = "stored package download with hidden duplicate logout controls"
// The page's own reason must outlive the login wrapper, which calls everything it does not know a failed login.
const refusals = ["LOGINOM_PACKAGE_NOT_FOUND", "LOGINOM_PACKAGE_ACCESS_DENIED"]

for (const mode of ["deferred script", "hidden avatar", "remounted logout form", storedDownload, "refused logout", "a menu closed by the end of the start", "redirected root", ...refusals]) {
  test("validation with " + mode, { skip: !browserPath, timeout: 60_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "validation-timing-"))
    const paths = []
    const controller = new AbortController()
    let closeTimer
    let session = false
    const download = mode === storedDownload
    const server = createServer((request, response) => {
      const path = new URL(request.url, "http://localhost").pathname
      paths.push(path)
      if (path === "/login") {
        session = true
        return response.writeHead(204).end()
      }
      if (path === "/logout") {
        if (mode === "refused logout") return response.writeHead(503).end()
        session = false
        return response.writeHead(204).end()
      }
      if (path === "/deferred.js") return
      if (path === "/" && mode === "redirected root") return response.writeHead(302, { Location: "/app/" }).end()
      if (path !== "/app/") return response.writeHead(404).end()
      if (mode === "deferred script" || mode === "hidden avatar") {
        clearTimeout(closeTimer)
        closeTimer = setTimeout(() => controller.abort(Error("LOGINOM_HOST_CLOSED")), 8_000)
      }
      // Loginom still finishing its start closes the menu that was opened meanwhile (slow computers, right after a package read).
      const opens = mode === "a menu closed by the end of the start" ? "out.hidden = !window.opened; window.opened = true" : "out.hidden=false"
      const workspace = `<div id="workspace" hidden>
        <button data-tid="MF;cntMain;tlbMainToolbar;btnAvatar" onclick="${opens}">Account</button>
        <button data-tid="MF;AppMenuForm;btnLogOut" id="out" hidden>Logout</button>
      </div>`
      response.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html>
        ${mode === "deferred script" ? '<script defer src="/deferred.js"></script>' : ""}
        ${mode === "hidden avatar" ? workspace : ""}
        ${download ? `<template id="staleControls"><div hidden>
          <button data-tid="MF;cntMain;tlbMainToolbar;btnAvatar">Hidden avatar</button>
          <button data-tid="MF;AppMenuForm;btnLogOut">Hidden logout</button>
        </div></template>` : ""}
        <form id="form">
          <label data-tid="LoginForm;Login;edtUsername"><input name="username"></label>
          <label data-tid="LoginForm;Login;edtPassword"><input name="password" type="password"></label>
          <button data-tid="LoginForm;Login;btnLogin">Login</button>
        </form>
        ${mode === "hidden avatar" ? "" : workspace}
        <script>
          window.ReleaseObject = () => {}
          window.bg = { TBGFileOpenMode: { fomRead: 0 } }
          form.onsubmit = async event => {
            event.preventDefault()
            if (!(await fetch("/login", { method: "POST" })).ok) return
            Object.assign(window.bg, { app: { Application: { FInstance: { FMainForm: { FMapTree: {
              FServerConnection: {
                UserName: form.elements.username.value,
                Connected: true,
                Session: { get_FileStorage: () => ({
                  GetFileInfo: () => ({ Size: 6 }),
                  OpenFile: () => ({
                    ReadBuffer(buffer) {
                      buffer.set([80, 75, 3, 4, 0, 255])
                      const stale = document.getElementById("staleControls")
                      if (stale) document.body.append(stale.content.cloneNode(true))
                    },
                  }),
                }) },
              },
            } } } } } })
            form.hidden = true
            workspace.hidden = false
          }
          out.onclick = async () => {
            if (!(await fetch("/logout", { method: "POST" })).ok) return
            const login = ${mode === "remounted logout form" ? "form.cloneNode(true)" : "form"}
            if (login !== form) form.after(login)
            login.hidden = false
            workspace.hidden = true
          }
        </script>`)
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    t.after(async () => {
      clearTimeout(closeTimer)
      const closed = once(server, "close")
      server.close()
      server.closeAllConnections()
      await closed
      await rm(directory, { recursive: true, force: true })
    })
    const check = loginBrowser({
      browserPath: await productBrowserExecutable(browserPath, directory),
      profile: join(directory, "browser"),
      candidate: { url: `http://127.0.0.1:${server.address().port}/${mode === "redirected root" ? "" : "app/"}`, username: "fixture-user", password: "" },
      headless: true,
      validationLogout: true,
      ...(download ? { readAuthenticated: (page, deadline) => readStoredPackage(page, {
        path: "/user/fixture.lgp", origin: `http://127.0.0.1:${server.address().port}`,
        username: "fixture-user", deadline, unsizedStream: true,
      }) } : {}),
      ...(refusals.includes(mode) ? { readAuthenticated: async () => { throw Error(mode) } } : {}),
      signal: AbortSignal.any([controller.signal, t.signal]),
      onPhase(event) {
        if (event.phase === "login.username") clearTimeout(closeTimer)
      },
    })
    if (mode === "refused logout") {
      await assert.rejects(check, { message: "LOGINOM_LOGOUT_UNCONFIRMED" })
      assert.equal(session, true)
    } else if (refusals.includes(mode)) {
      await assert.rejects(check, { message: mode })
      assert.equal(session, false)
    } else {
      assert.deepEqual(await check, download ? "UEsDBAD/" : { authenticated: true,
        ...(mode === "redirected root" ? { address: `http://127.0.0.1:${server.address().port}/app/` } : {}) })
      assert.equal(session, false)
    }
    assert.equal(paths.filter((path) => path === "/logout").length, 1)
  })
}
