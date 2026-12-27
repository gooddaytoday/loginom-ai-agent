import { execFile } from "node:child_process"
import { stat } from "node:fs/promises"
import { basename, isAbsolute, join } from "node:path"
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from "electron"
import type { IpcMainEvent, IpcMainInvokeEvent, WebContents } from "electron"
import type { DesktopMenuAction } from "@opencode-ai/app/desktop-menu"
import type { SystemProxyStatus } from "@opencode-ai/app/system-proxy"
import { parseDesktopNativeBundle, type DesktopNativeBundle } from "@opencode-ai/app/i18n/desktop-native"

import type { FatalRendererError, PendingDeepLinks, ServerReadyData, TitlebarTheme } from "../preload/types"
import { runDesktopMenuAction } from "./desktop-menu-actions"
import { setForceFocus } from "./debug"
import {
  assertAttachmentBudget,
  createPickedFileAuthorizations,
  describePickedFiles,
  referenceAttachment,
} from "./attachment-picker"
import { getStore, removeStoreFileIfEmpty } from "./store"
import { SYSTEM_PROXY_ENABLED_KEY } from "./store-keys"
import { currentSystemProxyStatus, publishSystemProxyStatus } from "./system-proxy"
import {
  getPinchZoomEnabled,
  getWindowID,
  openExternalURL,
  openLocalFileURL,
  setPinchZoomEnabled,
  setTitlebar,
  updateTitlebar,
} from "./windows"
import type { setupAutoUpdater } from "./updater"
import { createUpdaterSubscriptions } from "./updater-subscriptions"
import { createDesktopDraftStore } from "./draft-store"
import { write } from "./logging"
import { nativeT } from "./native-translations"

const pickerFilters = (ext?: string[]) => {
  if (!ext || ext.length === 0) return undefined
  return [{ name: nativeT("desktop.dialog.files"), extensions: ext }]
}

const pickedFiles = createPickedFileAuthorizations()

type Deps = {
  killSidecar: () => Promise<void> | void
  relaunch: () => void
  awaitInitialization: () => Promise<ServerReadyData>
  getDashboardTarget: (
    id: string,
  ) => Promise<{ nodeName: string; directory: string; action: "create" | "edit"; fresh: boolean; notice?: { kind: "newer-publication" | "publication-check-unavailable" | "latest-build-failed"; latest?: string; current?: string; error?: string } }>
  checkDashboardTarget: (id: string) => Promise<boolean>
  isDashboardWork: (directory: string) => Promise<boolean>
  consumeDeepLinks: (sender: WebContents) => PendingDeepLinks
  getDefaultServerUrl: () => Promise<string | null> | string | null
  setDefaultServerUrl: (url: string | null) => Promise<void> | void
  isFirstLaunchOnboardingPending: () => Promise<boolean> | boolean
  finishFirstLaunchOnboarding: (createDefaultProject: boolean) => Promise<string | null> | string | null
  isOldLayoutEligible: () => Promise<boolean> | boolean
  getDisplayBackend: () => Promise<string | null>
  setDisplayBackend: (backend: string | null) => Promise<void> | void
  checkAppExists: (appName: string) => Promise<boolean> | boolean
  resolveAppPath: (appName: string) => Promise<string | null>
  updater: ReturnType<typeof setupAutoUpdater>
  showUpdater: () => Promise<void> | void
  setBackgroundColor: (color: string) => void
  exportDebugLogs: () => Promise<string>
  diagnostics: {
    prepare: (request: unknown) => Promise<unknown>
    preview: (id: unknown, name: unknown) => Promise<unknown>
    save: (id: unknown, window?: BrowserWindow) => Promise<string | undefined>
  }
  recordFatalRendererError: (error: FatalRendererError) => Promise<void> | void
  setNativeTranslations: (bundle: DesktopNativeBundle) => void
  systemProxyEnabled: () => boolean
  systemProxyStatus: () => Promise<SystemProxyStatus>
}

export function registerIpcHandlers(deps: Deps) {
  const draftFile = "drafts.sqlite"
  let draftErrorShown = false
  let draftQuitConfirmed = false
  const logDraftError = (error: unknown) => {
    // Keep SQL parameters and draft contents out of the dialog and logs.
    const reason =
      error instanceof Error && "errstr" in error && typeof error.errstr === "string" ? error.errstr : undefined
    write("main", "draft persistence failed", { reason }, "error")
  }
  const getDraftWindow = () =>
    BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().findLast((candidate) => !candidate.isDestroyed())
  const reportDraftError = async (error: unknown) => {
    logDraftError(error)
    if (draftErrorShown) return
    const win = getDraftWindow()
    if (!win || win.isDestroyed()) return
    draftErrorShown = true
    try {
      await dialog.showMessageBox(win, {
        type: "error",
        message: nativeT("desktop.drafts.error.saveFailed"),
        detail: draftFile,
      })
    } catch {
      draftErrorShown = false
      write("main", "draft error dialog failed", undefined, "warn")
    }
  }
  const drafts = createDesktopDraftStore(join(app.getPath("userData"), draftFile), {
    onError: (error) => void reportDraftError(error),
    onSaved: () => {
      draftErrorShown = false
      draftQuitConfirmed = false
    },
  })
  const updaterSubscriptions = createUpdaterSubscriptions()
  app.once("will-quit", updaterSubscriptions.clear)
  app.on("before-quit", () => {
    // Shutdown closes the windows after the synchronous before-quit listeners finish.
    while (true) {
      try {
        drafts.flush()
        return
      } catch (error) {
        logDraftError(error)
      }

      if (draftQuitConfirmed) return
      const win = getDraftWindow()
      if (!win || win.isDestroyed()) return
      try {
        const choice = dialog.showMessageBoxSync(win, {
          type: "error",
          message: nativeT("desktop.drafts.error.saveFailed"),
          detail: draftFile,
          buttons: [nativeT("desktop.drafts.action.retry"), nativeT("desktop.recovery.action.quit")],
          defaultId: 0,
          cancelId: 0,
        })
        if (choice === 0) continue
        draftQuitConfirmed = choice === 1
      } catch {
        write("main", "draft error dialog failed", undefined, "warn")
      }
      return
    }
  })
  app.once("will-quit", () => {
    try {
      drafts.close()
    } catch (error) {
      logDraftError(error)
      if (draftQuitConfirmed) return
      try {
        dialog.showErrorBox(nativeT("desktop.drafts.error.saveFailedOnExit"), draftFile)
      } catch {
        write("main", "draft error dialog failed", undefined, "warn")
      }
    }
  })
  app.on("browser-window-created", (_event, win) => {
    win.on("session-end", () => {
      try {
        drafts.flush()
      } catch (error) {
        void reportDraftError(error)
      }
    })
  })

  ipcMain.handle("kill-sidecar", () => deps.killSidecar())
  ipcMain.handle("await-initialization", () => deps.awaitInitialization())
  ipcMain.handle("get-system-proxy-status", () => deps.systemProxyStatus())
  ipcMain.handle("set-system-proxy-enabled", (_event: IpcMainInvokeEvent, enabled: boolean) => {
    getStore().set(SYSTEM_PROXY_ENABLED_KEY, enabled === true)
    publishSystemProxyStatus({ ...currentSystemProxyStatus(), enabled: enabled === true })
  })
  ipcMain.handle("consume-deep-links", (event) => deps.consumeDeepLinks(event.sender))
  ipcMain.handle("get-dashboard-target", (_event, id: string) => deps.getDashboardTarget(id))
  ipcMain.handle("check-dashboard-target", (_event, id: string) => deps.checkDashboardTarget(id))
  ipcMain.handle("is-dashboard-work", async (_event, directory: unknown) => {
    if (typeof directory !== "string" || !isAbsolute(directory)) return false
    try {
      return await deps.isDashboardWork(directory)
    } catch {
      // The directory can disappear between the filesystem checks.
      return false
    }
  })
  ipcMain.handle("get-default-server-url", () => deps.getDefaultServerUrl())
  ipcMain.handle("set-default-server-url", (_event: IpcMainInvokeEvent, url: string | null) =>
    deps.setDefaultServerUrl(url),
  )
  ipcMain.handle("is-first-launch-onboarding-pending", () => deps.isFirstLaunchOnboardingPending())
  ipcMain.handle("finish-first-launch-onboarding", (_event: IpcMainInvokeEvent, createDefaultProject: boolean) =>
    deps.finishFirstLaunchOnboarding(createDefaultProject),
  )
  ipcMain.handle("is-old-layout-eligible", () => deps.isOldLayoutEligible())
  ipcMain.handle("get-display-backend", () => deps.getDisplayBackend())
  ipcMain.handle("set-display-backend", (_event: IpcMainInvokeEvent, backend: string | null) =>
    deps.setDisplayBackend(backend),
  )
  ipcMain.handle("check-app-exists", (_event: IpcMainInvokeEvent, appName: string) => deps.checkAppExists(appName))
  ipcMain.handle("resolve-app-path", (_event: IpcMainInvokeEvent, appName: string) => deps.resolveAppPath(appName))
  ipcMain.handle("updater-subscribe", (event) => {
    const id = event.sender.id
    updaterSubscriptions.set(
      id,
      deps.updater.subscribe((state) => {
        if (event.sender.isDestroyed()) return updaterSubscriptions.delete(id)
        event.sender.send("updater-state", state)
      }),
    )
    event.sender.once("destroyed", () => updaterSubscriptions.delete(id))
  })
  ipcMain.handle("updater-unsubscribe", (event) => updaterSubscriptions.delete(event.sender.id))
  ipcMain.handle("updater-check", () => deps.updater.check())
  ipcMain.handle("updater-install", () => deps.updater.requestInstall())
  ipcMain.handle("updater-set-channel", (_event, channel: "stable" | "unstable") => deps.updater.setChannel(channel))
  ipcMain.handle("set-background-color", (_event: IpcMainInvokeEvent, color: string) => deps.setBackgroundColor(color))
  ipcMain.handle("export-debug-logs", () => deps.exportDebugLogs())
  ipcMain.handle("diagnostics-prepare", (_event: IpcMainInvokeEvent, request: unknown) => deps.diagnostics.prepare(request))
  ipcMain.handle("diagnostics-preview", (_event: IpcMainInvokeEvent, id: unknown, name: unknown) =>
    deps.diagnostics.preview(id, name),
  )
  ipcMain.handle("diagnostics-save", (event: IpcMainInvokeEvent, id: unknown) =>
    deps.diagnostics.save(id, BrowserWindow.fromWebContents(event.sender) ?? undefined),
  )
  ipcMain.handle("set-force-focus", (event: IpcMainInvokeEvent, enabled: boolean) =>
    setForceFocus(event.sender, enabled),
  )
  ipcMain.handle("record-fatal-renderer-error", (_event: IpcMainInvokeEvent, error: FatalRendererError) =>
    deps.recordFatalRendererError(error),
  )
  ipcMain.handle("set-native-translations", (event: IpcMainInvokeEvent, value: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed() || win.webContents !== event.sender || event.senderFrame !== event.sender.mainFrame) {
      throw new Error("Invalid native translation sender")
    }
    const bundle = parseDesktopNativeBundle(value)
    if (!bundle) throw new Error("Invalid native translation bundle")
    deps.setNativeTranslations(bundle)
  })
  ipcMain.handle("store-get", (_event: IpcMainInvokeEvent, name: string, key: string) => {
    try {
      const store = getStore(name)
      const value = store.get(key)
      if (value === undefined || value === null) return null
      return typeof value === "string" ? value : JSON.stringify(value)
    } catch {
      return null
    }
  })
  ipcMain.handle("store-set", (_event: IpcMainInvokeEvent, name: string, key: string, value: string) => {
    getStore(name).set(key, value)
  })
  ipcMain.handle("store-delete", (_event: IpcMainInvokeEvent, name: string, key: string) => {
    getStore(name).delete(key)
    void removeStoreFileIfEmpty(name)
  })
  ipcMain.handle("store-clear", (_event: IpcMainInvokeEvent, name: string) => {
    getStore(name).clear()
    void removeStoreFileIfEmpty(name)
  })
  ipcMain.handle("store-keys", (_event: IpcMainInvokeEvent, name: string) => {
    const store = getStore(name)
    return Object.keys(store.store)
  })
  ipcMain.handle("store-length", (_event: IpcMainInvokeEvent, name: string) => {
    const store = getStore(name)
    return Object.keys(store.store).length
  })
  ipcMain.handle("draft-get", (_event, key: string) => drafts.get(key))
  ipcMain.handle("draft-set", (_event, key: string, value: string) => drafts.set(key, value))
  ipcMain.handle("draft-delete", (_event, key: string) => drafts.set(key, null))
  ipcMain.handle("draft-blob-put", (_event, data: ArrayBuffer) => drafts.putBlob(new Uint8Array(data)))
  ipcMain.handle("draft-blob-get", (_event, id: string) => {
    const data = drafts.getBlob(id)
    return data ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : null
  })

  ipcMain.handle(
    "open-directory-picker",
    async (_event: IpcMainInvokeEvent, opts?: { multiple?: boolean; title?: string; defaultPath?: string }) => {
      const result = await dialog.showOpenDialog({
        properties: ["openDirectory", ...(opts?.multiple ? ["multiSelections" as const] : []), "createDirectory"],
        title: opts?.title ?? nativeT("desktop.dialog.chooseFolder"),
        defaultPath: opts?.defaultPath,
      })
      if (result.canceled) return null
      return opts?.multiple ? result.filePaths : result.filePaths[0]
    },
  )

  ipcMain.handle(
    "open-file-picker",
    async (
      event: IpcMainInvokeEvent,
      opts?: { multiple?: boolean; title?: string; defaultPath?: string; extensions?: string[] },
    ) => {
      const result = await dialog.showOpenDialog({
        properties: ["openFile", ...(opts?.multiple ? ["multiSelections" as const] : [])],
        title: opts?.title ?? nativeT("desktop.dialog.chooseFile"),
        defaultPath: opts?.defaultPath,
        filters: pickerFilters(opts?.extensions),
      })
      if (result.canceled) return null
      const files = await describePickedFiles(result.filePaths)
      assertAttachmentBudget(files)
      const token = pickedFiles.add(event.sender.id, result.filePaths)
      return { token, files }
    },
  )

  ipcMain.handle("reference-attachment", (_event, path: string, expected: { size: number; lastModified: number }) =>
    referenceAttachment(path, expected),
  )

  ipcMain.handle("read-picked-file", async (event: IpcMainInvokeEvent, token: string, filePath: string) => {
    return pickedFiles.read(event.sender.id, token, filePath)
  })

  ipcMain.handle("release-picked-files", (event: IpcMainInvokeEvent, token: string) => {
    pickedFiles.release(event.sender.id, token)
  })

  ipcMain.handle(
    "save-file-picker",
    async (_event: IpcMainInvokeEvent, opts?: { title?: string; defaultPath?: string }) => {
      const result = await dialog.showSaveDialog({
        title: opts?.title ?? nativeT("desktop.dialog.saveFile"),
        defaultPath: opts?.defaultPath,
      })
      if (result.canceled) return null
      return result.filePath ?? null
    },
  )

  ipcMain.on("open-external", (_event: IpcMainEvent, url: string) => {
    if (deps.updater.openUpdateLink(url)) return
    openExternalURL(url)
  })

  ipcMain.on("open-local-file", (_event: IpcMainEvent, url: string) => {
    openLocalFileURL(url)
  })

  ipcMain.handle("open-path", async (_event: IpcMainInvokeEvent, path: string, app?: string) => {
    if (!app) return shell.openPath(path)
    await new Promise<void>((resolve, reject) => {
      const [cmd, args] =
        process.platform === "darwin" ? (["open", ["-a", app, path]] as const) : ([app, [path]] as const)
      execFile(cmd, args, (err) => (err ? reject(err) : resolve()))
    })
  })

  ipcMain.handle("reveal-path", async (_event: IpcMainInvokeEvent, path: string, options?: { checkOnly?: boolean }) => {
    const exists = await stat(path).then(
      (info) => (options?.checkOnly ? info.isFile() : true),
      () => false,
    )
    if (!exists) return false
    if (!options?.checkOnly) shell.showItemInFolder(path)
    return true
  })

  ipcMain.handle("read-clipboard-image", () => {
    const image = clipboard.readImage()
    if (image.isEmpty()) return null
    const buffer = image.toPNG().buffer
    const size = image.getSize()
    return { buffer, width: size.width, height: size.height }
  })

  ipcMain.handle("get-window-id", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) throw new Error("Window not found")
    const id = getWindowID(win)
    if (!id) throw new Error("Window ID not found")
    return id
  })

  ipcMain.handle("get-window-focused", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    return win?.isFocused() ?? false
  })

  ipcMain.handle("get-window-fullscreen", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    return win?.isFullScreen() ?? false
  })

  ipcMain.handle("set-window-focus", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    win?.focus()
  })

  ipcMain.handle("show-window", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    win?.show()
  })

  ipcMain.on("relaunch", () => {
    deps.relaunch()
  })

  ipcMain.handle("get-zoom-factor", (event: IpcMainInvokeEvent) => event.sender.getZoomFactor())
  ipcMain.handle("set-zoom-factor", (event: IpcMainInvokeEvent, factor: number) => {
    event.sender.setZoomFactor(factor)
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    updateTitlebar(win)
  })
  ipcMain.handle("get-pinch-zoom-enabled", () => getPinchZoomEnabled())
  ipcMain.handle("set-pinch-zoom-enabled", (_event: IpcMainInvokeEvent, enabled: boolean) => {
    setPinchZoomEnabled(enabled)
  })
  ipcMain.handle("set-titlebar", (event: IpcMainInvokeEvent, theme: TitlebarTheme) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    setTitlebar(win, theme)
  })
  ipcMain.handle("run-desktop-menu-action", (event: IpcMainInvokeEvent, action: DesktopMenuAction) => {
    runDesktopMenuAction(BrowserWindow.fromWebContents(event.sender), action, {
      checkForUpdates: () => void deps.showUpdater(),
      relaunch: deps.relaunch,
    })
  })
}

export function sendMenuCommand(win: BrowserWindow, id: string) {
  win.webContents.send("menu-command", id)
}

export function notifyDeepLinks(win: BrowserWindow) {
  win.webContents.send("deep-link")
}
