import type { PluginInfo } from "@opencode/client/promise"
import { expect, type Page } from "@playwright/test"
import { Schema } from "effect"
import { Port, type Mode, type Status } from "../../../loginom-host/src/network-settings-rpc"
import type { Status as ConnectionStatus } from "../../../loginom-host/src/settings-rpc"
import { serviceProxyStatus } from "../../../loginom-host/src/system-proxy/service-status"
import { NO_PROVIDER } from "./app"
import type { MockServerConfig } from "./mock-server"
import { mockWorkspace } from "./workspace"

export const loginomAddress = "https://loginom.example/app/"

export const loginomDiagnosticKey = "synthetic-knowledge-key"

export const loginomProductPlugin = {
  id: "loginom.product",
  source: { type: "builtin" },
  state: { status: "active" },
  features: { server: true },
} satisfies PluginInfo

export async function openLoginomSettings(page: Page, onRpc: MockServerConfig["onRpc"]) {
  await mockWorkspace(page, {
    directory: "/test/loginom",
    name: "Loginom demo",
    provider: NO_PROVIDER,
    plugins: [loginomProductPlugin],
    onRpc,
  })
  await page.goto("/settings?tab=loginom")

  return page.getByRole("tabpanel", { name: "Loginom", exact: true }).locator("form")
}

export function loginomSettingsFixture(issue?: "knowledgeAuthFailed" | "loginUnavailable" | "credentialsRejected") {
  const checks: unknown[] = []
  const saves: unknown[] = []

  const status: ConnectionStatus = {
    revision: 7,
    generation: 4,
    url: loginomAddress,
    username: "analyst",
    folder: "/analyst",
    hasPassword: true,
    state: "ready",
    failed: false,
    recoveryPending: false,
  }

  const onRpc: MockServerConfig["onRpc"] = ({ rpcID, method, body }) => {
    if (rpcID !== "loginom.connection") return

    switch (method) {
      case "status":
        return { output: { ok: true, value: status } }
      case "probe":
        return { output: { reachable: true } }
      case "check":
        checks.push(body)

        return {
          output: issue
            ? { ok: false, issue, message: `Fixture diagnostic: ${loginomDiagnosticKey}` }
            : { ok: true, value: { validationId: "fixture-validation", expiresAt: Date.now() + 60_000 } },
        }
      case "save":
        saves.push(body)

        return { output: { ok: true, value: { ...status, generation: 5, revision: 8, hasPassword: false } } }
    }
  }

  return { onRpc, checks, saves, status }
}

const PortRequest = Schema.Struct({ input: Schema.Struct({ port: Port }) })

const proxyEnvironments = {
  explicit: { HTTPS_PROXY: "http://sample-user:sample-pass@proxy.example:8080" },
  system: { HTTPS_PROXY: "http://proxy.example:8080", LOGINOM_AI_AGENT_RUNTIME_PROXY_SOURCE: "windows" },
  direct: {},
  bypassed: { HTTP_PROXY: "http://sample-user:sample-pass@proxy.example:8080", NO_PROXY: "*" },
}

export async function openNetworkSettings(
  page: Page,
  input: {
    proxy: keyof typeof proxyEnvironments
    fallback?: boolean
    web?: boolean
    stallSave?: Promise<void>
    network?: Status["network"]
  },
) {
  const directory = "/repo"

  let network = input.network
  let port: NonNullable<Status["port"]> = {
    current: 28288,
    saved: input.fallback ? 28289 : 28288,
    maximum: 32767,
    editable: true,
  }

  if (input.fallback) port = { ...port, fallback: port.saved }

  const workspace = await mockWorkspace(page, {
    name: "Локальный проект",
    directory,
    project: { id: "proj_network" },
    provider: NO_PROVIDER,
    sessions: [],
    seed: { locale: "ru" },
    async onRpc(request) {
      if (request.rpcID !== "loginom.network") return
      expect(request.directory).toBe(directory)

      if (request.method === "status") {
        return {
          output: {
            proxy: serviceProxyStatus(proxyEnvironments[input.proxy]),
            port,
            ...(network && { network }),
          } satisfies Status,
        }
      }

      if (request.method === "saveMode" && network) {
        if (network.locked) throw Error("The locked control should not send a save request")
        const modes: readonly Mode[] = ["online", "intranet", "device"]
        const input = Schema.decodeUnknownSync(Schema.Struct({ input: Schema.Struct({ mode: Schema.Literals(modes) }) }))(
          request.body,
        ).input
        network = { ...network, mode: input.mode, preference: input.mode }
        return { output: "saved" }
      }

      if (request.method !== "savePort" || !Schema.is(PortRequest)(request.body)) return

      const saved = request.body.input.port

      if (saved === 28289) return { output: "occupied" }
      port = { ...port, saved }

      if (input.stallSave) await input.stallSave

      return { output: "saved" }
    },
  })

  await page.goto(
    input.web ? "/settings" : `/e2e/utils/settings-network.html?${new URLSearchParams({ server: workspace.server })}`,
  )

  return page.getByTestId("settings-screen")
}
