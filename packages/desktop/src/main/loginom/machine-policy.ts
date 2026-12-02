import { isIP } from "node:net"
import { app, session } from "electron"

export function disableExternalStartup() {
  app.commandLine.appendSwitch("disable-background-networking")
  // The default Chromium session can resolve its spellcheck download before its request handlers are installed.
  app.commandLine.appendSwitch(
    "host-resolver-rules",
    "MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.*, EXCLUDE [::1]",
  )
  Object.assign(process.env, { NO_PROXY: "*", no_proxy: "*" })
}

export async function restrictRendererNetwork() {
  const renderer = session.defaultSession
  renderer.webRequest.onBeforeRequest(
    { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
    ({ url }, respond) => {
      const hostname = URL.parse(url)?.hostname

      const local =
        hostname === "localhost" || hostname === "[::1]" || (hostname?.startsWith("127.") && isIP(hostname) === 4)

      respond({ cancel: !local })
    },
  )
  renderer.setSpellCheckerEnabled(false)
  await renderer.setProxy({ mode: "direct" })
}
