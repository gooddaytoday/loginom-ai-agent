import type { NetworkConnections } from "@loginom-ai-agent/loginom-host/network-connections-rpc"

// In the closed network the page «Сеть» lists what is allowed: what is connected and stays within reach.

export type Loginom = NonNullable<NetworkConnections["loginom"]>

export type Model = NetworkConnections["models"][number]

/** The live connection of the form «Loginom». */
export type Live = { readonly connected: boolean; readonly loading: boolean }

/** OpenCode's free catalog is there without anybody connecting it, so it counts only when there is nothing else. */
export function shownModels(models: readonly Model[]) {
  const connected = models.filter((model) => !model.free)

  return connected.length ? connected : models
}

/** What the agent loses when the network closes. It works on with Loginom and at least one model. */
export function closing(connections: NetworkConnections) {
  const { loginom, models } = connections
  const lost = !loginom ? ("absent" as const) : loginom.contour === "leaves" ? ("leaves" as const) : undefined

  return {
    works: !lost && models.some((model) => model.contour === "stays"),
    loginom: lost,
    models: models.filter((model) => model.contour === "leaves"),
  }
}

/** Loginom in the closed network. */
export function loginomState(loginom: Loginom | undefined, live: Live) {
  if (!loginom) return "absent"

  if (loginom.contour === "leaves") return "cut"

  if (!loginom.signedIn) return "signIn"

  return live.connected ? "works" : live.loading ? "checking" : "disconnected"
}
