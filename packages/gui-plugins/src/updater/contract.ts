import { BuiltinContract } from "@opencode/plugin/gui/builtin"
import type { UpdaterState } from "@opencode/plugin/gui/updater"

export const DesktopUpdateStatus = BuiltinContract.define<() => UpdaterState | undefined, "updater.builtin.desktop-status">(
  "updater.builtin.desktop-status",
)
