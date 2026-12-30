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
  const chromium = runningChromium(network)
  app.on("web-contents-created", (_event, contents) => {
    if (network.closed()) chromium.limitWebRTC(contents)
  })
  network.onSwitched((closed) => (closed ? chromium.close() : chromium.open()))
  // The tab with sites has a proxy of its own that ends its tunnels, and downloads end by their own signals.
  network.onLeft((left) => {
    if (left === session.defaultSession) void chromium.endConnections()
  })

  const rules = network.resolverRules()

  if (!rules) return
  app.commandLine.appendSwitch("host-resolver-rules", rules)
  app.commandLine.appendSwitch("no-proxy-server")
  app.commandLine.appendSwitch("force-webrtc-ip-handling-policy", "disable_non_proxied_udp")
}

/**
 * Chromium reads its switches once. While the app runs, a proxy that is not there stands in for the resolver rule: it
 * also stops what request listeners never see, such as connections a page opens ahead. Back on the Internet, each of
 * these settings returns to what it was.
 */
function runningChromium(network: DesktopNetwork.Network) {
  const limited = new Set<WebContents>()
  let proxy = Promise.resolve()

  // WebRTC sends its own datagrams past every listener and proxy.
  const limitWebRTC = (contents: WebContents) => {
    if (contents.isDestroyed()) return
    contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp")

    // A tab with sites keeps this limit on the Internet too; it sets it for itself.
    if (contents.session === session.defaultSession) limited.add(contents)
  }

  return {
    limitWebRTC,
    close() {
      webContents.getAllWebContents().forEach(limitWebRTC)
      proxy = session.defaultSession.setProxy({
        mode: "fixed_servers",
        proxyRules: "http://127.0.0.1:9",
        proxyBypassRules: network.snapshot()?.allowed.join(","),
      })
    },
    open() {
      for (const contents of limited) if (!contents.isDestroyed()) contents.setWebRTCIPHandlingPolicy("default")

      limited.clear()
      // The window starts with the system's proxy settings and nothing else sets them for this session.
      proxy = session.defaultSession.setProxy({ mode: "system" })
    },
    /**
     * Ends the open WebSockets and streams of the app's windows. Electron has no call for that: `closeAllConnections`
     * leaves them delivering (checked on 44.9.1). Chromium starts its network process again by itself, with the proxy
     * and the request listeners of every session; the page stays and its connection to the service comes back.
     */
    async endConnections() {
      await proxy

      // A stream that loses its process gives its page no error, so the page lets go of it first.
      for (const contents of webContents.getAllWebContents())
        if (contents.session === session.defaultSession && !contents.isLoadingMainFrame()) contents.stop()

      const service = app.getAppMetrics().find((process) => process.serviceName === "network.mojom.NetworkService")

      if (service) process.kill(service.pid)
    },
  }
}
