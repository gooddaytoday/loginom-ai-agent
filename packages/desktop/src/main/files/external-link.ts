import type { MessageBoxOptions } from "electron"
import { contourAllows } from "@opencode/gui-plugins/desktop-network"
import { nativeT } from "../native/translations"

type System = {
  open(url: string): Promise<void>
  ask(options: MessageBoxOptions): Promise<{ response: number }>
  copy(text: string): Promise<void>
}

// Loaded on use: a unit test has no Electron.
async function electron(): Promise<System> {
  const { clipboard, dialog, shell } = await import("electron")

  return {
    open: (url) => shell.openExternal(url),
    ask: (options) => dialog.showMessageBox(options),
    copy: async (text) => void (await clipboard.writeText(text)),
  }
}

/**
 * Opens a checked web or mail address outside the app. In «Закрытый контур» a web address that is not in the list stays
 * closed: a message names it and offers to copy it, so the person can decide where to open it.
 */
export async function openExternalLink(url: string, system?: System) {
  const { open, ask, copy } = system ?? (await electron())

  if (url.startsWith("mailto:") || contourAllows(url)) {
    await open(url)

    return true
  }

  const { response } = await ask({
    type: "info",
    message: nativeT("desktop.network.linkClosed.title"),
    detail: nativeT("desktop.network.linkClosed.detail", { address: new URL(url).origin }),
    buttons: [nativeT("desktop.network.linkClosed.close"), nativeT("desktop.network.linkClosed.copy")],
    defaultId: 0,
    cancelId: 0,
  })

  if (response === 1) await copy(url)

  return false
}
