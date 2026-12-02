import assert from "node:assert/strict"
import { createRequire } from "node:module"
import test from "node:test"
import { packageView, showPackageViewProgress } from "../src/package-view.mjs"
import { closeManagedResources } from "../src/managed-resources-close.mjs"

const browserPath = process.env.LOGINOM_DOCK_TEST_BROWSER
const url = "https://loginom.test/app/"
const path = "/fixture/stage-d/Copy.lgp"

test("the viewer closes its package and checks both lock names before verified logout", {
  skip: !browserPath,
  timeout: 30_000,
}, async () => {
  const { chromium } = createRequire(new URL("../client/package.json", import.meta.url))("playwright-core")
  const browser = await chromium.launch({ executablePath: browserPath })
  try {
    const page = await browser.newPage()
    await page.route(url, route => route.fulfill({ contentType: "text/html", body: `
      <button data-tid="MF;cntMain;tlbMainToolbar;btnAvatar">Account</button>
      <button data-tid="MF;AppMenuForm;btnLogOut" hidden>Logout</button>
      <label data-tid="LoginForm;Login;edtUsername" hidden>Login <input></label>` }))
    await showPackageViewProgress(page, url, path)
    await page.goto(url)
    const panel = page.locator("aside").filter({ hasText: path })
    await panel.waitFor()
    assert.match(await panel.innerText(), /Входим в Loginom/)
    for (const { foreignLock, dirty } of [{}, { foreignLock: true }, { dirty: true }]) {
      await page.reload()
      await page.evaluate(({ path, foreignLock, dirty }) => {
        const events = []
        const node = { Package: {}, PackageFileName: path, ReadOnly: foreignLock, HasRunningNodes: () => false }
        let open = true
        let authenticated = true
        const session = {
          IsPackageModified: async () => globalThis.fixtureDirty,
          get_FileStorage: async () => ({
            FileExists: async name => {
              events.push(`check ${name}`)
              return open || foreignLock && name === path + ".lck"
            },
          }),
        }
        const map = {
          FServerConnection: { UserName: "fixture", get Connected() { return authenticated }, Session: session },
          PackageNodes: { get Count() { return Number(open) }, Items: () => node },
          ClosePackage: async closingNode => {
            if (closingNode !== node) return false
            events.push("close")
            open = false
            return true
          },
        }
        globalThis.bg = { app: { Version: "7.4.2", Application: { FInstance: {
          FMainForm: { FReconnecting: false, FMapTree: map },
        } } } }
        globalThis.serverReceipts = events
        globalThis.fixtureDirty = dirty
        const [avatar, logout, login] = document.querySelectorAll("button,label")
        avatar.onclick = () => { logout.hidden = false }
        logout.onclick = () => {
          events.push(open ? "logout while open" : "logout")
          authenticated = false
          avatar.hidden = logout.hidden = true
          login.hidden = false
        }
      }, { path, foreignLock: foreignLock === true, dirty: dirty === true })
      const view = packageView(page, { connection: { url, username: "fixture" }, path })
      if (dirty) {
        await assert.rejects(view.close(), { code: "package_busy" })
        const managed = { packageView: view, browser: { close: () => page.close() } }
        await assert.rejects(closeManagedResources(managed, []), { message: "LOGINOM_PACKAGE_VIEW_CLOSE_BLOCKED" })
        assert.equal(page.isClosed(), false)
        assert.deepEqual(await page.evaluate(() => globalThis.serverReceipts), [])
        assert.equal(await page.getByLabel("Login").isVisible(), false)
        await page.evaluate(() => { globalThis.fixtureDirty = false })
        await closeManagedResources(managed, [])
        assert.equal(page.isClosed(), true)
        continue
      }
      assert.equal(await view.close(), foreignLock ? "busy" : "closed")
      assert.deepEqual(await page.evaluate(() => globalThis.serverReceipts), [
        "close", "check /fixture/stage-d/.Copy.lgp.lck", "check /fixture/stage-d/Copy.lgp.lck", "logout",
      ])
      assert.equal(await page.getByLabel("Login").isVisible(), true)
    }
  } finally {
    await browser.close()
  }
})
