import { app, session, webContents, type WebContents } from "electron"
import { productChannel } from "@loginom-ai-agent/product"
import { desktopDirectories, desktopNetwork, DesktopNetwork } from "@opencode/gui-plugins/desktop-network"

/**
 * Loginom AI Agent: reads the network snapshot before Electron is ready and closes everything a closed contour keeps
 * out. Chromium takes these switches before ready only: without them it can fetch a proxy script or a spelling
 * dictionary before the first window exists. The entry module awaits this, which holds ready for a few milliseconds.
 */
export async function startNetwork() {
  // Read at call time: the login shell can move the service's folders once it has answered.
  const channel = productChannel(import.meta.env.LOGINOM_AI_AGENT_CHANNEL)
  const network = await DesktopNetwork.start(() => desktopNetwork(desktopDirectories(channel)))
  DesktopNetwork.install(network)
  network.guardSockets()
  // The default session and every partition of a plugin.
  app.on("session-created", (created) => void network.guard(created))
  app.on("web-contents-created", (_event, contents) => {
    if (network.closed()) limitWebRTC(contents)
  })
  network.onClosed(() => {
    webContents.getAllWebContents().forEach(limitWebRTC)
    // A running Chromium does not read its switches again. A proxy that is not there stands in for the resolver rule:
    // it also stops what request listeners never see, such as connections a page opens ahead.
    void session.defaultSession.setProxy({
      mode: "fixed_servers",
      proxyRules: "http://127.0.0.1:9",
      proxyBypassRules: network.snapshot()?.allowed.join(","),
    })
  })

  const rules = network.resolverRules()

  if (!rules) return
  app.commandLine.appendSwitch("host-resolver-rules", rules)
  app.commandLine.appendSwitch("no-proxy-server")
  app.commandLine.appendSwitch("force-webrtc-ip-handling-policy", "disable_non_proxied_udp")
}

// WebRTC sends its own datagrams past every listener and proxy.
function limitWebRTC(contents: WebContents) {
  if (!contents.isDestroyed()) contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp")
}
