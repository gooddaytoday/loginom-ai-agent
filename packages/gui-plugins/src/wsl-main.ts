import { productChannel } from "@loginom-ai-agent/product"
import type { Plugin } from "@opencode/plugin/gui/main"
import { setupWsl } from "./wsl/main"
import { discoverProductCli, installProductCli } from "./loginom-gui/wsl-install"
import type { createWslPlatformTransport, createWslReleaseDownloader } from "./loginom-gui/wsl-transport"
import { readDesktopUpdateSettings } from "./update-feed"
import { wslCliProfileVariables } from "./loginom-gui/wsl-path"
import { createWslWindowsDownloads } from "./wsl/windows-downloads"

export function loginomWslMain(systemProxyEnabled: () => boolean): Plugin.MainSetup {
  return (ctx) => {
    const readSettings = () => readDesktopUpdateSettings({ channel: productChannel(ctx.app.channel), preference: null })
    const allowWindowsDownloads = async () => (await readSettings()).network === "online"
    let downloader: Promise<ReturnType<typeof createWslReleaseDownloader>> | undefined
    let platformTransport: ReturnType<typeof createWslPlatformTransport> | undefined
    ctx.onCleanup(() => platformTransport?.close())

    return setupWsl(ctx, {
      discover: discoverProductCli,
      allowWindowsDownloads,
      windowsDownloads: createWslWindowsDownloads(
        async (url, signal) => {
          const { createWslPlatformTransport } = await import("./loginom-gui/wsl-transport")
          signal.throwIfAborted()
          platformTransport ??= createWslPlatformTransport(allowWindowsDownloads, systemProxyEnabled)
          return platformTransport.request(url, signal)
        },
        async () => {
          const { app } = await import("electron")
          return app.runningUnderARM64Translation ? "arm64" : process.arch
        },
      ),
      unset: wslCliProfileVariables,
      install: ({ ctx, runtime, distro, version, logFailure }) =>
        installProductCli(
          (script, options) => runtime.runWslSh(script, distro, options),
          version,
          ctx.t,
          ctx.signal,
          logFailure,
          async (destination, signal) => {
            downloader ??= import("./loginom-gui/wsl-transport").then(({ createWslReleaseDownloader }) =>
              createWslReleaseDownloader(),
            )
            const download = await downloader

            return download({
              version,
              destination,
              signal,
              readSettings,
              systemProxyEnabled: systemProxyEnabled(),
            })
          },
        ),
    })
  }
}

export default loginomWslMain(() => true)
