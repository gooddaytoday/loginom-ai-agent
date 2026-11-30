import { access, constants } from "node:fs/promises"
import { join } from "node:path"
import { policyPath, policyStatus } from "@loginom-ai-agent/loginom-host/admin-policy"
import { cliCredentials } from "@loginom-ai-agent/loginom-host/connection/cli-credentials"
import { administratorReport, profileSecrets } from "@loginom-ai-agent/loginom-host/diagnostics-export"
import { DiagnosticsRpc, type DiagnosticsStatus } from "@loginom-ai-agent/loginom-host/diagnostics-rpc"
import type { ModelEditor } from "@opencode/plugin/promise/model"
import type { Context } from "@opencode/plugin/promise/plugin"
import type { RpcHandlers } from "@opencode/plugin/promise/rpc"
import { Global } from "@opencode/util/global"
import { connectionSettings } from "./connection-settings"
import { ServiceHost } from "./host"
import { bundled } from "./skills"

export async function diagnostics(
  models: Pick<Context["model"], "list" | "transform">,
  connection = connectionSettings(),
) {
  let configuration: { selected?: ReturnType<ModelEditor["default"]["get"]>; keys: string[] } = { keys: [] }
  await models.transform((editor) => {
    configuration = {
      selected: editor.default.get(),
      keys: editor.provider.list().flatMap(({ provider }) => {
        const key: unknown = provider.settings?.apiKey
        return typeof key === "string" && key.length > 0 ? [key] : []
      }),
    }
  })

  async function modelStatus() {
    const response = await models.list().catch(() => undefined)
    const { selected, keys } = configuration
    if (!selected) return { model: null, keys }
    const { providerID, modelID } = selected
    return {
      keys,
      model: {
        id: `${providerID}/${modelID}`,
        available: response?.data?.some((model) => model.providerID === providerID && model.id === modelID) ?? false,
      },
    }
  }

  async function snapshot(check: boolean, signal: AbortSignal) {
    const profile = ServiceHost.diagnosticsProfile()
    const policyFile = policyPath()
    const [saved, { model, keys }, help, policy, catalog] = await Promise.all([
      connection.status(),
      modelStatus(),
      profile?.resources
        ? access(join(profile.resources, "help", "loginom-help", "data", "README.md"), constants.R_OK).then(
            () => true,
            () => false,
          )
        : false,
      policyStatus(policyFile),
      bundled(profile?.resources),
    ])
    const status = saved.ok && "value" in saved ? saved.value : undefined
    async function loginom() {
      if (saved.ok && "state" in saved) return saved.state
      if (!status?.url || !status.username || status.state === "unconfigured") return "failed"
      if (!check) {
        if (status.failed || status.browser?.state === "failed") return "failed"
        return status.browser?.state === "verified" ? "ready" : "unchecked"
      }
      const result = await connection.check(
        {
          revision: status.revision,
          url: status.url,
          username: status.username,
          password: { operation: status.hasPassword ? "preserve" : "empty" },
        },
        { signal },
      )
      return result.ok ? "ready" : "failed"
    }
    const diagnosticsStatus: DiagnosticsStatus = {
      loginom: await loginom(),
      address: status?.url ?? "",
      model,
      help,
      catalog: { bundled: catalog.length > 0, source: "notConnected" },
      policy,
      policyFile,
      network: profile?.network ?? null,
    }
    return { status: diagnosticsStatus, keys }
  }
  return {
    status: async ({ check }, { signal }) => (await snapshot(check, signal)).status,
    async report(_input, { signal }) {
      const { status, keys } = await snapshot(false, signal)
      const profile = ServiceHost.diagnosticsProfile()
      const secrets = await profileSecrets({
        loginom: profile?.root,
        data: Global.Path.data,
        extra: keys,
        codec: profile?.resources
          ? cliCredentials(process.platform, { root: profile.root, resources: profile.resources })
          : undefined,
      })
      return administratorReport({
        ...status,
        address: secrets.status === "ok" ? status.address : "",
        model: secrets.status === "ok" ? (status.model?.id ?? null) : null,
        knownSecrets: secrets.secrets,
      })
    },
  } satisfies RpcHandlers<typeof DiagnosticsRpc>
}
