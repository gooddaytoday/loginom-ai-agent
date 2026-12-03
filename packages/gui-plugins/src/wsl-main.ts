import { productChannel, productSlug } from "@loginom-ai-agent/product"
import { roots } from "@opencode/util/global-roots"
import type { Plugin } from "@opencode/plugin/gui/main"
import { setupWsl } from "./wsl/main"
import { discoverProductCli, installProductCli } from "./loginom-gui/wsl-install"
import { wslCliProfileVariables } from "./loginom-gui/wsl-path"

export function loginomWslMain(systemProxyEnabled: () => boolean): Plugin.MainSetup {
  return (ctx) =>
    setupWsl(ctx, {
      discover: discoverProductCli,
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
              systemProxyEnabled: systemProxyEnabled(),
              config: roots(productSlug(productChannel(ctx.app.channel))).config,
            })
          },
        ),
    })
}

export default loginomWslMain(() => true)
