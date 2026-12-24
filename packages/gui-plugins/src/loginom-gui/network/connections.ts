import type { NetworkConnections } from "@loginom-ai-agent/loginom-host/network-connections-rpc"

// The page «Сеть» says one thing: what is connected is what is allowed. These are its words about each connection.

export type Loginom = NonNullable<NetworkConnections["loginom"]>

export type Model = NetworkConnections["models"][number]

/** Whether the contour is on, can be turned on here, or the administrator keeps this computer on the Internet. */
export type Contour = "now" | "possible" | "never"

/** The live connection of the form «Loginom». */
export type Live = { readonly connected: boolean; readonly loading: boolean }

/** OpenCode's free catalog is there without anybody connecting it, so it counts only when there is nothing else. */
export function shownModels(models: readonly Model[]) {
  const connected = models.filter((model) => model.providerID !== "opencode")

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

const outside = (contour: "stays" | "leaves", network: Contour) =>
  contour === "stays" || network === "never" ? undefined : network === "now" ? ("cut" as const) : ("leaves" as const)

export function loginomState(loginom: Loginom | undefined, network: Contour, live: Live) {
  if (!loginom) return "absent"
  const left = outside(loginom.contour, network)

  if (left) return left

  if (!loginom.signedIn) return "signIn"

  return live.connected ? "works" : live.loading ? "checking" : "disconnected"
}

/** Nobody has asked a saved model yet, so it is «Подключена», never «Работает». */
export const modelState = (model: Model, network: Contour) => outside(model.contour, network) ?? "connected"
