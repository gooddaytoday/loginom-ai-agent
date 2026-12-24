import { createEffect } from "solid-js"
import { listsTerminalItems } from "@/runtime/product/terminal-items"
import { ServerConnection, useServers } from "./registry"
import { useGlobal } from "./runtime"

function useAppServer() {
  const global = useGlobal()
  const servers = useServers()

  return () => {
    const conn = servers.visible.find(servers.current) ?? servers.visible[0]

    return conn && global.serverCtx(ServerConnection.key(conn))
  }
}

/** The network of the server this window works with, for settings and menus that belong to no server. */
export function useAppNetwork() {
  const server = useAppServer()

  return () => server()?.network()
}

/** Whether that server lists what needs a terminal, by the same rule as the message field. */
export function useAppTerminal() {
  const server = useAppServer()

  createEffect(() => {
    const current = server()

    if (current?.sdk.connection.status() === "connected")
      void current.data.location.config.sync().catch(() => undefined)
  })

  return () => {
    const current = server()

    return !!current && listsTerminalItems(current.sdk.server.type, current.data.location.config.list())
  }
}
