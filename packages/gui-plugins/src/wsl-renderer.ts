import { setupWslRenderer } from "./wsl/renderer"
import { wslSetupCommand } from "./loginom-gui/wsl-path"

export default function setup(ctx: Parameters<typeof setupWslRenderer>[0]) {
  return setupWslRenderer(ctx, wslSetupCommand)
}
