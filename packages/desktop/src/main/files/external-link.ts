import { clipboard, dialog, shell } from "electron"
import { contourAllows } from "@opencode/gui-plugins/desktop-network"
import { nativeT } from "../native/translations"

/**
 * Opens a checked web or mail address outside the app. In «Закрытый контур» a web address that is not in the list stays
 * closed: a message names it and offers to copy it, so the person can decide where to open it.
 */
export async function openExternalLink(url: string) {
  if (url.startsWith("mailto:") || contourAllows(url)) {
    await shell.openExternal(url)

    return true
  }

  const { response } = await dialog.showMessageBox({
    type: "info",
    message: nativeT("desktop.network.linkClosed.title"),
    detail: nativeT("desktop.network.linkClosed.detail", { address: new URL(url).origin }),
    buttons: [nativeT("desktop.network.linkClosed.close"), nativeT("desktop.network.linkClosed.copy")],
    defaultId: 0,
    cancelId: 0,
  })

  if (response === 1) await clipboard.writeText(url)

  return false
}
