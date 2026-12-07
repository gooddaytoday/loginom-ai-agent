import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { createRequire } from "node:module"
import test from "node:test"
import { packageView, showPackageViewProgress } from "../src/package-view.mjs"
import { closeManagedResources } from "../src/managed-resources-close.mjs"
import { packageCopyStorage } from "../src/package-copy-storage.mjs"
import { createPackageCopy } from "../client/lib/package-copy.mjs"
import { packageCopyJournal, packagePublication } from "../src/package-copy-source.mjs"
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
        const node = { Package: {}, PackageFileName: path, ReadOnly: !dirty, HasRunningNodes: () => false }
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
        globalThis.closeFixturePackage = () => { open = false }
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
        assert.equal(await view.close(), "viewer-open")
        const managed = { packageView: view, browser: { close: () => page.close() } }
        await assert.rejects(closeManagedResources(managed, []), { message: "LOGINOM_PACKAGE_VIEW_CLOSE_BLOCKED" })
        assert.equal(page.isClosed(), false)
        assert.deepEqual(await page.evaluate(() => globalThis.serverReceipts), [])
        assert.equal(await page.getByLabel("Login").isVisible(), false)
        await page.evaluate(() => globalThis.closeFixturePackage())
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


const savedPath = "/fixture/Copy — v2.lgp"
for (const {
  title, path = savedPath, registered = savedPath, edited = false,
  change, differentConnection, differentRecord, replaceOriginal, journalChange, oversized, homeBlocker, closeChoice, manualClose,
} of [
  { title: "a published version closes without prompting after opening" },
  { title: "a publication opens after the authenticated home loading mask disappears", homeBlocker: "loading" },
  { title: "a publication does not open when the home loading mask disappears after the deadline", homeBlocker: "late" },
  { title: "a native confirmation blocks opening and stays visible", homeBlocker: "dialog" },
  { title: "closing a viewer leaves a real unsaved edit in Loginom", path: "/fixture/Копии агента/Copy.lgp", edited: true },
  { title: "closing an editable copy lets Loginom discard its modified-on-open state", path: "/fixture/Копии агента/Copy.lgp", closeChoice: "No" },
  { title: "closing a viewer lets Loginom save a real edit after cancelling once", path: "/fixture/Copy.lgp", edited: true, closeChoice: "Yes" },
  { title: "an external close leaves the English confirmation to the user", path: "/fixture/Copy.lgp", manualClose: "english", closeChoice: "Yes" },
  { title: "an external close leaves a window containing multiple packages to the user", path: "/fixture/Copy.lgp", manualClose: "multiple" },
  { title: "replacing a version-named original keeps it editable in the viewer", path: "/fixture/Продажи — v2.lgp", edited: true, replaceOriginal: true },
  { title: "a byte-for-byte copy of a publication in another folder can be edited", path: "/fixture/other/Copy — v2.lgp", edited: true },
  { title: "a filename and hash bound to another connection cannot select read-only", differentConnection: true, edited: true },
  { title: "a publication with another recordID can be edited", differentRecord: true, edited: true },
  { title: "a publication replaced by an ordinary package during opening is refused", change: "to-ordinary" },
  { title: "an ordinary package replaced by a publication during opening is refused", change: "to-published" },
  { title: "a publication confirmed just before the file read opens for reading without a prior record", journalChange: "new" },
  { title: "a publication confirmed just before the file read opens for reading over a stale record", journalChange: "stale" },
  { title: "a journal change after native open refuses to show the package in the previous mode", journalChange: "after-open" },
  { title: "a file removed before native open is reported missing", change: "deleted" },
  { title: "a large ordinary package with a version suffix remains editable", oversized: true, edited: true },
  { title: "a registered publication with an uppercase .LGP extension closes", path: "/fixture/Copy — v2.LGP", registered: "/fixture/Copy — v2.LGP" },
]) {
  test(title, { skip: !browserPath, timeout: 30_000 }, async t => {
    const { chromium } = createRequire(new URL("../client/package.json", import.meta.url))("playwright-core")
    const browser = await chromium.launch({ executablePath: browserPath })
    t.after(() => browser.close())
    const stateDir = await mkdtemp(join(tmpdir(), "package-view-"))
    t.after(() => rm(stateDir, { recursive: true, force: true }))
    const file = Buffer.alloc(22)
    file.writeUInt32LE(0x06054b50)
    const recordID = "a".repeat(64)
    const marked = packagePublication(file, recordID).bytes
    const priorID = "b".repeat(64)
    const priorVersion = journalChange && packagePublication(file, priorID).bytes
    const ordinary = Buffer.from(marked)
    ordinary.fill(0x20, file.length)
    let version = path.includes("/Копии агента/") || oversized ? file : change === "to-published" ? ordinary : marked
    const replacement = change === "to-ordinary" ? ordinary : change === "to-published" ? marked : null
    const connection = { url, username: "fixture" }
    const journal = packageCopyJournal(stateDir, differentConnection ? { ...connection, username: "another" } : connection, "publishing-chat")
    const writeRecord = async (id, bytes) => {
      await mkdir(dirname(journal), { recursive: true })
      await writeFile(journal, JSON.stringify({ versions: { [registered]: {
        hash: createHash("sha256").update(bytes).digest("hex"), recordID: id,
      } } }))
    }
    if (!replaceOriginal && !oversized && journalChange !== "new") {
      if (journalChange) await writeRecord(priorID, priorVersion)
      else await writeRecord(differentRecord ? priorID : recordID, marked)
    }
    const platform = { darwin: "macos", win32: "windows" }[process.platform] ?? process.platform
    const release = `2026.11.16-rest-save-${platform}-candidate`
    const manifest = await readFile(new URL(`../executor/catalog-releases/${release}/manifest.json`, import.meta.url))
    const page = await browser.newPage()
    if (journalChange) await page.exposeBinding("confirmFixturePublication", () => writeRecord(recordID, marked))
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
    await page.evaluate(({ path, initial, replacement, dirtyOnWritableOpen, journalChange, removed, oversized, homeBlocker, manualClose }) => {
      const files = globalThis.fixtureFiles = new Map([[path, initial]])
      let journalConfirmed = false
      let blocker
      let pendingPackage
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
          globalThis.openCalls = (globalThis.openCalls ?? 0) + 1
          if (file !== path || blocker?.isConnected) throw Error("package is not ready to open")
          if (removed) {
            files.delete(file)
            return null
          }
          if (journalChange === "after-open") await globalThis.confirmFixturePublication()
          if (replacement && !journalChange) files.set(file, replacement)
          modified = dirtyOnWritableOpen && !readOnly
          return pendingPackage = { readOnly }
        },
        async ClosePackage(ref) {
          if (ref.value !== pendingPackage || node) throw Error("wrong package")
          pendingPackage = undefined
          modified = false
        },
        async IsPackageModified() { return modified },
        async get_FileStorage() {
          return {
            DirectoryExists: async () => true,
            FileInfoList: {
              GetFileInfoItemsEx: async prefix => [...files.keys()]
                .filter(name => name.startsWith(prefix) && !name.slice(prefix.length).includes("/"))
                .map(name => ({ FileName: name.slice(prefix.length) })),
            },
            FileExists: async name => {
              if (name === path && !journalConfirmed && journalChange && journalChange !== "after-open") {
                journalConfirmed = true
                await globalThis.confirmFixturePublication()
                files.set(name, replacement)
              }
              return files.has(name)
            },
            GetFileInfo: async name => ({
              Size: oversized ? 32 * 1024 * 1024 + 1 : files.get(name).length,
              Attributes: 0, Time: new Date(0),
            }),
            OpenFile: async name => {
              if (homeBlocker && !blocker) {
                blocker = document.createElement("div")
                blocker.className = "bg-mask-message"
                blocker.dataset.tid = "MF;TF"
                blocker.textContent = homeBlocker === "dialog" ? "Confirm an action" : "Loading"
                if (homeBlocker === "loading") setTimeout(() => blocker.remove(), 1500)
                if (homeBlocker === "dialog") {
                  blocker.classList.add("x-message-box")
                  blocker.setAttribute("role", "dialog")
                }
                document.body.append(blocker)
              }
              const snapshot = files.get(name)
              let offset = 0
              return { async ReadBuffer(buffer) {
                if (oversized) throw Error("oversized fixture must not be streamed")
                buffer.set(snapshot.slice(offset, offset + buffer.length))
                offset += buffer.length
              } }
            },
            CreateFile: async name => {
              files.set(name, [])
              return { async WriteBuffer(bytes) { files.get(name).push(...bytes) } }
            },
            CopyFile: async (source, target) => {
              if (files.has(target)) return false
              files.set(target, files.get(source).slice())
              return true
            },
            MoveFile: async (source, target) => {
              if (files.has(target)) return false
              files.set(target, files.get(source))
              return files.delete(source)
            },
            DeleteFile: async name => files.delete(name),
          }
        },
      }
      const map = {
        FServerConnection: { UserName: "fixture", Session: session, get Connected() { return authenticated } },
        PackageNodes: {
          get Count() { return Number(Boolean(node)) + Number(Boolean(globalThis.secondFixturePackage)) },
          Items: index => index === 0 && node ? node : globalThis.secondFixturePackage,
        },
        async ClosePackage(closingNode) {
          if (closingNode !== node) return false
          if (modified) {
            const dialog = document.createElement("section")
            dialog.setAttribute("role", "dialog")
            const message = document.createElement("p")
            message.dataset.tid = "msgbox;cnt;cnt;cmp"
            message.textContent = manualClose === "english" ? 'Save changes to package "Copy"?' : 'Сохранить изменения в пакете "Copy"?'
            dialog.append(message)
            const choice = await new Promise(resolve => {
              for (const label of ["Yes", "No", "Cancel"]) {
                const button = document.createElement("button")
                button.dataset.tid = `msgbox;tlb;${label.toLowerCase()}`
                button.textContent = label
                button.onclick = () => resolve(label)
                dialog.append(button)
              }
              document.body.append(dialog)
            })
            dialog.remove()
            if (choice === "Cancel") return false
            if (choice === "Yes") files.set(path, [...files.get(path), 0x7f])
          }
          node = pendingPackage = undefined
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
        TBGShareFileMode: { sfmShareDenyWrite: 1 },
        TBGFileInfoAttributes: { fiaReadOnly: 1, fiaHidden: 2, fiaNormalFilesOnly: 0 },
        selectAllAsync: async items => callback => callback(items),
        forEach: (items, callback) => items.forEach(callback),
      }
      globalThis.Ref = class { constructor(value) { this.value = value } }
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
        if (node || pendingPackage) throw Error("logout while open")
        authenticated = false
        avatar.hidden = logout.hidden = true
        login.hidden = false
      }
    }, {
      path, initial: [...(journalChange === "stale" ? priorVersion : journalChange === "new" ? ordinary : version)],
      replacement: journalChange && journalChange !== "after-open" ? [...marked] : replacement && [...replacement],
      dirtyOnWritableOpen: !edited, journalChange, removed: change === "deleted", oversized, homeBlocker,
      manualClose,
    })
    let viewPath = path
    if (replaceOriginal) {
      const storage = packageCopyStorage(page, { url, account: connection.username })
      storage.checkReplacementIdentity = async () => {} // This fixture uses a minimal ZIP end record.
      const copies = createPackageCopy({
        file: journal, root: "/fixture", storage,
        record: async () => {},
        checkpoint: async () => {},
      })
      const draft = await copies.execute("begin", { originalPath: path })
      await page.evaluate(({ draft, bytes }) => { fixtureFiles.set(draft, bytes) },
        { draft: draft.path, bytes: [...file] })
      const published = await copies.execute("save-version")
      assert.equal(published.path, "/fixture/Продажи — v3.lgp")
      const replaced = await copies.execute("replace-original", {
        confirmed: true, sourcePath: published.path, recordID: published.recordID,
      })
      assert.equal(replaced.path, path)
      assert.equal(await storage.digest(path), await storage.digest(published.path))
      version = Buffer.from((await storage.read(published.path, 1024)).data, "base64")
      viewPath = (await copies.execute("open", { path: replaced.path })).path
    }
    const deadline = Date.now() + (homeBlocker === "late" ? 900 : 8_000)
    const closedFromWindow = Promise.withResolvers()
    void closedFromWindow.promise.catch(() => {})
    const view = packageView(page, {
      stateDir, connection, path: viewPath, chat: "viewer-fixture", deadline,
      manifestUri: `${ACTION_CATALOG_ROOT}/releases/${release}/manifest.json`,
      manifestSha256: createHash("sha256").update(manifest).digest("hex"),
      requestClose: () => void view.close().then(closedFromWindow.resolve, closedFromWindow.reject),
    })
    if (homeBlocker === "late") {
      const removedAt = page.evaluate(deadline => new Promise(resolve => {
        // Keep the renderer busy across the deadline so a pending wait resumes after the mask disappears.
        setTimeout(() => {
          while (Date.now() < deadline + 60) {}
          document.querySelector('.bg-mask-message[data-tid="MF;TF"]').remove()
          resolve(Date.now())
        }, Math.max(0, deadline - 100 - Date.now()))
      }), deadline)
      const error = await view.open().then(() => null, error => error)
      assert.ok(await removedAt > deadline)
      assert.equal(await page.evaluate(() => globalThis.openCalls ?? 0), 0, "Loginom must receive no native open request")
      assert.equal(error?.code, "state_check_required")
      assert.equal(await page.getByText("Diagram", { exact: true }).isVisible(), false)
      assert.equal(await view.close(), "closed")
      return
    }
    if (homeBlocker === "dialog") {
      await assert.rejects(view.open(), { code: "state_check_required" })
      assert.equal(await page.getByText("Diagram", { exact: true }).isVisible(), false)
      assert.equal(await page.getByRole("dialog").isVisible(), true)
      return
    }
    if (change || journalChange === "after-open") {
      await assert.rejects(view.open(), {
        message: change === "deleted" ? "LOGINOM_PACKAGE_VIEW_FILE_NOT_FOUND" : "LOGINOM_PACKAGE_VIEW_FILE_CHANGED",
      })
      assert.equal(await page.getByText("Diagram", { exact: true }).isVisible(), false)
      assert.equal(await view.close(), "closed")
      assert.equal(await page.getByLabel("Login").isVisible(), true)
      return
    }
    await view.open()
    assert.equal(await page.getByText("Diagram", { exact: true }).isVisible(), true)
    if (edited) {
      const edit = page.getByRole("button", { name: "Edit workflow" })
      assert.equal(await edit.isEnabled(), true)
      await edit.click()
      assert.equal(await view.close(), "viewer-open")
      assert.equal(await page.getByText("Edited diagram", { exact: true }).isVisible(), true)
      assert.equal(await page.getByLabel("Login").isVisible(), false)
      if (!oversized) assert.equal(await view.readReview(path), version.toString("base64"))
    }
    if (manualClose) {
      if (manualClose === "multiple") await page.evaluate(() => {
        globalThis.secondFixturePackage = { PackageFileName: "/fixture/Other.lgp", ReadOnly: false }
      })
      const dialog = page.getByRole("dialog")
      assert.equal(await view.close(undefined, { focus: true }), "viewer-open")
      assert.equal(await dialog.isVisible(), false)
      assert.equal(await page.getByLabel("Login").isVisible(), false)
      assert.match(await page.getByRole("status").innerText(), /Закройте открытые пакеты/)
      if (manualClose === "multiple") return
    }
    if (closeChoice) {
      const close = page.getByRole("button", { name: "Закрыть окно" })
      const prompt = page.getByRole("dialog").filter({ hasText: /Сохранить изменения в пакете|Save changes to package/ })
      const startClose = async () => {
        await close.click()
        await prompt.waitFor({ timeout: 5000 })
      }
      await startClose()
      assert.equal(await page.locator("#loginom-package-view").isVisible(), false)
      if (path.includes("/Копии агента/")) {
        const reads = await Promise.all([view.readReview(path), view.readReview(path)])
        assert.deepEqual(reads, [version.toString("base64"), version.toString("base64")])
      }
      if (edited) {
        assert.equal(await view.close(), "viewer-open")
        await assert.rejects(
          closeManagedResources({ packageView: view, browser: { close: () => page.close() } }, []),
          { message: "LOGINOM_PACKAGE_VIEW_CLOSE_BLOCKED" },
        )
        await prompt.getByRole("button", { name: "Cancel" }).click()
        await page.getByText("Пакет открыт в Loginom", { exact: true }).waitFor()
        assert.equal(await page.getByText("Edited diagram", { exact: true }).isVisible(), true)
        assert.equal(await page.getByLabel("Login").isVisible(), false)
        await startClose()
      }
      await prompt.getByRole("button", { name: closeChoice }).click()
      assert.equal(await closedFromWindow.promise, "closed")
      assert.equal(await page.getByLabel("Login").isVisible(), true)
      const saved = await page.evaluate(path => globalThis.fixtureFiles.get(path), path)
      assert.deepEqual(saved, closeChoice === "Yes" ? [...version, 0x7f] : [...version])
    } else if (!edited) {
      assert.equal(await view.close(), "closed")
      assert.equal(await page.getByLabel("Login").isVisible(), true)
    }
  })
}
