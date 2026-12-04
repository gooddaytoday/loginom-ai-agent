// Imported first so its evaluation stamps the moment Electron handed control to this module.
import { marks } from "./lifecycle/marks"
import { app } from "electron"
import { acquireApplicationLock, configureApplication } from "./lifecycle/configure"
import { captureOpenUrl, captureSecondInstance } from "./lifecycle/deep-link"
import { disableExternalStartup, restrictRendererNetwork } from "./loginom/machine-policy"
import { LoginomResources } from "./loginom/resources"
import { join } from "node:path"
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
  const { startupNetwork } = await import("./lifecycle/startup-network")
  const network = await startupNetwork()
  const restricted = network.mode === "device"

  // Chromium consumes its proxy switches before ready and can fetch a PAC during the first window's startup.
  if (restricted) {
    app.commandLine.appendSwitch("no-proxy-server")
    disableExternalStartup()
  }

  // Window first, then the bundle: starting the import before ready delays ready itself, because the
  // module graph evaluates on the same thread Chromium needs to finish initialising.
  void app.whenReady().then(async () => {
    marks.ready = Date.now()

    if (restricted) await restrictRendererNetwork()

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

    const { startDesktop } = await import("./desktop")
    startDesktop(network)
  })
}
