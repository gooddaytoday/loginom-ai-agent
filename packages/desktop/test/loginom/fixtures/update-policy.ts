import { app } from "electron"
import updater from "electron-updater"
import { Effect, Exit, Scope } from "effect"
import { join } from "node:path"
import { writeFileSync } from "node:fs"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import { createWslReleaseDownloader } from "../../../../gui-plugins/src/loginom-gui/wsl-transport"
import { readUpdateSettings } from "../../../../gui-plugins/src/update-feed"
import { make } from "../../../../gui-plugins/src/updater/platform"

const root = app.getPath("userData")

const mode = process.env.TEST_UPDATE_SCENARIO

const readSettings = async () =>
  readUpdateSettings({
    policyPath: join(root, "policy.json"),
    network: await NetworkMode.read(root),
    s3Path: join(root, "unused.json"),
    preference: null,
    feed: null,
    github: null,
  })

async function exercise() {
  await app.whenReady()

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
