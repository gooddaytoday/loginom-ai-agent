export * as ApplicationLifecycle from "./index"

import { app, BrowserWindow, dialog } from "electron"
import type { Event } from "electron"
import { Context, Effect, Layer } from "effect"
import { once } from "node:events"
import { DeepLinks } from "../deep-links"
import { DashboardLinks } from "../loginom/dashboard-links"
import { showQuitDialog } from "../loginom/quit-dialog"
import { confirmPackageQuit } from "../loginom/quit-packages"
import { DesktopLogging, scoped } from "../native/logging"
import { nativeT } from "../native/translations"
import { SidecarCredentials } from "../service/sidecar-credentials"
import { DesktopStorage } from "../storage"
import { safeWebContentsURL } from "../windows/state"
import { getLastFocusedWindow, getMainWindows, mainWindows } from "../windows"
import type { Scope } from "@opencode/plugin/gui/host"
import { APP_SCHEME } from "../constants"
import { captureOpenUrl, captureSecondInstance, protocolUrls, startupUrls, takeEarlyUrls } from "./deep-link"
import { marks } from "./marks"
import {
  createDriver,
  needsQuitConfirmation,
  preventsQuit,
  quitsWhenAllWindowsClosed,
  restoresWindows,
  type Handoff,
  type State,
} from "./machine"
import { initializeFirstLaunchOnboarding } from "./onboarding"
import { Shutdown } from "./shutdown"

export interface Interface {
  readonly relaunch: () => void
  readonly deepLinks: DeepLinks.Interface
  /** Loginom AI Agent (B4.15): dashboard links, which wait for the service `connect` hands over. */
  readonly dashboards: DashboardLinks.Queue
  /** Where the app stands between running and exiting. */
  readonly state: () => State
  /**
   * Stops every plugin but the one whose scope is `keep`, then runs the handoff, or relaunches without one. When the
   * handoff fails, the stopped plugins start again before the promise rejects.
   */
  readonly restart: (keep: Scope, handoff?: Handoff) => Promise<void>
  readonly createWindow: () => BrowserWindow
  readonly restoreWindows: () => BrowserWindow[]
}

export class Service extends Context.Service<Service, Interface>()("opencode/desktop/ApplicationLifecycle") {}

const runtime = Layer.effect(
  Service,
  Effect.gen(function* () {
    const shutdown = yield* Shutdown.Service
    const context = yield* Effect.context()
    const runFork = Effect.runForkWith(context)
    const runPromise = Effect.runPromiseWith(context)
    const exits = new Set<NodeJS.Immediate>()

    // A hung step would otherwise leave every quit, or the app after a failed handoff, waiting on it forever.
    // Loginom AI Agent (B4.10): the stop waits for the background service to close its Loginom runtimes (Host: up to
    // 60 s) and exit. `Service.stop` gives it 2 s to accept the request and 70 s to exit, then SIGTERM and SIGKILL for
    // 5 s each: 82 s, plus a service an attempt in flight was starting.
    const driver = createDriver({
      confirmExit: async () => {
        const data = SidecarCredentials.get()

        if (!data) return true

        const { OpenCode } = await import("@opencode/client")
        const authorization = SidecarCredentials.authorization(data, data.url)
        const { rpc } = OpenCode.make({ baseUrl: data.url, headers: authorization ? { authorization } : {} })

        const show = (options: Electron.MessageBoxOptions) => {
          const parent = getLastFocusedWindow()

          return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options)
        }

        return confirmPackageQuit({
          rpc,
          ask: (prompt, choices) => showQuitDialog({
            parent: getLastFocusedWindow() ?? undefined,
            title: nativeT("desktop.loginom.quit.title"),
            message: prompt.kind === "unknown" ? nativeT("desktop.loginom.quit.unknown") : nativeT(
              "desktop.loginom.quit.unsaved",
              {
                package: prompt.name ?? nativeT("desktop.loginom.quit.draft"),
                conversation: prompt.conversation ?? nativeT("desktop.loginom.quit.untitled"),
              },
            ),
            cancel: "cancel",
            choices: choices.map((value) => ({ value, label: nativeT(`desktop.loginom.quit.${value}`) })),
          }),
          failed: async (key) => {
            await show({ type: "warning", message: nativeT(`desktop.loginom.quit.${key}`) })
          },
        })
      },
      stop: (): Promise<void> => {
        const stop = shutdown.stop.pipe(
          Effect.timeoutOrElse({
            duration: "90 seconds",
            orElse: () => Effect.logError("shutdown timed out, continuing anyway"),
          }),
        )

        if (restoresWindows(driver.state())) return runPromise(stop)

        // Let each renderer unload and release its connections before stopping the service it is talking to.
        return runPromise(
          Effect.forEach(
            getMainWindows(),
            (window) =>
              Effect.promise(async (signal) => {
                if (window.isDestroyed()) return
                const closed = once(window, "closed", { signal })
                window.close()
                await closed
              }),
            { concurrency: "unbounded", discard: true },
          ).pipe(
            Effect.timeoutOrElse({
              duration: "2 seconds",
              orElse: () =>
                Effect.sync(() => {
                  for (const window of getMainWindows()) window.destroy()
                }),
            }),
            Effect.andThen(stop),
          ),
        )
      },
      resume: () =>
        runPromise(
          shutdown.resume.pipe(
            Effect.timeoutOrElse({
              duration: "10 seconds",
              orElse: () => Effect.logError("resume timed out, continuing anyway"),
            }),
          ),
        ),
      // Electron records a cancelled quit only after `before-quit` returns. A stop with nothing to do finishes in a
      // microtask, so quitting from it would be overwritten and the app would stay alive with no windows. Quit on the
      // next tick instead.
      exit: (mode) => {
        const exit = setImmediate(() => {
          exits.delete(exit)

          if (mode === "relaunch") app.relaunch()
          app.quit()
        })

        exits.add(exit)
      },
    })

    const relaunch = () => driver.dispatch({ type: "exit.confirmation.requested", mode: "relaunch" })

    const windows = yield* mainWindows({
      appState: driver.state,
      relaunch,
      requestQuit: () => app.quit(),
      sessionEnding: () => driver.dispatch({ type: "session.ending" }),
    })

    const createWindow = windows.create
    const restoreWindows = windows.restore

    const focusWindow = (win: BrowserWindow | null) => {
      if (!win) return

      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    }

    const deepLinks = yield* DeepLinks.make(focusWindow)

    const dashboards = DashboardLinks.make(APP_SCHEME, (link, result) => {
      runFork(
        result.status === "fulfilled"
          ? Effect.logInfo("dashboard link prepared", { ...link, reply: result.value })
          : Effect.logError("dashboard link failed", { ...link, error: result.reason }),
      )
      deepLinks.receive([DashboardLinks.delivery(link, result)])
    })

    // Loginom AI Agent (B4.15): every product link goes to the windows, and a dashboard's link to the service too.
    const receive = (urls: readonly string[]) => {
      deepLinks.receive(urls)
      dashboards.receive(urls)
    }

    receive(startupUrls(process.argv, process.platform, APP_SCHEME))

    const secondInstance = (_event: Event, argv: string[]) => {
      const urls = protocolUrls(argv, APP_SCHEME)

      if (urls.length) {
        runFork(Effect.logInfo("deep link received via second-instance", { urls }))
        receive(urls)
      }

      if (!urls.length) focusWindow(getLastFocusedWindow())
    }

    const receiveOpenUrl = (url: string) => {
      const urls = protocolUrls([url], APP_SCHEME)

      if (!urls.length) return

      runFork(Effect.logInfo("deep link received via open-url", { url }))
      receive(urls)
    }

    const openUrl = (event: Event, url: string) => {
      event.preventDefault()
      receiveOpenUrl(url)
    }

    const beforeQuit = (event: Event) => {
      if (preventsQuit(driver.state())) event.preventDefault()

      if (needsQuitConfirmation(driver.state()))
        return driver.dispatch({ type: "exit.confirmation.requested", mode: "quit" })

      driver.dispatch({ type: "before.quit" })
    }

    const willQuit = () => driver.dispatch({ type: "will.quit" })

    const childProcessGone = (_event: Event, details: Electron.Details) => {
      runFork(scoped("utility", Effect.logError("child process gone", { details })))
    }

    const renderProcessGone = (
      _event: Event,
      webContents: Electron.WebContents,
      details: Electron.RenderProcessGoneDetails,
    ) => {
      runFork(
        scoped("window", Effect.logError("app render process gone", { url: safeWebContentsURL(webContents), details })),
      )
    }

    const signal = () => driver.dispatch({ type: "exit.requested", mode: "quit" })

    const windowAllClosed = () => {
      if (quitsWhenAllWindowsClosed(driver.state(), process.platform)) app.quit()
    }

    const activate = () => {
      if (!restoresWindows(driver.state())) return

      if (BrowserWindow.getAllWindows().length === 0) restoreWindows()
    }

    let windowsWired = false

    app.on("second-instance", secondInstance)
    app.on("open-url", openUrl)
    app.off("second-instance", captureSecondInstance)

    if (process.platform === "darwin") app.off("open-url", captureOpenUrl)
    const earlyUrls = takeEarlyUrls(APP_SCHEME)

    if (earlyUrls.length) {
      runFork(Effect.logInfo("deep links received during startup", { urls: earlyUrls }))
      receive(earlyUrls)
    }

    app.on("before-quit", beforeQuit)
    app.on("will-quit", willQuit)
    app.on("child-process-gone", childProcessGone)
    app.on("render-process-gone", renderProcessGone)
    process.on("SIGINT", signal)
    process.on("SIGTERM", signal)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        app.off("second-instance", secondInstance)
        app.off("open-url", openUrl)
        app.off("before-quit", beforeQuit)
        app.off("will-quit", willQuit)
        app.off("child-process-gone", childProcessGone)
        app.off("render-process-gone", renderProcessGone)
        app.off("window-all-closed", windowAllClosed)
        app.off("activate", activate)
        process.off("SIGINT", signal)
        process.off("SIGTERM", signal)
        exits.forEach(clearImmediate)
        exits.clear()
      }),
    )

    return Service.of({
      relaunch,
      deepLinks,
      dashboards,
      state: driver.state,
      restart: driver.restart,
      createWindow,
      restoreWindows: () => {
        // A quit that started while the layers loaded (the user closed the first window) opens no new window.
        if (!restoresWindows(driver.state())) return []

        if (!windowsWired) {
          windowsWired = true
          app.on("window-all-closed", windowAllClosed)
          app.on("activate", activate)
        }

        return restoreWindows()
      },
    })
  }),
)

// Storage opens after the entry module has set userData and before the renderer loads, so window
// teardown can clear a window's persisted state and every renderer request finds it ready.
const platform = Layer.mergeAll(
  DesktopLogging.layer,
  Shutdown.layer,
  DesktopStorage.layer.pipe(Layer.provide(DesktopLogging.layer)),
)

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    // Decide first-launch state before the storage layer creates drafts.sqlite, which would
    // otherwise read as evidence of an earlier launch on a fresh install.
    yield* initializeFirstLaunchOnboarding(app.getPath("userData"))
    marks.onboarding = Date.now()

    return runtime.pipe(Layer.provideMerge(platform))
  }),
)
