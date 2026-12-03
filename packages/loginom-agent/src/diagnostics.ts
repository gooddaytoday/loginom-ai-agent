import { join } from "node:path"
import { policyPath, policyStatus } from "@loginom-ai-agent/loginom-host/admin-policy"
import { cliCredentials } from "@loginom-ai-agent/loginom-host/connection/cli-credentials"
import { administratorReport, profileSecrets } from "@loginom-ai-agent/loginom-host/diagnostics-export"
import { DiagnosticsRpc, type DiagnosticsInput, type DiagnosticsStatus } from "@loginom-ai-agent/loginom-host/diagnostics-rpc"
import type { ModelEditor } from "@opencode/plugin/promise/model"
import type { Context } from "@opencode/plugin/promise/plugin"
import type { RpcHandlers } from "@opencode/plugin/promise/rpc"
import { Global } from "@opencode/util/global"
import { connectionSettings } from "./connection-settings"
import { ServiceHost } from "./host"
import { bundled } from "./skills"

export async function diagnostics(
  models: Pick<Context["model"], "default" | "list" | "transform">,
  connection = connectionSettings(),
  context?: Pick<Context, "session" | "location">,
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

  async function modelStatus({ sessionID, model: composerModel }: DiagnosticsInput, signal: AbortSignal) {
    const session = sessionID ? await context?.session.get({ sessionID }, { signal }).catch(() => undefined) : undefined
    const { selected: defaultModel, keys } = configuration
    if (sessionID && (!session || session.location.directory !== context?.location.directory)) {
      return { model: null, keys }
    }
    const saved = session?.model && { providerID: session.model.providerID, modelID: session.model.id }
    const selected = composerModel ?? saved ?? defaultModel
    if (!selected) {
      const fallback = await models.default(undefined, { signal }).catch(() => undefined)
      const model = fallback?.data

      return { keys, model: model ? { id: `${model.providerID}/${model.id}`, available: true } : null }
    }
    const { providerID, modelID } = selected
    const response = await models.list(undefined, { signal }).catch(() => undefined)

    return {
      keys,
      model: {
        id: `${providerID}/${modelID}`,
        available: response?.data?.some((model) => model.providerID === providerID && model.id === modelID) ?? false,
      },
    }
  }

  async function snapshot(input: DiagnosticsInput & { check: boolean }, signal: AbortSignal) {
    const profile = ServiceHost.diagnosticsProfile()
    const [saved, { model, keys }, network] = await Promise.all([
      connection.status(),
      modelStatus(input, signal),
      profile?.liveNetwork?.snapshot(),
    ])
    const policyFile = network?.policy.file ?? policyPath()
    const issue = network?.policy.kind === "invalid" ? network.policy.reason : undefined
    const policy: DiagnosticsStatus["policy"] = issue
      ? { state: "invalid", issue: issue === "format" ? "syntax" : issue === "read" ? "unreadable" : issue === "unsupported" ? "document" : issue }
      : network
        ? { state: network.policy.kind === "valid" ? "present" : "absent" }
        : await policyStatus(policyFile)
    const status = saved.ok && "value" in saved ? saved.value : undefined
    async function loginom() {
      if (saved.ok && "state" in saved) return saved.state
      if (!status?.url || !status.username || status.state === "unconfigured") return "failed"
      if (!input.check) {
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
    const diagnosticsStatus: Omit<DiagnosticsStatus, "help" | "catalog"> = {
      loginom: await loginom(),
      address: status?.url ?? "",
      model,
      policy,
      policyFile,
      network: network?.mode ?? profile?.network ?? null,
    }
    const policyDetails = network?.policy.kind === "invalid"
      ? { file: policyFile, reason: network.policy.reason }
      : network?.policy.kind === "valid"
        ? { file: policyFile }
        : undefined
    return { status: diagnosticsStatus, keys, policyDetails }
  }
  return {
    async status(input, { signal }) {
      const resources = ServiceHost.diagnosticsProfile()?.resources
      const [{ status }, help, { catalog }] = await Promise.all([
        snapshot(input, signal),
        helpAvailable(resources, signal),
        bundled(resources),
      ])
      return { ...status, help, catalog: { bundled: catalog.length > 0, source: "notConnected" } }
    },
    async report(input, { signal }) {
      const { status, keys, policyDetails } = await snapshot({ ...input, check: false }, signal)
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
        policy: status.policy.state,
        policyDetails,
        address: secrets.status === "ok" ? status.address : "",
        model: secrets.status === "ok" ? (status.model?.id ?? null) : null,
        knownSecrets: secrets.secrets,
      })
    },
  } satisfies RpcHandlers<typeof DiagnosticsRpc>
}

async function helpAvailable(resources: string | undefined, signal: AbortSignal) {
  if (!resources) return false
  try {
    const { createKnowledgeClient } = await import("../../loginom-runtime/client/lib/knowledge-client.mjs")
    const client = await createKnowledgeClient({ helpRoot: join(resources, "help"), onPhase: undefined }, signal)
    await client.close()
    return true
  } catch {
    signal.throwIfAborted()
    return false
  }
}
