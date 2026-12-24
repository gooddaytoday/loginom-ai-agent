import { ServerConnection, useServers } from "./registry"
import { useGlobal } from "./runtime"

/** The network of the server this window works with, for settings and menus that belong to no server. */
export function useAppNetwork() {
  const global = useGlobal()
  const servers = useServers()

  return () => {
    const conn = servers.visible.find(servers.current) ?? servers.visible[0]

    return conn && global.serverCtx(ServerConnection.key(conn))?.network()
  }
}
