import { Option, Schema } from "effect"
import { createEffect, createSignal, onCleanup, untrack } from "solid-js"
import type { ServerSDK } from "./client"

const Network = Schema.Struct({
  mode: Schema.Literals(["online", "closed"]),
  /** The addresses a closed network leaves open besides this computer. */
  allowed: Schema.optionalKey(Schema.Array(Schema.String)),
})

const decode = Schema.decodeUnknownOption(Schema.Struct({ network: Network }))

export type ServerNetwork = typeof Network.Type

const readNetwork = (sdk: Pick<ServerSDK, "api">, directory?: string) =>
  sdk.api.rpc
    .call({ rpcID: "loginom.network", method: "status", input: {}, location: directory ? { directory } : undefined })
    .then(({ output }) => Option.getOrUndefined(decode(output))?.network)
    .catch(() => undefined)

/**
 * The network of one server for everything the window shows; `undefined` for a server that does not answer or is not
 * Loginom's. The service reloads its providers when its network changes, so that event is the moment to ask again.
 */
export function createServerNetwork(
  sdk: Pick<ServerSDK, "api" | "connection" | "event">,
  directory: () => Promise<string | undefined>,
) {
  const [network, setNetwork] = createSignal<ServerNetwork>()
  let latest = 0

  const read = async () => {
    const attempt = ++latest
    const next = await directory().then((value) => readNetwork(sdk, value))

    if (attempt === latest && next) setNetwork(next)
  }

  createEffect(() => {
    if (sdk.connection.status() === "connected") void read()
  })
  onCleanup(sdk.event.on("provider.updated", () => void read()))
  // The service refuses its methods until its plugins have loaded.
  onCleanup(sdk.event.on("plugin.updated", () => void (untrack(network) ?? read())))
  onCleanup(() => latest++)

  return network
}

const decodeModels = Schema.decodeUnknownOption(
  Schema.Struct({
    models: Schema.Array(
      Schema.Struct({
        providerID: Schema.String,
        administrator: Schema.Boolean,
        withoutKey: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  }),
)

/** Models the administrator of the computer connected for everybody, by provider; empty where nobody did. */
export const administratorModels = (sdk: Pick<ServerSDK, "api">, directory?: string) =>
  sdk.api.rpc
    .call({
      rpcID: "loginom.network-connections",
      method: "status",
      input: {},
      location: directory ? { directory } : undefined,
    })
    .then(({ output }) => Option.getOrUndefined(decodeModels(output))?.models ?? [])
    .catch(() => [])
    .then((models) => new Map(models.filter((model) => model.administrator).map((model) => [model.providerID, model])))
