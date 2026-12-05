import { expect, mock } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MessageChannel } from "node:worker_threads"
import { NodeServices } from "@effect/platform-node"
import { DesktopProxyTimeout, desktopServiceProxy } from "@loginom-ai-agent/loginom-host/system-proxy"
import type { EnsureOptions, StopOptions } from "@opencode/client/service"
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

const reuseRoutedService = scenario === "Windows service reuse"

const windowsRecovery = scenario === "Windows service recovery" || reuseRoutedService

const windowsTimeout = windowsRetry || windowsRecovery

const legacyOff = scenario === "legacy off"

const windows = {
  autoDetect: false,
  autoConfigUrl: "",
  proxy: scenario === "socks-only" ? "socks=proxy.invalid:1080" : "proxy.invalid:8080",
  bypass: "",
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

try {
  getStore(SETTINGS_STORE).set("systemProxyEnabled", !legacyOff)
  const preference = desktopProxyPreference(state)
  const updaterPreference = systemProxyPreference(createStorage(state, getStore, "updater", true))
  expect(updaterPreference.value).toBe(!legacyOff)

  await shutdownRuntime.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const proxy = yield* startSystemProxy(lifecycle.state, preference, (enabled: boolean, signal: AbortSignal) => {
          attempts.push(signal)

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
            environment: {},
            windows,
            probe: async () => (scenario === "unreachable" ? "closed" : "other"),
          })
        })

        if (windowsRecovery) {
          Object.defineProperty(process, "platform", { value: "win32" })
          process.env.XDG_STATE_HOME = profile
          const auth = { type: "basic" as const, username: "test", password: "fixture" }

          const route = reuseRoutedService
            ? { source: "windows", hosts: ["proxy.invalid:8080"] }
            : { source: "unavailable", hosts: [] }

          const requests: string[] = []

          using incumbent = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch: (request) => {
              const pathname = new URL(request.url).pathname
              requests.push(pathname)

              if (pathname !== "/api/rpc/loginom.network/status") return new Response(null, { status: 404 })

              return Response.json({ output: { proxy: route } })
            },
          })

          const previous = { url: incumbent.url.origin, auth }
          const replacement = { url: "http://127.0.0.1:2", auth }
          let running = true

          mock.module("../src/main/service/sidecar-probe", () => ({ takeSidecarProbe: async () => previous }))
          mock.module("@opencode/client/service", () => ({
            Service: {
              stop: async (options: StopOptions) => {
                expect(options.pty).toBe("handoff")
                running = false
              },
              ensure: async (options: EnsureOptions) => {
                if (running) return previous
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
            expect(running).toBe(true)
            expect(requests).toEqual([])
            expect(launches).toEqual([])

            const endpoint = reuseRoutedService ? previous : replacement
            expect(yield* service.connection).toMatchObject({ url: endpoint.url })
            expect(SidecarCredentials.get()).toMatchObject({ url: endpoint.url })
            expect(requests).toEqual(["/api/rpc/loginom.network/status"])
            expect(launches).toEqual(
              reuseRoutedService ? [] : [expect.objectContaining({ HTTPS_PROXY: "http://proxy.invalid:8080" })],
            )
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
          builtins: withSystemProxy(builtins.filter((entry) => entry.id === "loginom-gui"), proxy),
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
  await shutdownRuntime.dispose()
  state.close()
  database.close()
  rmSync(profile, { recursive: true, force: true })
}
