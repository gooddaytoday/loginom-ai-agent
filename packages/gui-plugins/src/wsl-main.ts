import { productChannel } from "@loginom-ai-agent/product"
import type { Plugin } from "@opencode/plugin/gui/main"
import { setupWsl } from "./wsl/main"
import { discoverProductCli, installProductCli } from "./loginom-gui/wsl-install"
import type { createWslReleaseDownloader } from "./loginom-gui/wsl-transport"
import { readDesktopUpdateSettings } from "./update-feed"
import { wslCliProfileVariables } from "./loginom-gui/wsl-path"

export function loginomWslMain(systemProxyEnabled: () => boolean): Plugin.MainSetup {
  return (ctx) => {
    const readSettings = () => readDesktopUpdateSettings({ channel: productChannel(ctx.app.channel), preference: null })
    let downloader: Promise<ReturnType<typeof createWslReleaseDownloader>> | undefined

    return setupWsl(ctx, {
      discover: discoverProductCli,
      allowWindowsDownloads: async () => {
        return (await readSettings()).network === "online"
      },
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
