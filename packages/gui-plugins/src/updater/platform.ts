import { execFile } from "node:child_process"
import { isDeepStrictEqual, promisify } from "node:util"
import { app, autoUpdater, shell, type AuthInfo } from "electron"
import pkg from "electron-updater"
import { Effect, Match } from "effect"
import { Product } from "@loginom-ai-agent/product"
import { redactUpdateMessage } from "@loginom-ai-agent/product/update-signature"
import {
  checkAutomaticUpdate,
  compareUpdateVersions,
  downloadSignedUpdate,
  downloadTarget,
  loadSignedUpdate,
  matchUpdateManifest,
  updateMode,
  type SelectedUpdate,
} from "./signed-feed"
import { readUpdateBytes, updateTargetAllowed, type readDesktopUpdateSettings, type UpdateSource } from "../update-feed"
import type { Platform } from "./machine"
import { updateProxy } from "../update-proxy"
import { updateRequest } from "../update-request"
import { downloadInstaller } from "./manual-download"

const updateClient = pkg.autoUpdater

const execFileAsync = promisify(execFile)

const restartTimeout = 10_000

const unpackTimeout = 120_000

export const make = Effect.fn("Updater.platform")(function* (
  readSettings: () => Promise<Awaited<ReturnType<typeof readDesktopUpdateSettings>> | undefined>,
  productChannel: keyof typeof Product.channels,
  systemProxyEnabled: () => boolean,
) {
  const currentVersion = app.getVersion()
  const mode = updateMode(process.platform, process.env.APPIMAGE)
  const preferArm64 = process.platform === "win32" && app.runningUnderARM64Translation

  const file = Match.value(process.platform).pipe(
    Match.when("darwin", () => "latest-mac.yml"),
    Match.when("linux", () => "latest-linux.yml"),
    Match.orElse(() => "latest.yml"),
  )

  const runFork = Effect.runForkWith(yield* Effect.context())
  const safe = (values: unknown[]) => values.map((value) => redactUpdateMessage(String(value)))
  let credentials: ReturnType<typeof updateProxy>["credentials"] | undefined

  const login = (auth: AuthInfo, callback: (username: string, password: string) => void) => {
    const selected = credentials?.(auth)

    if (selected) return callback(selected.username, selected.password)

    // SAFETY: Electron's ClientRequest login callback accepts zero arguments to cancel authentication.
    const cancel = callback as () => void
    cancel()
  }

  yield* Effect.acquireRelease(
    Effect.sync(() => updateClient.on("login", login)),
    () =>
      Effect.sync(() => {
        updateClient.off("login", login)
      }),
  )
  updateClient.logger = {
    info: (...args) => runFork(Effect.logInfo(...safe(args))),
    warn: (...args) => runFork(Effect.logWarning(...safe(args))),
    error: (...args) => runFork(Effect.logError(...safe(args))),
    debug: (...args) => runFork(Effect.logDebug(...safe(args))),
  }
  updateClient.requestHeaders = { "User-Agent": `${Product.slug}/${currentVersion}/desktop` }
  updateClient.allowPrerelease = false
  updateClient.allowDowngrade = false
  updateClient.autoDownload = false
  updateClient.autoInstallOnAppQuit = false
  updateClient.disableWebInstaller = true
  updateClient.disableDifferentialDownload = true

  const read = (url: string, timeout: number, source: UpdateSource) =>
    readUpdateBytes(url, (url) => updateRequest(url, updateClient.netSession, source, login), timeout)

  const failure = (message: string) => Error(redactUpdateMessage(message))

  let selectedSources: readonly UpdateSource[] = []

  // Owner decision policy-feed-redirects: electron-updater follows installer redirects on its own, so the updater
  // session cancels any request outside a machine-policy feed before it is sent.
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      updateClient.netSession.webRequest.onBeforeRequest((details, callback) =>
        callback({ cancel: !selectedSources.every((source) => updateTargetAllowed(details.url, source)) }),
      ),
    ),
    () => Effect.sync(() => updateClient.netSession.webRequest.onBeforeRequest(null)),
  )

  const currentSources = async (signal: AbortSignal) => {
    const settings = await readSettings()
    signal.throwIfAborted()

    if (!settings?.enabled || !isDeepStrictEqual(settings.sources, selectedSources))
      throw Error("LOGINOM_UPDATE_SOURCES_CHANGED")

    return settings.sources
  }

  const loadFallback = async (signal: AbortSignal) =>
    loadSignedUpdate({
      sources: (await currentSources(signal)).filter((source) => source.kind !== "github"),
      file,
      currentVersion,
      read,
      productChannel,
    })

  let approved: Awaited<ReturnType<typeof checkAutomaticUpdate>>
  let notification: { selected: SelectedUpdate; url: string; file: SelectedUpdate["signed"]["files"][number] } | undefined

  return {
    checkForUpdate: Effect.tryPromise({
      try: async (signal) => {
        approved = undefined
        notification = undefined
        const settings = await readSettings()
        signal.throwIfAborted()

        if (!settings?.enabled) return { mode: "blocked" } as const
        const { sources } = settings
        selectedSources = sources
        const proxy = updateProxy(process.env, systemProxyEnabled())

        credentials = proxy.credentials
        await updateClient.netSession.setProxy(proxy.config)
        await updateClient.netSession.closeAllConnections()
        signal.throwIfAborted()
        const selected = await loadSignedUpdate({ sources, file, currentVersion, read, productChannel })
        signal.throwIfAborted()

        if (
          !selected ||
          compareUpdateVersions(selected.signed.version, currentVersion) <= 0 ||
          selected.signed.stagingPercentage === 0
        )
          return undefined

        if (mode === "notify") {
          const extension = process.platform === "darwin" ? /\.dmg$/i : /\.deb$/i
          const installer = selected.signed.files.find((candidate) => extension.test(candidate.url))

          if (!installer) throw Error("LOGINOM_UPDATE_TARGET_INVALID")

          if (!(await updateClient.isUserWithinRollout(selected.signed))) return undefined
          signal.throwIfAborted()
          notification = { selected, url: selected.url(installer.url, false), file: installer }

          return { mode: "external", version: selected.signed.version, url: notification.url } as const
        }

        const candidate = await checkAutomaticUpdate(updateClient, selected, preferArm64)
        signal.throwIfAborted()
        approved = candidate

        if (approved) return { mode: "restart", version: approved.info.version } as const
      },
      catch: (error) => failure(error instanceof Error ? error.message : String(error)),
    }),
    stageUpdate: () =>
      Effect.tryPromise({
        try: async (signal) => {
          if (!approved || downloadTarget(updateClient) !== approved.info)
            throw Error("LOGINOM_UPDATE_MANIFEST_MISMATCH")
          const { selected, info } = approved
          matchUpdateManifest(selected.signed, info)
          await currentSources(signal)

          updateClient.allowDowngrade = false

          return downloadSignedUpdate({
            selected,
            fallback: () => loadFallback(signal),
            download: async (target) => {
              if (target !== selected && !(await checkAutomaticUpdate(updateClient, target, preferArm64)))
                throw Error("LOGINOM_UPDATE_MANIFEST_MISMATCH")

              return updateClient.downloadUpdate()
            },
          })
        },
        catch: (error) => failure(error instanceof Error ? error.message : String(error)),
      }).pipe(Effect.flatMap(unpackInstaller)),
    externalInstall:
      mode === "notify"
        ? (url: string) =>
            Effect.tryPromise({
              try: async (signal) => {
                await currentSources(signal)

                const target = notification

                if (!target || target.url !== url) throw Error("LOGINOM_UPDATE_TARGET_INVALID")

                const installer = await downloadSignedUpdate({
                  selected: target.selected,
                  fallback: () => loadFallback(signal),
                  download: (release) =>
                    downloadInstaller({
                      directory: app.getPath("downloads"),
                      url: release.url(target.file.url),
                      sha512: target.file.sha512,
                      source: release.source,
                      session: updateClient.netSession,
                      login,
                      signal,
                    }),
                })

                shell.showItemInFolder(installer)
              },
              catch: (error) => failure(error instanceof Error ? error.message : String(error)),
            })
        : undefined,
    installAndRestart,
  } satisfies Platform
})

// The NSIS installer unpacks the update beside the install directory while the app keeps running, so the
// install after the restart moves one directory into place instead of decompressing the whole app. When this
// fails, the restart still installs the update, only slower.
function unpackInstaller(files: string[]) {
  const installer = files.find((file) => file.endsWith(".exe"))

  if (process.platform !== "win32" || !app.isPackaged || !installer) return Effect.void

  return Effect.tryPromise(() =>
    execFileAsync(installer, ["--stage"], { windowsHide: true, timeout: unpackTimeout }),
  ).pipe(
    Effect.andThen(Effect.logInfo("update unpacked before restart", { installer })),
    Effect.catch((error) =>
      Effect.logWarning("update not unpacked before restart", {
        installer,
        message: error.cause instanceof Error ? error.cause.message : String(error.cause),
      }),
    ),
  )
}

const installAndRestart = Effect.callback<void, Error>((resume) => {
  const cleanup = () => {
    autoUpdater.removeListener("before-quit-for-update", started)
    updateClient.removeListener("error", fail)
  }

  const started = () => {
    cleanup()
    resume(Effect.void)
  }

  const fail = (error: Error) => {
    cleanup()
    resume(Effect.fail(error))
  }

  autoUpdater.once("before-quit-for-update", started)
  updateClient.once("error", fail)

  try {
    updateClient.quitAndInstall()
  } catch (error) {
    fail(error instanceof Error ? error : new Error(String(error)))
  }

  return Effect.sync(cleanup)
}).pipe(
  Effect.timeoutOrElse({
    duration: restartTimeout,
    orElse: () =>
      Effect.logError("update restart did not start").pipe(
        Effect.andThen(Effect.fail(new Error("Update restart did not start"))),
      ),
  }),
)
