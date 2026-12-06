import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import test from "node:test"
import { packageView, showPackageViewProgress } from "../src/package-view.mjs"
import { closeManagedResources } from "../src/managed-resources-close.mjs"
import { packagePublication } from "../src/package-copy-source.mjs"
import { ACTION_CATALOG_ROOT } from "../client/lib/action-catalog.mjs"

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


for (const edited of [false, true]) {
  test(edited ? "closing a viewer leaves a real unsaved edit in Loginom" : "a published version closes without prompting after opening", {
    skip: !browserPath,
    timeout: 30_000,
  }, async () => {
    const { chromium } = createRequire(new URL("../client/package.json", import.meta.url))("playwright-core")
    const browser = await chromium.launch({ executablePath: browserPath })
    try {
      const file = Buffer.alloc(22)
      file.writeUInt32LE(0x06054b50)
      const version = edited ? file : packagePublication(file, "a".repeat(64)).bytes
      const path = edited ? "/fixture/Копии агента/Copy.lgp" : "/fixture/Copy — v2.lgp"
      const platform = { darwin: "macos", win32: "windows" }[process.platform] ?? process.platform
      const release = `2026.11.16-rest-save-${platform}-candidate`
      const manifest = await readFile(new URL(`../executor/catalog-releases/${release}/manifest.json`, import.meta.url))
      const page = await browser.newPage()
      await page.route(url, route => route.fulfill({ contentType: "text/html", body: `
        <button data-tid="MF;cntMain;tlbMainToolbar;btnAvatar">Account</button>
        <button data-tid="MF;AppMenuForm;btnLogOut" hidden>Logout</button>
        <label data-tid="LoginForm;Login;edtUsername" hidden>Login <input></label>
        <button data-tid="MF;cntMain;tlbMainToolbar;btnPackagesMenu">Packages</button>
        <button data-tid="MF;MainMenuForm;btnOpenPackage" hidden>Open a package</button>
        <section id="picker" data-tid="OpenDialogForm" hidden>
          <label data-tid="OpenDialogForm;edtFileName">File <input></label>
          <button data-tid="OpenDialogForm;btnOpen">Open</button>
        </section>
        <div data-tid="MF;cntMain;cntWorkspace;Workspace;t.br;tb" class="x-tab-active">Home</div>
        <button data-tid="MF;TF;HomePage;btnCreateUnsavedPackage">New draft</button>
        <section id="graph" hidden>
          <div data-tid="MF;TF;cnrNaviMode;b.s_0">Packages</div>
          <div data-tid="MF;TF;cnrNaviMode;b.s_1">Copy</div>
          <div data-tid="MF;TF;cnrNaviMode;b.s_2">Workflow</div>
          <div data-tid="MF;TF;ModelForm;cmpDiagram">Diagram</div>
          <div data-tid="MF;TF;ModelForm;pnlWorkarea"><button>Edit workflow</button></div>
        </section>` }))
      await showPackageViewProgress(page, url, path)
      await page.goto(url)
      await page.evaluate(({ path, version, dirtyOnWritableOpen }) => {
        let node
        let modified = false
        let authenticated = true
        const avatar = document.querySelector('[data-tid$="btnAvatar"]')
        const logout = document.querySelector('[data-tid$="btnLogOut"]')
        const login = document.querySelector('[data-tid$="edtUsername"]')
        const graph = document.querySelector("#graph")
        const picker = document.querySelector("#picker")
        const pickerComponent = { $className: "bg.filedialog.view.OpenDialogForm", el: { dom: picker },
          get hidden() { return picker.hidden } }
        class PackageTreeNode {
          constructor(pkg) {
            this.Package = pkg
            this.PackageFileName = path
            this.DisplayName = "Copy"
            this.ReadOnly = pkg.readOnly
          }
          HasRunningNodes() { return false }
        }
        const session = {
          async OpenPackage(file, readOnly) {
            if (file !== path) throw Error("wrong package")
            modified = dirtyOnWritableOpen && !readOnly
            return { readOnly }
          },
          async IsPackageModified() { return modified },
          async get_FileStorage() {
            return {
              FileExists: async name => name === path,
              GetFileInfo: async () => ({ Size: version.length }),
              OpenFile: async () => ({ async ReadBuffer(buffer) { buffer.set(version) } }),
            }
          },
        }
        const map = {
          FServerConnection: { UserName: "fixture", Session: session, get Connected() { return authenticated } },
          PackageNodes: { get Count() { return Number(Boolean(node)) }, Items: () => node },
          async ClosePackage(closingNode) {
            if (closingNode !== node || modified) return false
            node = undefined
            graph.hidden = true
            return true
          },
        }
        const menu = {
          async AddPackage(pkg) { return node = new PackageTreeNode(pkg) },
          async ShowPackage() {
            graph.hidden = false
            graph.querySelector("button").disabled = node.ReadOnly
          },
        }
        const form = {
          FReconnecting: false, FMapTree: map, GetMainMenuForm: () => menu,
          Items: { Workspace: { getActiveTab: () => ({ Controller: { Node: { data: { node } } } }) } },
        }
        globalThis.bg = {
          app: { Version: "7.4.2", PackageTreeNode, Application: { FInstance: { FMainForm: form } } },
          ProxyObjectsHelper: { GetObjectId: async () => 1 },
          TBGFileOpenMode: { fomRead: 0 },
        }
        globalThis.ReleaseObject = async () => {}
        globalThis.Ext = { getCmp: id => id === picker.id ? pickerComponent : undefined }
        const packages = document.querySelector('[data-tid$="btnPackagesMenu"]')
        const select = document.querySelector('[data-tid$="btnOpenPackage"]')
        packages.onclick = () => { select.hidden = false }
        select.onclick = () => { select.hidden = true; picker.hidden = false }
        picker.querySelector("button").onclick = async () => {
          picker.hidden = true
          await menu.ShowPackage(await menu.AddPackage(await session.OpenPackage(picker.querySelector("input").value, false)))
        }
        graph.querySelector("button").onclick = () => {
          modified = true
          graph.querySelector('[data-tid$="cmpDiagram"]').textContent = "Edited diagram"
        }
        avatar.onclick = () => { logout.hidden = false }
        logout.onclick = () => {
          if (node) throw Error("logout while open")
          authenticated = false
          avatar.hidden = logout.hidden = true
          login.hidden = false
        }
      }, { path, version: [...version], dirtyOnWritableOpen: !edited })
      const view = packageView(page, {
        connection: { url, username: "fixture" }, path, chat: "viewer-fixture", deadline: Date.now() + 8_000,
        manifestUri: `${ACTION_CATALOG_ROOT}/releases/${release}/manifest.json`,
        manifestSha256: createHash("sha256").update(manifest).digest("hex"),
      })
      await view.open()
      assert.equal(await page.getByText("Diagram", { exact: true }).isVisible(), true)
      if (edited) {
        await page.getByRole("button", { name: "Edit workflow" }).click()
        await assert.rejects(view.close(), { code: "package_busy" })
        assert.equal(await page.getByText("Edited diagram", { exact: true }).isVisible(), true)
        assert.equal(await page.getByLabel("Login").isVisible(), false)
        assert.equal(await view.readReview(path), version.toString("base64"))
      } else {
        assert.equal(await view.close(), "closed")
        assert.equal(await page.getByLabel("Login").isVisible(), true)
      }
    } finally { await browser.close() }
  })
}
