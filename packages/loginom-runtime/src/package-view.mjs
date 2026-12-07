import { randomUUID } from "node:crypto"
import { assertCatalogTarget, BUNDLED_CATALOG_RELEASES, pinActionCatalog } from "../client/lib/action-catalog.mjs"
import { prepareSavedWorkspace } from "../client/lib/workspace.mjs"
import { packageCopyPath, packageVersionPath } from "../client/lib/package-copy.mjs"
import { loginomAddress, logoutLoginom } from "./connection-check.mjs"
import { packagePublicationRecordID, readPackageViewRecords } from "./package-copy-source.mjs"
import { packageCopyStorage } from "./package-copy-storage.mjs"
import { showBrowserWindow } from "./browser-window.mjs"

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
    globalThis.loginomPackageViewState = ({ text, guarded, enabled, closing, prompting }) => {
      detail.textContent = text
      // The panel sits above Loginom's native confirmation dialog.
      panel.hidden = prompting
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

export function packageView(page, { stateDir, connection, path, chat, deadline, manifestUri, manifestSha256, requestClose }) {
  const url = loginomAddress(connection.url)
  const address = new URL(url)
  const storage = packageCopyStorage(page, { url, account: connection.username })
  const update = (text, { guarded = false, enabled = false, closing = false, prompting = false } = {}) =>
    page.evaluate(input => globalThis.loginomPackageViewState?.(input), { text, guarded, enabled, closing, prompting })
  let ready = false
  let pendingClose
  let pendingRead
  let loggingOut = false
  let closed
  const showCloseFailure = () =>
    update("Закрытие не подтверждено. Завершите работу с пакетом и повторите.", { guarded: true, enabled: true }).catch(() => undefined)

  const close = (deadline, { manual = false, focus = false } = {}) => {
    if (closed) return Promise.resolve(closed)
    if (pendingClose)
      return pendingClose.manual && !manual ? Promise.resolve("viewer-open") : pendingClose.result
    const result = (async () => {
      await update("Закрываем пакет…", { guarded: ready, enabled: ready, closing: true }).catch(() => undefined)
      await pendingRead?.result.catch(() => undefined)
      const onPrompt = async () => {
        await update("Закрываем пакет…", { guarded: true, prompting: true })
        await showBrowserWindow(page)
      }
      const outcome = await storage.close(path, false, { viewer: true, prompt: manual, onPrompt })
      if (outcome === "viewer-open") {
        await update("Закройте открытые пакеты в этом окне Loginom и повторите действие.", { guarded: true, enabled: true })
        if (focus) await showBrowserWindow(page)
        return outcome
      }
      if (outcome === false) {
        await update("Пакет открыт в Loginom", { guarded: true, enabled: true })
        return "cancelled"
      }
      // The authenticated viewer still serves saved bytes while the dialog is open.
      loggingOut = true
      await pendingRead?.result.catch(() => undefined)
      const locked = await storage.busy(path)
      await update("Выходим из Loginom…", { enabled: ready, closing: true }).catch(() => undefined)
      await logoutLoginom(page, connection, deadline ?? Date.now() + 38_000, { requireEmpty: true })
      closed = locked ? "busy" : "closed"
      return closed
    })().catch(async error => {
      if (ready) await showCloseFailure()
      throw error
    }).finally(() => {
      loggingOut = false
      pendingClose = undefined
    })
    pendingClose = { manual, result }
    return result
  }
  const closeFromWindow = async () => {
    if (closed || pendingClose) return
    if (!ready) return requestClose()
    const result = await close(undefined, { manual: true }).catch(() => undefined)
    if (result === "closed" || result === "busy") requestClose()
  }
  const readReview = file => {
    if (!ready || closed || loggingOut || !packageCopyPath(file)) return null
    if (pendingRead?.file === file) return pendingRead.result
    if (pendingRead) return pendingRead.result.catch(() => undefined).then(() => readReview(file))
    const result = storage.read(file, 2 * 1024 * 1024).then(value => value?.data ?? null)
      .finally(() => { pendingRead = undefined })
    pendingRead = { file, result }
    return result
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
      await update("Открываем пакет…", { guarded: true, enabled: true })
      const pinned = await pinActionCatalog(null, { manifestUri, manifestSha256, allowCandidate: true, releases: BUNDLED_CATALOG_RELEASES })
      const opened = packageVersionPath(path) ? await storage.openVerifiedView(path, deadline, async ({ hash, data }) => {
        // A save can confirm this path before the reader acquires its file share.
        const records = await readPackageViewRecords(stateDir, connection, path)
        const recordID = data && packagePublicationRecordID(Buffer.from(data, "base64"))
        return records.some(record => record.recordID === recordID && record.hash === hash)
      }) : undefined
      const prepared = await prepareSavedWorkspace(page, {
        loginomUrl: url, compatibility: pinned.compatibility, sessionId: chat,
        operationId: randomUUID(), packagePath: path, bindOpenOnly: opened !== undefined, timeoutMs: Math.max(1, Math.min(120_000, deadline - Date.now())),
      })
      if (prepared.status !== "READY" || prepared.loginom_account !== connection.username ||
          prepared.package_ref?.persisted !== true || prepared.package_ref.path !== path ||
          opened?.readOnly && prepared.package_ref.read_only !== true)
        throw Error("LOGINOM_PACKAGE_VIEW_FAILED")
      assertCatalogTarget(pinned, prepared.target)
      ready = true
      await update("Пакет открыт в Loginom", { guarded: true, enabled: true })
    },
    readReview,
    close,
  }
}
