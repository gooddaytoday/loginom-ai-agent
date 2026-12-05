import { expect, mock } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer } from "node:net"
import { MessageChannel } from "node:worker_threads"
import { NodeServices } from "@effect/platform-node"
import { DesktopProxyTimeout, desktopServiceProxy, probeProxyUrl, serviceProxyStatus } from "@loginom-ai-agent/loginom-host/system-proxy"
import type { EnsureOptions, StopOptions } from "@opencode/client/service"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import { MachinePolicy } from "@loginom-ai-agent/product/policy"
import { builtins } from "@opencode/gui-plugins/main"
import { systemProxyPreference } from "@opencode/gui-plugins/updater/proxy-preference"
import { Scope } from "@opencode/plugin/gui/host"
import { Cause, Effect, Layer, ManagedRuntime } from "effect"
import { RpcServer } from "effect/rpc"
import { PluginRpcs } from "../src/shared/ipc-rpc/plugins"
import { call, sender, serverPort, success } from "../src/main/ipc-test-wire"
import { IpcPortHandoff, IpcServerProtocolLive } from "../src/main/ipc-transport"
import { createDriver } from "../src/main/lifecycle/machine"
import { Shutdown } from "../src/main/lifecycle/shutdown"
import { BackgroundServiceMachine } from "../src/main/service/background-service-machine"
import { openDatabase } from "../src/main/storage/database"
import { SETTINGS_STORE } from "../src/main/storage/keys"
import { createStateStore } from "../src/main/storage/state"

const profile = mkdtempSync(join(tmpdir(), "desktop-proxy-"))

const contents = Object.assign(sender(1), { getURL: () => "oc://renderer/index.html" })

const electron = {
  app: { isPackaged: false, getVersion: () => "0.0.0", getPath: () => profile, on() {} },
  BrowserWindow: { fromWebContents: () => ({ id: 1, isDestroyed: () => false, webContents: contents }) },
  Menu: {},
  screen: {},
  shell: {},
  crashReporter: {},
  netLog: {},
  dialog: {},
  nativeImage: {},
  nativeTheme: {},
  protocol: {},
  net: {},
  ImageView: {},
  ipcMain: { on() {} },
  session: {
    fromPartition: () => ({
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
      on() {},
      off() {},
    }),
  },
  WebContentsView: {},
  clipboard: {},
  webContents: {},
  safeStorage: {},
}

mock.module("electron", () => ({ ...electron, default: electron }))

const { startSystemProxy, desktopProxyPreference, withSystemProxy } = await import("../src/main/loginom/system-proxy")

const { createHost } = await import("../src/main/plugin/host")

const { createStorage } = await import("../src/main/plugin/storage")

const { Plugins } = await import("../src/main/plugin")

const { pluginHandlers } = await import("../src/main/ipc-handlers/plugins")

const { getStore } = await import("../src/main/storage/store")

const scenario = process.argv[2]

const restart = scenario === "failed update handoff"

const windowsRetry = scenario === "Windows timeout and retry"

const recovery = [
  { scenario: "Windows service recovery", route: { source: "unavailable", hosts: [] }, next: "proxy" },
  { scenario: "Windows service reuse", route: { source: "windows", hosts: ["proxy.invalid:8080"] }, next: "reuse" },
  {
    scenario: "Windows service changes proxy",
    route: { source: "windows", hosts: ["old-proxy.invalid:3128"] },
    next: "proxy",
  },
  {
    scenario: "Windows service switches to direct",
    route: { source: "windows", hosts: ["old-proxy.invalid:3128"] },
    next: "direct",
    direct: true,
  },
  { scenario: "Windows direct service reuse", route: { source: "none", hosts: [] }, next: "reuse", direct: true },
  {
    scenario: "Windows service adds a proxy exception",
    route: { source: "windows", hosts: ["proxy.invalid:8080"] },
    next: "proxy",
    bypass: "excluded.example",
  },
  {
    scenario: "Windows service removes a proxy exception",
    route: { source: "windows", hosts: ["proxy.invalid:8080"] },
    next: "proxy",
    previousBypass: "excluded.example",
  },
  {
    scenario: "Windows service keeps equivalent proxy exceptions",
    route: { source: "windows", hosts: ["proxy.invalid:8080"] },
    next: "reuse",
    bypass: "excluded.example;another.example",
    previousBypass: "another.example,excluded.example,excluded.example",
  },
  {
    scenario: "Windows service reports an older proxy status",
    route: { source: "windows", hosts: ["proxy.invalid:8080"] },
    next: "proxy",
    legacy: true,
  },
  {
    scenario: "Windows service proxy status loads",
    route: { source: "windows", hosts: ["proxy.invalid:8080"] },
    next: "reuse",
    unavailable: "first",
  },
  {
    scenario: "Windows service proxy status stays unavailable",
    route: { source: "windows", hosts: ["proxy.invalid:8080"] },
    next: "error",
    unavailable: "always",
  },
].find((item) => item.scenario === scenario)

const windowsTimeout = windowsRetry || recovery !== undefined

const legacyOff = scenario === "legacy off"

const inheritedBypass = "inherited.example"

const windows = {
  autoDetect: false,
  autoConfigUrl: "",
  proxy: recovery?.direct ? "" : scenario === "socks-only" ? "socks=proxy.invalid:1080" : "proxy.invalid:8080",
  bypass: recovery?.bypass ?? "",
}

const database = openDatabase(":memory:")

const state = createStateStore(database.db)

const shutdownRuntime = ManagedRuntime.make(Shutdown.layer)

const shutdown = await shutdownRuntime.runPromise(Shutdown.Service)

const lifecycle = createDriver({
  confirmExit: async () => true,
  stop: () => shutdownRuntime.runPromise(shutdown.stop),
  resume: () => shutdownRuntime.runPromise(shutdown.resume),
  exit: () => undefined,
})

const attempts: AbortSignal[] = []

const awaitingDetection = Promise.withResolvers<void>()

const launches: Array<Readonly<Record<string, string>>> = []

const cold = scenario.startsWith("cold ")
const inherited = scenario.includes("inherited") ? { HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "*" } : {}
const direct = scenario.endsWith("direct")
const traffic = { tcp: 0, connect: 0, pac: 0 }
const observer = createServer((socket) => {
  traffic.tcp++

  socket.once("data", (chunk) => {
    const request = chunk.toString()

    if (request.startsWith("CONNECT ")) traffic.connect++
    if (request.startsWith("GET /proxy.pac ")) traffic.pac++

    socket.end("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
  })
})
const proxyAddress = cold
  ? await new Promise<string>((resolve, reject) => {
      observer.once("error", reject)
      observer.listen(0, "127.0.0.1", () => {
        const address = observer.address()
        if (!address || typeof address === "string") return reject(new Error("Proxy observer is not listening"))
        resolve(`127.0.0.1:${address.port}`)
      })
    })
  : undefined
const policy = MachinePolicy.parse(
  scenario.includes("broken") ? "{" : JSON.stringify({
    network: scenario.split(" ")[1],
    allowedDestinations: ["https://model.example.invalid/"],
  }),
  join(profile, "policy.json"),
)
const network = cold ? await NetworkMode.readService(profile, "service-desktop.json", policy) : "online"

try {
  getStore(SETTINGS_STORE).set("systemProxyEnabled", !legacyOff)
  const preference = desktopProxyPreference(state)
  const updaterPreference = systemProxyPreference(createStorage(state, getStore, "updater", true))
  expect(updaterPreference.value).toBe(!legacyOff)

  await shutdownRuntime.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const proxy = yield* startSystemProxy(
          lifecycle.state,
          preference,
          { mode: network, policy },
          (options) => {
            const { enabled, signal, urls } = options
            if (signal) attempts.push(signal)

            if (proxyAddress) {
              if (network === "intranet") expect(urls).toEqual(["https://model.example.invalid"])
              const chromium = direct
                ? async () => "DIRECT"
                : scenario.endsWith("pac")
                ? async () => {
                    const pac = await fetch(`http://${proxyAddress}/proxy.pac`)
                    await pac.text()
                    return `PROXY ${proxyAddress}`
                  }
                : undefined
              return desktopServiceProxy({
                ...options,
                platform: "win32",
                environment: inherited,
                windows: { ...windows, proxy: chromium ? "" : proxyAddress },
                chromium,
                urls: network === "intranet" ? urls : ["https://model.example.invalid/"],
                probe: (url, abort) => probeProxyUrl(url, 1000, abort),
              })
            }

            if (scenario === "failed")
              return desktopServiceProxy({ enabled, signal, environment: {}, read: () => Promise.reject(new Error()) })

            if (scenario === "timeout" || ((restart || windowsTimeout) && attempts.length === 1))
              return desktopServiceProxy(
                {
                  platform: windowsTimeout ? "win32" : "linux",
                  enabled,
                  signal,
                  environment: {},
                  read: () => {
                    awaitingDetection.resolve()

                    return new Promise(() => undefined)
                  },
                },
                scenario === "timeout" || windowsTimeout ? 10 : 10_000,
              )

            return desktopServiceProxy({
              platform: "win32",
              enabled,
              signal,
              environment: recovery ? { no_proxy: inheritedBypass } : {},
              windows,
              probe: async () => (scenario === "unreachable" ? "closed" : "other"),
            })
          },
        )

        if (cold) {
          const env = yield* proxy.environment(inherited)
          const permitted = network !== "device"
          const pac = permitted && scenario.endsWith("pac") ? 1 : 0
          const connect = permitted && !direct ? 1 : 0
          const source = direct ? "none" : pac ? "chromium" : permitted ? "windows" : "disabled"
          console.log(JSON.stringify({ scenario, ...traffic }))
          expect(traffic).toEqual({ tcp: pac + connect, connect, pac })
          expect(env.LOGINOM_AI_AGENT_RUNTIME_PROXY_SOURCE).toBe(source)
          expect(env.HTTPS_PROXY).toBe(connect ? `http://${proxyAddress}` : "")
          expect(env.NO_PROXY?.split(",")).not.toContain("*")
          expect(env.NO_PROXY?.split(",")).toContain("localhost")
          return
        }

        if (recovery) {
          Object.defineProperty(process, "platform", { value: "win32" })
          process.env.XDG_STATE_HOME = profile

          for (const key of Object.keys(process.env)) {
            if (/^(all|http|https|no)_proxy$/i.test(key)) delete process.env[key]
          }

          process.env.no_proxy = inheritedBypass

          const auth = { type: "basic" as const, username: "test", password: "fixture" }

          const statusPath = "/api/rpc/loginom.network/status"

          const previousProxy = recovery.route.hosts[0]

          const previousStatus = serviceProxyStatus({
            LOGINOM_AI_AGENT_RUNTIME_PROXY_SOURCE: recovery.route.source,
            HTTP_PROXY: previousProxy && `http://${previousProxy}`,
            HTTPS_PROXY: previousProxy && `http://${previousProxy}`,
            NO_PROXY: ["localhost", "127.0.0.1", "::1", "[::1]", inheritedBypass, recovery.previousBypass]
              .filter(Boolean)
              .join(","),
          })

          const requests: string[] = []

          using incumbent = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch: (request) => {
              const pathname = new URL(request.url).pathname
              requests.push(pathname)

              if (pathname !== statusPath) return new Response(null, { status: 404 })

              if (recovery.unavailable === "always" || (recovery.unavailable === "first" && requests.length === 1))
                return new Response('{"_tag":"RpcError","type":"rpc.unavailable","message":"RPC is unavailable"}', {
                  status: 400,
                  headers: { "content-type": "application/json" },
                })

              return Response.json({ output: { proxy: recovery.legacy ? recovery.route : previousStatus } })
            },
          })

          const previous = { url: incumbent.url.origin, auth }
          const replacement = { url: "http://127.0.0.1:2", auth }
          let stops = 0

          mock.module("../src/main/service/sidecar-probe", () => ({ takeSidecarProbe: async () => previous }))
          mock.module("@opencode/client/service", () => ({
            Service: {
              stop: async (options: StopOptions) => {
                expect(options.pty).toBe("handoff")
                stops++
              },
              ensure: async (options: EnsureOptions) => {
                if (stops === 0) return previous
                options.onStart?.("missing")
                launches.push(options.env ?? {})

                return replacement
              },
            },
            headers: () => undefined,
          }))
          const { BackgroundService } = yield* Effect.promise(() => import("../src/main/service/background-service"))
          const { DesktopInitialization } = yield* Effect.promise(() => import("../src/main/lifecycle/desktop-initialization"))
          const { DesktopCli } = yield* Effect.promise(() => import("../src/main/service/desktop-cli"))
          const { SidecarCredentials } = yield* Effect.promise(() => import("../src/main/service/sidecar-credentials"))

          const layer = BackgroundService.layer.pipe(
            Layer.provide(Layer.succeed(DesktopInitialization.Service)({ version: "fixture", systemProxy: proxy })),
            Layer.provide(Layer.succeed(DesktopCli.Service)({
              install: Effect.succeed("fixture"),
              resolve: Effect.succeed({ version: "fixture", command: [] }),
            })),
            Layer.provide(NodeServices.layer),
          )

          yield* Effect.gen(function* () {
            const service = yield* BackgroundService.Service
            const first = yield* service.connection.pipe(Effect.catchDefect(Effect.succeed))
            expect(first).toBeInstanceOf(DesktopProxyTimeout)
            expect(proxy.setting()).toEqual({ enabled: true, status: "timeout" })
            expect(SidecarCredentials.get()).toBeUndefined()
            expect(stops).toBe(0)
            expect(requests).toEqual([])
            expect(launches).toEqual([])

            if (recovery.next === "error") {
              const next = yield* service.connection.pipe(Effect.catchDefect(Effect.succeed))
              expect(next).toBeInstanceOf(Error)
              expect(SidecarCredentials.get()).toBeUndefined()
              expect(stops).toBe(0)
              expect(launches).toEqual([])
              expect(requests.length).toBeGreaterThan(1)

              return
            }

            const endpoint = recovery.next === "reuse" ? previous : replacement
            expect(yield* service.connection).toMatchObject({ url: endpoint.url })
            expect(SidecarCredentials.get()).toMatchObject({ url: endpoint.url })
            expect(requests).toEqual(recovery.unavailable === "first" ? [statusPath, statusPath] : [statusPath])
            expect(stops).toBe(recovery.next === "reuse" ? 0 : 1)
            expect(launches).toHaveLength(stops)

            if (recovery.next === "proxy") expect(launches[0]?.HTTPS_PROXY).toBe("http://proxy.invalid:8080")

            if (recovery.next === "proxy" && (recovery.bypass || recovery.previousBypass)) {
              const exclusions = launches[0]?.NO_PROXY?.split(",")
              expect(exclusions?.includes("excluded.example")).toBe(Boolean(recovery.bypass))
            }

            if (recovery.next === "direct") {
              expect(launches[0]?.HTTPS_PROXY).toBeUndefined()
              expect(launches[0]?.LOGINOM_AI_AGENT_RUNTIME_PROXY_SOURCE).toBe("none")
            }
          }).pipe(Effect.provide(layer))

          return
        }

        if (restart || windowsRetry) {
          const enteringEnsure = Promise.withResolvers<void>()

          const machine = yield* BackgroundServiceMachine.make({
            probe: Effect.succeed(undefined),
            ensure: () =>
              Effect.sync(enteringEnsure.resolve).pipe(
                Effect.andThen(proxy.environment({})),
                Effect.map((env) => {
                  launches.push(env)

                  return { url: "http://127.0.0.1:1", password: null }
                }),
              ),
            stop: Effect.void,
            publish: () => undefined,
          })

          yield* Effect.promise(() => Promise.all([enteringEnsure.promise, awaitingDetection.promise]))
          if (windowsRetry) {
            const first = yield* Effect.exit(machine.connection)
            expect(first).toMatchObject({ _tag: "Failure" })
            if (first._tag === "Failure")
              expect(Cause.squash(first.cause)).toMatchObject({ message: "Detecting the system proxy timed out." })
            expect(proxy.setting()).toEqual({ enabled: true, status: "timeout" })
            expect(launches).toEqual([])
          } else {
            const keep = Scope.make("updater", { timeout: 1_000, log: () => undefined })
            const failure = new Error("fixture handoff failed")
            yield* Effect.promise(async () => {
              await expect(
                lifecycle.restart(keep, () => {
                  expect(attempts[0]?.aborted).toBe(true)
                  expect(launches).toEqual([])
                  throw failure
                }),
              ).rejects.toBe(failure)
            })
          }
          yield* machine.connection
          expect(attempts).toHaveLength(2)
          expect(launches).toEqual([expect.objectContaining({ HTTPS_PROXY: "http://proxy.invalid:8080" })])
          expect(proxy.setting()).toEqual({ enabled: true, status: "none" })

          return
        }

        const env = yield* proxy.environment({ SENTINEL: "inherited" })
        expect(env.SENTINEL).toBe("inherited")
        expect(env.HTTPS_PROXY).toBe(scenario === "unreachable" ? "http://proxy.invalid:8080" : undefined)
        expect(env.NO_PROXY?.split(",")).toContain("localhost")
        expect(yield* proxy.environment({ SENTINEL: "inherited" })).toEqual(env)
        expect(attempts).toHaveLength(1)

        const host = createHost({
          db: database.db,
          state,
          builtins: withSystemProxy(
            builtins.filter((entry) => entry.id === "loginom-gui"),
            proxy,
          ),
          cli: async () => ({ version: "0.0.0", command: [], development: true }),
          subscriptions: new Map(),
          servers: new Map(),
          appState: lifecycle.state,
          restart: lifecycle.restart,
          log: () => undefined,
          write: () => undefined,
        })

        yield* Effect.promise(host.start)

        const plugins = Layer.succeed(Plugins.Service)({
          host: async () => host,
          loaded: () => host,
          start: Effect.void,
          subscribe: (ipc, window) => host.snapshot(ipc, window),
          configure: () => undefined,
        })

        const runtime = ManagedRuntime.make(
          RpcServer.layer(PluginRpcs).pipe(
            Layer.provide(pluginHandlers),
            Layer.provideMerge(IpcServerProtocolLive),
            Layer.provide(plugins),
          ),
        )

        const channel = new MessageChannel()
        yield* Effect.promise(async () => {
          try {
            const handoff = await runtime.runPromise(IpcPortHandoff)
            handoff.bind(contents, serverPort(channel.port1))
            const ipc = "loginom-gui.system-proxy"
            expect((await call(channel.port2, 1, "PluginCall", { ipc, method: "get" })).exit).toEqual(
              success({ enabled: !legacyOff, status: legacyOff ? "none" : scenario }),
            )
            expect((await call(channel.port2, 2, "PluginCall", { ipc, method: "set", input: "false" })).exit._tag).toBe(
              "Failure",
            )
            expect(updaterPreference.value).toBe(!legacyOff)
            expect(
              (await call(channel.port2, 3, "PluginCall", { ipc, method: "set", input: legacyOff })).exit._tag,
            ).toBe("Success")
            expect(updaterPreference.value).toBe(legacyOff)
            expect((await call(channel.port2, 4, "PluginCall", { ipc, method: "get" })).exit).toEqual(
              success({ enabled: legacyOff, status: "none" }),
            )
          } finally {
            channel.port2.close()
            await runtime.dispose()
            await host.stop()
          }
        })
      }),
    ),
  )
} finally {
  if (observer.listening)
    await new Promise<void>((resolve, reject) => observer.close((error) => (error ? reject(error) : resolve())))
  await shutdownRuntime.dispose()
  state.close()
  database.close()
  rmSync(profile, { recursive: true, force: true })
}
