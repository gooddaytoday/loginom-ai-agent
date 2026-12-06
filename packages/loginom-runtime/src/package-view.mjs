import { randomUUID } from "node:crypto"
import { assertCatalogTarget, BUNDLED_CATALOG_RELEASES, pinActionCatalog } from "../client/lib/action-catalog.mjs"
import { prepareSavedWorkspace } from "../client/lib/workspace.mjs"
import { packageCopyPath } from "../client/lib/package-copy.mjs"
import { loginomAddress, logoutLoginom } from "./connection-check.mjs"
import { isPackagePublication } from "./package-copy-source.mjs"
import { maxCopyPackageBytes, packageCopyStorage } from "./package-copy-storage.mjs"

function installControls({ origin, pathname, path, blank = false }) {
  if (!(location.origin === origin && location.pathname === pathname || blank && location.href === "about:blank")) return
  const mount = () => {
    const panel = document.createElement("aside")
    panel.id = "loginom-package-view"
    panel.style.cssText = "position:fixed;bottom:12px;right:12px;z-index:2147483647;max-width:min(36rem,calc(100vw - 24px));box-sizing:border-box;padding:8px 12px;border:1px solid #54657c;border-radius:8px;background:#1f2937;color:#fff;font:14px/1.5 system-ui;overflow-wrap:anywhere"
    if (blank) panel.style.cssText += ";bottom:auto;right:auto;top:50%;left:50%;width:max-content;transform:translate(-50%,-50%);padding:16px"
    const caption = document.createElement("div")
    caption.textContent = path
    const detail = document.createElement("div")
    detail.setAttribute("role", "status")
    detail.textContent = "Входим в Loginom…"
    const close = document.createElement("button")
    close.type = "button"
    close.textContent = "Закрыть окно"
    close.hidden = true
    close.addEventListener("click", async event => {
      if (event.isTrusted && !close.disabled) await globalThis.loginomClosePackageView()
    })
    panel.append(caption, detail, close)
    document.body.append(panel)
    const beforeUnload = event => {
      event.preventDefault()
      event.returnValue = true
    }
    globalThis.loginomPackageViewState = ({ text, guarded, enabled, closing }) => {
      detail.textContent = text
      close.hidden = !enabled
      close.disabled = closing
      if (guarded) addEventListener("beforeunload", beforeUnload)
      else removeEventListener("beforeunload", beforeUnload)
    }
  }
  if (document.body) mount()
  else addEventListener("DOMContentLoaded", mount, { once: true })
}

export async function showPackageViewProgress(page, url, path) {
  const { origin, pathname } = new URL(loginomAddress(url))
  const input = { origin, pathname, path }
  await page.addInitScript(installControls, input)
  await page.evaluate(installControls, { ...input, blank: true })
}

export function packageView(page, { connection, path, chat, deadline, manifestUri, manifestSha256, requestClose }) {
  const url = loginomAddress(connection.url)
  const address = new URL(url)
  const storage = packageCopyStorage(page, { url, account: connection.username })
  const update = (text, guarded = false, enabled = false, closing = false) =>
    page.evaluate(input => globalThis.loginomPackageViewState?.(input), { text, guarded, enabled, closing })
  let ready = false
  let pendingClose
  let pendingRead
  let closed
  const closeFromWindow = async () => {
    if (!closed) requestClose()
  }
  return {
    async open() {
      await page.exposeBinding("loginomClosePackageView", async ({ frame }) => {
        const source = new URL(frame.url())
        if (frame === page.mainFrame() && source.origin === address.origin && source.pathname === address.pathname)
          await closeFromWindow()
      })
      page.on("dialog", async dialog => {
        await dialog.dismiss().catch(() => undefined)
        if (dialog.type() === "beforeunload") await closeFromWindow()
      })
      await update("Открываем пакет…", true, true)
      const pinned = await pinActionCatalog(null, { manifestUri, manifestSha256, allowCandidate: true, releases: BUNDLED_CATALOG_RELEASES })
      // Published versions retain the draft's internal name. Loginom renames
      // the package in memory on a writable open and flags it as modified.
      let readOnly = false
      if (/ — v[0-9]+\.lgp$/.test(path)) {
        const version = await storage.read(path, maxCopyPackageBytes).catch(error => {
          if (error.code === "package_too_large") return null
          throw error
        })
        readOnly = !!version && isPackagePublication(Buffer.from(version.data, "base64"))
        if (readOnly) await storage.openReadOnly(path)
      }
      const prepared = await prepareSavedWorkspace(page, {
        loginomUrl: url, compatibility: pinned.compatibility, sessionId: chat,
        operationId: randomUUID(), packagePath: path, bindOpenOnly: readOnly, timeoutMs: Math.max(1, Math.min(120_000, deadline - Date.now())),
      })
      if (prepared.status !== "READY" || prepared.loginom_account !== connection.username ||
          prepared.package_ref?.persisted !== true || prepared.package_ref.path !== path ||
          readOnly && prepared.package_ref.read_only !== true)
        throw Error("LOGINOM_PACKAGE_VIEW_FAILED")
      assertCatalogTarget(pinned, prepared.target)
      ready = true
      await update("Пакет открыт в Loginom", true, true)
    },
    readReview(file) {
      if (!ready || closed || pendingClose || pendingRead || !packageCopyPath(file)) return null
      return pendingRead = storage.read(file, 2 * 1024 * 1024).then(value => value?.data ?? null)
        .finally(() => { pendingRead = undefined })
    },
    close(deadline = Date.now() + 38_000) {
      if (closed) return Promise.resolve(closed)
      return pendingClose ??= (async () => {
        // Loginom must release the file while the authenticated session can still inspect storage.
        await update("Закрываем пакет и выходим из Loginom…", ready, ready, true).catch(() => undefined)
        await pendingRead?.catch(() => undefined)
        await storage.close(path, false)
        const locked = await storage.busy(path)
        await update("Выходим из Loginom…", false, ready, true).catch(() => undefined)
        await logoutLoginom(page, connection, deadline, { requireEmpty: true })
        closed = locked ? "busy" : "closed"
        return closed
      })().catch(async error => {
        if (ready) await update("Закрытие не подтверждено. Завершите работу с пакетом и повторите.", true, true).catch(() => undefined)
        throw error
      }).finally(() => { pendingClose = undefined })
    },
  }
}
