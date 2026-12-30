import type { PluginInfo } from "@opencode/client/promise"
import { expect, type Page } from "@playwright/test"
import { Schema, type Types } from "effect"
import type { NetworkConnections } from "../../../loginom-host/src/network-connections-rpc"
import { Mode, Port, type Network, type Status } from "../../../loginom-host/src/network-settings-rpc"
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

export function loginomSettingsFixture(
  issue?: "knowledgeAuthFailed" | "loginUnavailable" | "credentialsRejected" | "addressNotAllowed",
) {
  const checks: unknown[] = []
  const saves: unknown[] = []

  const status: Types.Mutable<ConnectionStatus> = {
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

const ModeRequest = Schema.Struct({ input: Schema.Struct({ mode: Mode }) })

const proxyEnvironments = {
  explicit: { HTTPS_PROXY: "http://sample-user:sample-pass@proxy.example:8080" },
  system: { HTTPS_PROXY: "http://proxy.example:8080", LOGINOM_AI_AGENT_RUNTIME_PROXY_SOURCE: "windows" },
  direct: {},
  bypassed: { HTTP_PROXY: "http://sample-user:sample-pass@proxy.example:8080", NO_PROXY: "*" },
}

/** The service's answer about what the agent works with: the page «Сеть» and the connection forms read the same one. */
export function connectionsReply(connections: NetworkConnections | (() => NetworkConnections) | undefined) {
  // A service that does not know the method refuses it.
  if (!connections) return { unavailable: "rpc" as const }

  return { output: typeof connections === "function" ? connections() : connections }
}

const AddressRequest = Schema.Struct({ input: Schema.Struct({ address: Schema.String }) })

export async function openNetworkSettings(
  page: Page,
  input: {
    proxy: keyof typeof proxyEnvironments
    fallback?: boolean
    web?: boolean
    stallSave?: Promise<void>
    network?: Network
    /** What Desktop's writer of the administrator's file answers; without it this is a window that has none. */
    lock?: "done" | "cancelled" | "failed" | "manual" | "waiting"
    onStatus?: (network: Network | undefined) => Network | undefined
    locale?: "ru" | "en"
    activeSession?: boolean
    /** Status reads the service refuses first, as it does while the folder loads. */
    loading?: number
    /** What the agent works with; with it, Loginom itself answers as signed in. */
    connections?: NetworkConnections | (() => NetworkConnections)
    /** The names a model server answers with; every question is recorded in `discovered`. */
    discover?: (address: string) => readonly string[]
    discovered?: string[]
  },
) {
  const directory = "/repo"
  let loading = input.loading ?? 0

  let port: NonNullable<Status["port"]> = {
    current: 28288,
    saved: input.fallback ? 28289 : 28288,
    maximum: 32767,
    editable: true,
  }

  let network = input.network
  const startedClosed = network?.mode === "closed"
  const loginom = loginomSettingsFixture()

  if (input.fallback) port = { ...port, fallback: port.saved }

  const workspace = await mockWorkspace(page, {
    name: "Локальный проект",
    directory,
    project: { id: "proj_network" },
    provider: NO_PROVIDER,
    sessions: [],
    sessionStatus: input.activeSession ? { ses_running: { type: "running" } } : {},
    seed: { locale: input.locale ?? "ru" },
    ...(input.connections && { plugins: [loginomProductPlugin] }),
    async onRpc(request) {
      if (request.rpcID === "loginom.connection") return input.connections && loginom.onRpc?.(request)

      if (request.rpcID === "loginom.network-connections") return connectionsReply(input.connections)

      if (request.rpcID === "loginom.model-server" && request.method === "discover" && Schema.is(AddressRequest)(request.body)) {
        const { address } = request.body.input
        input.discovered?.push(address)
        const value = input.discover?.(address) ?? []

        return { output: value.length ? { ok: true, value } : { ok: false, issue: "modelServerDiscoveryFailed" } }
      }

      if (request.rpcID !== "loginom.network") return
      expect(request.directory).toBe(directory)

      if (request.method === "status") {
        if (loading-- > 0) return { unavailable: "rpc" }
        network = input.onStatus?.(network) ?? network

        return {
          output: {
            proxy: serviceProxyStatus(proxyEnvironments[input.proxy]),
            port,
            ...(network && { network }),
          } satisfies Status,
        }
      }

      if (request.method === "saveMode" && network && Schema.is(ModeRequest)(request.body)) {
        const saved = request.body.input.mode
        // As the service does: the contour closes at once, and only one that was there at the start needs a restart.
        network = { ...network, saved, mode: startedClosed ? "closed" : saved }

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
    input.web ? "/settings" : `/e2e/utils/settings-network.html?${new URLSearchParams({ server: workspace.server, ...(input.lock && { lock: input.lock }) })}`,
  )

  return page.getByTestId("settings-screen")
}
