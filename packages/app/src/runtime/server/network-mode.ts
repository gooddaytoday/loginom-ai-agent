import { Option, Schema } from "effect"
import type { ServerSDK } from "./client"

const decode = Schema.decodeUnknownOption(
  Schema.Struct({ network: Schema.Struct({ mode: Schema.Literals(["online", "closed"]) }) }),
)

/** Loginom's network mode; `undefined` for a server that does not answer or is not Loginom's. */
export const networkMode = (sdk: Pick<ServerSDK, "api">, directory?: string) =>
  sdk.api.rpc
    .call({ rpcID: "loginom.network", method: "status", input: {}, location: directory ? { directory } : undefined })
    .then(({ output }) => Option.getOrUndefined(decode(output))?.network.mode)
    .catch(() => undefined)
