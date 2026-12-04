import { productChannel } from "@loginom-ai-agent/product"
import type { Plugin } from "@opencode/plugin/gui/main"
import { setupWsl } from "./wsl/main"
import { discoverProductCli, installProductCli } from "./loginom-gui/wsl-install"
import { readDesktopUpdateSettings } from "./update-feed"
import { wslCliProfileVariables } from "./loginom-gui/wsl-path"

export function loginomWslMain(systemProxyEnabled: () => boolean): Plugin.MainSetup {
  return (ctx) => {
    const readSettings = () => readDesktopUpdateSettings({ channel: productChannel(ctx.app.channel), preference: null })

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
            const { fetchWslRelease } = await import("./loginom-gui/wsl-transport")

            return fetchWslRelease({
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
