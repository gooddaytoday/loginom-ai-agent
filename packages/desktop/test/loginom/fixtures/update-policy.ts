import { app } from "electron"
import updater from "electron-updater"
import { Effect, Exit, Scope } from "effect"
import { join } from "node:path"
import { writeFileSync } from "node:fs"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import { MachinePolicy } from "@loginom-ai-agent/product/policy"
import {
  createWslPlatformTransport,
  createWslReleaseDownloader,
} from "../../../../gui-plugins/src/loginom-gui/wsl-transport"
import { createWslWindowsDownloads } from "../../../../gui-plugins/src/wsl/windows-downloads"
import { readUpdateSettings } from "../../../../gui-plugins/src/update-feed"
import { make } from "../../../../gui-plugins/src/updater/platform"

const root = app.getPath("userData")

const mode = process.env.TEST_UPDATE_SCENARIO

const readSettings = async () =>
  readUpdateSettings({
    network: await NetworkMode.read({ config: root }, () =>
      MachinePolicy.read({ file: join(root, "policy.json"), trusted: async () => true }),
    ),
    s3Path: join(root, "unused.json"),
    preference: null,
    feed: null,
    github: null,
  })

async function exercise() {
  await app.whenReady()

  if (mode?.startsWith("windows")) {
    const online = async () => (await readSettings()).network === "online"
    const transport = createWslPlatformTransport(online, () => false)
    using watch = NetworkMode.watchChanges(online, AbortSignal.timeout(10_000), Error("LOGINOM_UPDATE_SOURCES_CHANGED"))
    const downloads = createWslWindowsDownloads(
      (url, signal) =>
        transport.request(
          new URL(url.hostname === "raw.githubusercontent.com" ? "catalog" : "asset", process.env.TEST_WINDOWS_FEED),
          signal,
        ),
      async () => "x64",
    )

    try {
      return await downloads
        .installDistro("Debian", watch, true, async () => {
          writeFileSync(join(root, "handoff"), "started")
        })
        .catch(async (error: unknown) => {
          await watch.check()
          throw error
        })
    } finally {
      transport.close()
    }
  }

  if (mode?.startsWith("wsl")) {
    const download = createWslReleaseDownloader()

    return download({
      version: "2.3.1",
      destination: join(root, "cli.tar.gz"),
      systemProxyEnabled: false,
      signal: AbortSignal.timeout(10_000),
      readSettings,
    })
  }

  app.setPath("downloads", join(root, "downloads"))
  updater.autoUpdater.forceDevUpdateConfig = true

  if (mode === "AppImage-late")
    updater.autoUpdater.once("update-downloaded", () =>
      writeFileSync(join(root, "loginom-ai-agent.jsonc"), '{"network":"device"}'),
    )
  const scope = Scope.makeUnsafe()

  try {
    const platform = await Effect.runPromise(make(readSettings, "prod", () => false).pipe(Scope.provide(scope)))
    const result = await Effect.runPromise(platform.checkForUpdate)

    if (result?.mode === "restart") return await Effect.runPromise(platform.stageUpdate())

    if (result?.mode === "external" && platform.externalInstall)
      return await Effect.runPromise(platform.externalInstall(result.url))

    throw Error("Unexpected update result " + JSON.stringify(result))
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void))
  }
}

void exercise().then(
  () => {
    if (mode?.endsWith("-continue")) {
      console.log("Update completed")

      return app.exit(0)
    }

    console.error("Update unexpectedly completed")
    app.exit(1)
  },
  (error) => {
    console.log(error instanceof Error ? error.message : String(error))
    app.exit(0)
  },
)
