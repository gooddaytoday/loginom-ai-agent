import { createHash } from "node:crypto"
import { providerPrefix } from "@loginom-ai-agent/loginom-host/model-server-id"
import type { ConfigProvider } from "@opencode/schema/config/provider"
import { Model } from "@opencode/schema/model"

/** The provider of one model server: its address decides, so the administrator's and the employee's entry are one. */
export const modelServerID = (address: string) =>
  `${providerPrefix}${createHash("sha256").update(address).digest("hex")}`

/** The settings of the server at `address`, without a trailing slash. A key never lies here. */
export function modelServerProvider(address: string, models: readonly string[]): ConfigProvider.Info {
  const url = new URL(address)
  return {
    name: `${url.host}${url.pathname === "/" ? "" : url.pathname}`,
    package: "@opencode/ai/providers/openai-compatible",
    settings: { baseURL: address },
    models: Object.fromEntries(models.map((id) => [id, { modelID: Model.ID.make(id), name: id, type: "chat" }])),
  }
}
