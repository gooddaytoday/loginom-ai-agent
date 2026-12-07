// Imported first so its evaluation stamps the moment Electron handed control to this module.
import { marks } from "./lifecycle/marks"
import { app, dialog } from "electron"
import { acquireApplicationLock, configureApplication } from "./lifecycle/configure"
import { captureOpenUrl, captureSecondInstance } from "./lifecycle/deep-link"
import { LoginomResources } from "./loginom/resources"
import { mkdir } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { markCrashSession, monitorMainCrashes } from "./native/crash-logging"
import { logFiles, writeCrash } from "./native/log-files"
import { startSidecarProbe } from "./service/sidecar-probe"
import { registerStorageSnapshotHandler } from "./storage/snapshot"
import { createEarlyWindow, earlyWindowClosed } from "./windows/early"
import { rendererAssetsServed } from "./windows/protocol"
import { registerRendererScheme } from "./windows/scheme"

// This module stays small on purpose. Electron holds the ready event until the entry module has
// finished, and the first window should be on screen before the rest of the main process — a few
// hundred milliseconds of module evaluation and layers — loads. Configuration and the scheme must
// precede ready; the window is created the moment ready fires; everything else is imported after.
configureApplication()

// Loginom AI Agent (B4.8a): the installer runs `--verify-resources` after it copies the app (0.4). Verify and exit with 0
// or 1 before the single-instance lock, so neither a window nor the service starts.
if (process.argv.includes("--verify-resources"))
  void LoginomResources.verify(LoginomResources.installation(app)).then(
    () => app.exit(0),
    (error) => {
      console.error(error)
      app.exit(1)
    },
  )
else if (acquireApplicationLock()) {
  // Buffer incoming links while the first window opens and before the lifecycle module loads.
  app.on("second-instance", captureSecondInstance)

  if (process.platform === "darwin") app.on("open-url", captureOpenUrl)
  app.once("quit", monitorMainCrashes(writeCrash))
  const logs = logFiles()
  const endSession = markCrashSession(logs.root, logs.run, join(app.getPath("userData"), "Crashpad"), writeCrash)
  app.once("quit", endSession)
  // Windows can end the session before the window is handed to the lifecycle layer.
  app.on("browser-window-created", (_event, window) => window.once("session-end", endSession))
  registerRendererScheme()
  // Window first, then the bundle: starting the import before ready delays ready itself, because the
  // module graph evaluates on the same thread Chromium needs to finish initialising.
  void app.whenReady().then(async () => {
    marks.ready = Date.now()
    if (
      process.platform === "linux" &&
      process.env.DISPLAY &&
      !process.env.WAYLAND_DISPLAY &&
      !process.env.IBUS_ADDRESS_FILE
    ) {
      const config = process.env.XDG_CONFIG_HOME
      const directory = join(config && isAbsolute(config) ? config : join(homedir(), ".config"), "ibus", "bus")
      // GTK can deadlock on the first text focus while IBus installs a GIO watch in a missing directory.
      const deadline = new AbortController()
      const prepared = await Promise.race([
        mkdir(directory, { recursive: true, mode: 0o700 }).then(
          () => true,
          () => false,
        ),
        delay(3_000, false, { signal: deadline.signal, ref: false }),
      ]).finally(() => deadline.abort())
      if (!prepared) {
        const { nativeT } = await import("./native/translations")
        dialog.showErrorBox(
          nativeT("desktop.recovery.loadFailed"),
          nativeT("desktop.recovery.inputMethod", { directory }),
        )
        app.exit(1)
        return
      }
    }
    registerStorageSnapshotHandler()
    createEarlyWindow()
    marks.window = Date.now()
    startSidecarProbe()

    // The window's renderer is already loading. Its HTML and preloaded chunks are served from this
    // thread, so the bundle waits for that burst to be answered (or a cap) before it evaluates.
    if (!process.env.ELECTRON_RENDERER_URL) await rendererAssetsServed({ quietMs: 40, capMs: 400 })
    marks.served = Date.now()

    // Closing the first window before now quit the app; loading the layers would only start work it interrupts.
    if (earlyWindowClosed()) return

    return import("./desktop")
  })
}
