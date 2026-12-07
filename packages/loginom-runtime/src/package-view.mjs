import { randomUUID } from "node:crypto"
import { assertCatalogTarget, BUNDLED_CATALOG_RELEASES, pinActionCatalog } from "../client/lib/action-catalog.mjs"
import { prepareSavedWorkspace } from "../client/lib/workspace.mjs"
import { packageCopyPath, packageVersionPath } from "../client/lib/package-copy.mjs"
import { loginomAddress, logoutLoginom } from "./connection-check.mjs"
import { packagePublicationRecordID, readPackageViewRecords } from "./package-copy-source.mjs"
import { packageCopyStorage } from "./package-copy-storage.mjs"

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

const openCodes = new Set([
  "LOGINOM_PACKAGE_VIEW_FAILED", "LOGINOM_PACKAGE_VIEW_FILE_CHANGED", "LOGINOM_PACKAGE_VIEW_FILE_NOT_FOUND",
  "LOGINOM_HOST_CLOSED",
])
const preparationCodes = new Set([
  "ACCOUNT_MISMATCH", "AUTHENTICATION_REQUIRED", "DEADLINE", "DOCUMENT_LOST", "FOREIGN_PAGE",
  "FOREIGN_WORKFLOW_CHANGED", "LOGINOM_DISCONNECTED", "LOGIN_REJECTED", "NATIVE_MESSAGE_BOX_BLOCKED",
  "OPERATION_CONFLICT", "PACKAGE_NOT_ACTIVE", "PACKAGE_NOT_PERSISTED", "PACKAGE_OPEN_REJECTED",
  "PACKAGE_PATH_MISMATCH", "PREPARATION_INTERRUPTED", "PREVIOUS_ATTEMPT_NOT_COMPLETED", "READ_ONLY_MISMATCH",
  "RECEIPT_LOST", "RECEIPT_MISSING", "STORAGE_IDENTITY_CHANGED", "UI_BLOCKED", "UI_BUILD_MISMATCH",
  "UNSAVED_CHANGES", "WORKFLOW_CHANGED", "WORKFLOW_LOST", "WORKSPACE_CHANGED",
])
const preparationPhases = new Set([
  "check_missing_package", "effect", "exact_workflow_ready", "login_or_workspace", "lookup", "navigate",
  "open_dialog", "open_package_dialog", "open_submit", "package_filename_fill", "package_menu_action",
  "package_menu_ready", "package_open_click", "packages_menu_click", "page", "reserve", "restore_reserve",
  "restore_settle", "ui_build", "workspace_entry_ready",
])

function openFailure(code, phase) {
  return Error("LOGINOM_PACKAGE_VIEW_FAILED", {
    cause: { code, phase },
  })
}

// Both Runtime and Host persist these diagnostics. Only copy values from the fixed lists.
export function packageViewOpenDiagnostic(error) {
  const message = error?.message
  const code = openCodes.has(message) ? message : "LOGINOM_RUNTIME_FAILED"
  const diagnostic = { code, message: code }
  if (code !== "LOGINOM_PACKAGE_VIEW_FAILED") return diagnostic

  const { code: preparationCode, phase: preparationPhase } = error.cause ?? {}
  const reason = preparationCodes.has(preparationCode) ? preparationCode : "PREPARATION_FAILED"
  const phase = preparationPhases.has(preparationPhase) ? preparationPhase : "prepare"
  return { ...diagnostic, cause: { code: reason, message: reason, phase } }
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
  let windowClosing = false
  let closed
  const showCloseFailure = () =>
    update("Закрытие не подтверждено. Завершите работу с пакетом и повторите.", { guarded: true, enabled: true }).catch(() => undefined)

  const closeFromWindow = async () => {
    if (closed || pendingClose || windowClosing) return
    if (!ready) return requestClose()

    windowClosing = true
    try {
      await update("Закрываем пакет…", { guarded: true, prompting: true })
      await pendingRead?.catch(() => undefined)
      // Only a close requested in the window can ask the user about unsaved edits.
      if (await storage.close(path, false, { prompt: true }) === false) {
        await update("Пакет открыт в Loginom", { guarded: true, enabled: true })
        return
      }
    } catch {
      await showCloseFailure()
      return
    } finally {
      windowClosing = false
    }

    requestClose()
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
        loginomUrl: url, compatibility: pinned.compatibility, sessionId: chat, captureFailure: true,
        operationId: randomUUID(), packagePath: path, bindOpenOnly: opened !== undefined, timeoutMs: Math.max(1, Math.min(120_000, deadline - Date.now())),
      })
      if (prepared.status !== "READY")
        throw openFailure(prepared.reason, prepared.preparation_error?.stage ?? prepared.phase)
      if (prepared.loginom_account !== connection.username) throw openFailure("ACCOUNT_MISMATCH", prepared.phase)
      if (prepared.package_ref?.persisted !== true) throw openFailure("PACKAGE_NOT_PERSISTED", prepared.phase)
      if (prepared.package_ref.path !== path) throw openFailure("PACKAGE_PATH_MISMATCH", prepared.phase)
      if (opened?.readOnly && prepared.package_ref.read_only !== true) throw openFailure("READ_ONLY_MISMATCH", prepared.phase)
      assertCatalogTarget(pinned, prepared.target)
      ready = true
      await update("Пакет открыт в Loginom", { guarded: true, enabled: true })
    },
    readReview(file) {
      if (!ready || closed || pendingClose || windowClosing || pendingRead || !packageCopyPath(file)) return null
      return pendingRead = storage.read(file, 2 * 1024 * 1024).then(value => value?.data ?? null)
        .finally(() => { pendingRead = undefined })
    },
    close(deadline = Date.now() + 38_000) {
      if (closed) return Promise.resolve(closed)
      if (windowClosing) return Promise.reject(Error("LOGINOM_PACKAGE_VIEW_CLOSE_BLOCKED"))
      return pendingClose ??= (async () => {
        // Loginom must release the file while the authenticated session can still inspect storage.
        await update("Закрываем пакет и выходим из Loginom…", { guarded: ready, enabled: ready, closing: true }).catch(() => undefined)
        await pendingRead?.catch(() => undefined)
        await storage.close(path, false)
        const locked = await storage.busy(path)
        await update("Выходим из Loginom…", { enabled: ready, closing: true }).catch(() => undefined)
        await logoutLoginom(page, connection, deadline, { requireEmpty: true })
        closed = locked ? "busy" : "closed"
        return closed
      })().catch(async error => {
        if (ready) await showCloseFailure()
        throw error
      }).finally(() => { pendingClose = undefined })
    },
  }
}
