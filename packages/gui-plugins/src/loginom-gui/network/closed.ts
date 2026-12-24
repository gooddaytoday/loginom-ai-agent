import { Definition } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
import { createKeyed, type Context } from "@opencode/plugin/gui"
import { createSignal, onCleanup } from "solid-js"
import { profileDirectory, profileService } from "../profile-service"

/** Whether the app's own service keeps the network closed. It reloads its providers when that changes. */
export function createNetworkClosed(ctx: Context) {
  const [closed, setClosed] = createSignal(false)

  createKeyed(
    () => {
      const server = profileService(ctx)

      return server?.connected ? server : undefined
    },
    (server) => {
      const lifetime = new AbortController()
      onCleanup(() => lifetime.abort())
      let latest = 0

      const read = async () => {
        const attempt = ++latest
        const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(12_000)])
        const directory = await profileDirectory(server, signal)
        const options = { location: directory ? { directory } : undefined, signal }
        const status = await server.client.rpc(Definition).status({}, options).catch(() => undefined)

        if (attempt === latest && status?.network) setClosed(status.network.mode === "closed")
      }

      onCleanup(server.data.on("provider.updated", () => void read()))
      onCleanup(server.data.on("plugin.updated", () => void read()))
      void read()
    },
  )

  return closed
}
