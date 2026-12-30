export * as ServerProcess from "./server-process"

import { NodeServices } from "@effect/platform-node"
import { withBundledRipgrep } from "@loginom-ai-agent/loginom-host/bundled-ripgrep"
import { serviceProxyStatus } from "@loginom-ai-agent/loginom-host/system-proxy"
import { Service } from "@opencode/client/effect/service"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { LOGINOM_AI_AGENT_ARTIFACT, LOGINOM_AI_AGENT_CHANNEL, LOGINOM_AI_AGENT_VERSION } from "./version"
import { AppProcess } from "@opencode/util/process"
import { randomBytes, randomUUID } from "node:crypto"
import { Effect, Option, Redacted, Schema } from "effect"
import { PersistentPty } from "@opencode/schema/persistent-pty"
import { HttpServer } from "effect/http"
import { NetAddress } from "effect/net"
import { Env } from "./env"
import { networkSettings } from "./services/network-settings"
import { PortOwner } from "./services/port-owner"
import { ServiceConfig } from "./services/service-config"
import { RetainedImage } from "./services/retained-image"
import { ServiceRegistration } from "./services/service-registration"
import { RemoteTunnel } from "./services/remote-tunnel"
import { WebUi } from "./services/web-ui"
import { databasePath } from "./database-path"
import { announceMigrationWait } from "./migration-wait"
import { CliProfile } from "./profile"
import { CliResources } from "./resources"
import { NetworkGate } from "@loginom-ai-agent/product/network-gate"
import { NetworkMode } from "@loginom-ai-agent/product/network-mode"
import { ServiceOwner } from "./service-owner"
import { ShutdownDeadline } from "./shutdown-deadline"
import { TelemetryGate } from "./telemetry-gate"

export type Mode = "default" | "service" | "stdio"

export type Options = {
  readonly mode: Mode
  readonly hostname?: string
  readonly port?: number
  readonly cors?: readonly string[]
}

// The process effect lives until server shutdown; tracing it would parent every request to one process-lifetime trace.
export const run = Effect.fnUntraced(function* (options: Options, platform = process.platform) {
  return yield* processEffect(options, platform).pipe(
    Effect.provide(
      LayerNode.compile(LayerNode.group([Global.node, AppProcess.node]), {
        replacements: [
          Global.node.replace(
            Global.layerWith(process.env.LOGINOM_AI_AGENT_CONFIG_DIR ? { config: process.env.LOGINOM_AI_AGENT_CONFIG_DIR } : {}),
          ),
        ],
      }),
    ),
    Effect.provide(NodeServices.layer),
  )
})

const processEffect = Effect.fnUntraced(function* (options: Options, platform: NodeJS.Platform) {
  const inherited = process.env.LOGINOM_AI_AGENT_PTY_HANDOFF
  delete process.env.LOGINOM_AI_AGENT_PTY_HANDOFF
  const handoff =
    inherited === undefined
      ? undefined
      : yield* Schema.decodeUnknownEffect(Schema.fromJsonString(PersistentPty.Handoff))(inherited).pipe(
          Effect.catch(() =>
            Effect.logWarning("Ignoring invalid PTY restart handoff; persistent terminals will start fresh").pipe(
              Effect.as(undefined),
            ),
          ),
        )
  const global = yield* Global.Service
  // A sandbox may deny $HOME; the service then keeps the cwd it was launched from.
  if (options.mode === "service")
    yield* Effect.try(() => process.chdir(global.home)).pipe(
      Effect.catch((cause) => Effect.logWarning("failed to change service directory to home", { cause })),
    )
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const foreground = options.mode === "default"
      const serviceOptions = options.mode === "service" ? yield* ServiceConfig.options() : undefined
      const releaseStartup = serviceOptions ? yield* ServiceRegistration.lockStartup(serviceOptions.file) : undefined
      const config = options.mode === "service" ? yield* ServiceConfig.read() : {}
      const hostname = options.hostname ?? config.hostname ?? "127.0.0.1"
      const defaultPort = options.mode === "service" ? ServiceConfig.defaultPort(LOGINOM_AI_AGENT_CHANNEL, platform) : undefined
      const port = options.port ?? config.port ?? defaultPort
      const fallbackPort =
        platform === "win32" && options.port === undefined && port !== defaultPort ? defaultPort : undefined
      let vacantLegacyRegistration: string | undefined
      const findIncumbent = Effect.fnUntraced(function* () {
        if (!serviceOptions) return undefined

        // Saving a port does not move an already running service.
        const registered = yield* Service.incumbent(serviceOptions)
        if (registered) return registered

        const vacancy = yield* ServiceRegistration.prepareStartup(serviceOptions.file).pipe(Effect.result)
        if (vacancy._tag === "Success") {
          vacantLegacyRegistration = vacancy.success
          return
        }
        // The incumbent may have published its registration just after the first probe.
        if (vacancy.failure instanceof ServiceRegistration.Occupied) {
          const incumbent = yield* Service.incumbent(serviceOptions)
          if (incumbent) return incumbent
        }
        return yield* Effect.fail(vacancy.failure)
      })
      if ((yield* findIncumbent()) !== undefined) return
      // Loginom AI Agent (B2.7c): one server writes a CLI profile (`.writer`); a second one opens neither its database nor
      // its Host.
      const profile = CliProfile.current()
      if (profile && (yield* CliProfile.hold(profile.root, options.mode === "service")) === "incumbent") return
      // Loginom AI Agent (Desktop browser recovery): a saved service environment cannot grant recovery or
      // transfer it to different resources. Consume the launch value before applying that environment.
      const desktopResources = CliResources.desktopRecovery(options.mode) ? process.env.LOGINOM_AI_AGENT_RESOURCES : undefined
      delete process.env.LOGINOM_AI_AGENT_DESKTOP_RECOVERY
      // Desktop can launch the service directly without injecting its saved environment.
      Object.assign(process.env, ServiceConfig.processEnv(config.env))
      // Keep a package-manager or curl install replaceable while the service runs; Desktop updates its own copy.
      if (options.mode === "service" && process.platform === "win32" && RetainedImage.installed(global.home))
        yield* RetainedImage.retain(global.cache, "service")
      // Loginom AI Agent (B3.1b): a 0.3.9/0.4 database at this path is migrated before v2 opens it, or the start fails.
      const { LegacyMigrate } = yield* Effect.promise(() => import("@opencode/server/legacy-migrate"))
      // Older standalone profiles may already contain an interrupted explicit migration with no attempt record.
      yield* LegacyMigrate.guard(databasePath(global.data), profile !== undefined, announceMigrationWait)
      // Loginom AI Agent (B2.7a2, B2.7a2b): a built product CLI takes the resources next to its binary, or stops here.
      const browserRecovery = profile
        ? yield* CliResources.apply()
        : desktopResources !== undefined && desktopResources === process.env.LOGINOM_AI_AGENT_RESOURCES
      // Loginom AI Agent (B2.7a10b): as in 0.4, glob and grep find the resources' rg on PATH before core downloads one.
      if (process.env.LOGINOM_AI_AGENT_RESOURCES)
        withBundledRipgrep(process.env, process.env.LOGINOM_AI_AGENT_RESOURCES)
      // Loginom AI Agent (B2.8, U4; closed contour): the administrator's file or the product's global config decides, not
      // Desktop's environment: the directory the server below reads, which a saved service environment may move. The
      // contour closes the model catalog and OpenCode's free models, whose switch core reads from the environment only.
      const networkProfile = {
        config: process.env.LOGINOM_AI_AGENT_CONFIG_DIR ?? global.config,
        connection: NetworkMode.connectionDirectory(profile?.root ?? global.data),
      }
      const network = yield* Effect.acquireRelease(
        Effect.sync(() => NetworkMode.live(() => NetworkMode.read(networkProfile))),
        (live) => Effect.sync(() => live[Symbol.dispose]()),
      )
      const { mode } = yield* Effect.promise(network.snapshot)
      yield* Effect.acquireRelease(
        Effect.sync(() => NetworkGate.install(network, [global.data, global.bin])),
        (remove) => Effect.sync(remove),
      )
      TelemetryGate.follow(network.snapshot)
      const settings = yield* networkSettings({
        editable: options.mode === "service" && options.port === undefined,
        hostname,
        maximum: ServiceConfig.maximumPort(platform),
        proxy: serviceProxyStatus(process.env, config.env),
        network: { live: network, profile: networkProfile },
      })
      if (mode === "closed") process.env.LOGINOM_AI_AGENT_DISABLE_FREE_MODELS = "1"
      // Loginom AI Agent (B2.3): the product's Loginom Host lives as long as this server. It recovers the leases a stopped
      // process left before any Location activates or a suspended session resumes.
      const { ServiceHost } = yield* Effect.promise(() => import("@loginom-ai-agent/loginom-agent/host"))
      const host = yield* Effect.acquireRelease(
        Effect.promise(() =>
          // A CLI profile keeps its Host in `<root>/loginom`, next to the connection 0.4 saved there.
          ServiceHost.start({
            data: profile?.root ?? global.data,
            resources: process.env.LOGINOM_AI_AGENT_RESOURCES,
            browserRecovery,
            network,
            networkProfile,
            networkSettings: settings.handlers,
          }),
        ),
        () => Effect.promise(() => ServiceHost.close().catch(() => undefined)),
      )
      if (host.recovered.length)
        yield* Effect.logWarning("recovered Loginom Host leases of a stopped server", { sessions: host.recovered })
      const { start } = yield* Effect.promise(() => import("@opencode/server/process"))
      const environmentPassword = yield* Env.password
      // Keep the lease credential out of the environment inherited by tools.
      if (options.mode === "stdio") {
        delete process.env.LOGINOM_AI_AGENT_PASSWORD
        delete process.env.LOGINOM_AI_AGENT_SERVER_PASSWORD
      }
      const password =
        options.mode === "service"
          ? config.password || randomBytes(32).toString("base64url")
          : environmentPassword
            ? Redacted.value(environmentPassword)
            : randomBytes(32).toString("base64url")
      if (!password) return yield* Effect.fail(new Error("Missing server password"))
      const instanceID = randomUUID()
      const transform = yield* WebUi.handler()
      const remote = { urls: [] as ReadonlyArray<string> }
      const launch = (port: number | undefined, fallback?: number) =>
        start(
          {
            app: {
              name: process.env.LOGINOM_AI_AGENT_CLIENT ?? LOGINOM_AI_AGENT_ARTIFACT,
              version: LOGINOM_AI_AGENT_VERSION,
              channel: LOGINOM_AI_AGENT_CHANNEL,
            },
            hostname,
            port,
            cors: options.cors ?? config.cors,
            password,
            pty: { handoff },
            simulation: truthy(process.env.LOGINOM_AI_AGENT_SIMULATE),
            database: {
              path: databasePath(global.data),
            },
            models: {
              url: process.env.LOGINOM_AI_AGENT_MODELS_URL,
              file: process.env.LOGINOM_AI_AGENT_MODELS_PATH,
              fetch: mode === "online" && !truthy(process.env.LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH),
            },
            config: {
              directory: process.env.LOGINOM_AI_AGENT_CONFIG_DIR,
              project: !truthy(
                process.env.LOGINOM_AI_AGENT_CONFIG_PROJECT_DISABLE ?? process.env.LOGINOM_AI_AGENT_DISABLE_PROJECT_CONFIG,
              ),
              // Loginom AI Agent (B2.8, U4): .claude is only read for skills, and the product never reads it, as if
              // LOGINOM_AI_AGENT_DISABLE_CLAUDE_CODE were always set.
              claude: false,
              file: process.env.LOGINOM_AI_AGENT_CONFIG,
              content: process.env.LOGINOM_AI_AGENT_CONFIG_CONTENT,
            },
            windows: {
              gitbash: process.env.LOGINOM_AI_AGENT_GIT_BASH_PATH,
            },
            // The gate guards the global fetch; OpenCode's own HTTP client takes the same one.
            fetch: (input, init) => globalThis.fetch(input, init),
            // Loginom AI Agent loads built-in server plugins only (В-80); there is no switch.
            pluginPackages: false,
            // Loginom AI Agent (В-100, В-104): as in 0.4, nothing calls the model at start before the user: a turn or a
            // subagent cut off by a crash or a stop is not continued, and recovered background commands only report.
            resumeTurns: false,
            fs: {
              filewatcher: !truthy(process.env.LOGINOM_AI_AGENT_FILEWATCHER_DISABLE ?? process.env.LOGINOM_AI_AGENT_DISABLE_FILEWATCHER),
              fff:
                process.env.LOGINOM_AI_AGENT_DISABLE_FFF === undefined
                  ? process.platform !== "win32"
                  : !truthy(process.env.LOGINOM_AI_AGENT_DISABLE_FFF),
            },
          },
          serviceOptions === undefined
            ? undefined
            : {
                onListen: (address, shutdown) =>
                  Effect.gen(function* () {
                    if (NetAddress.isInetAddress(address)) settings.listening(address.port, fallback)
                    if (!config.password) yield* ServiceConfig.password(password)
                    // Loginom AI Agent (B4.16, В-97 п. 3): Desktop's service stops when its window is gone.
                    yield* ServiceOwner.watch(shutdown)
                    return yield* ServiceRegistration.register({
                      address,
                      password,
                      id: instanceID,
                      file: serviceOptions.file,
                      vacantLegacyRegistration,
                      shutdown,
                    }).pipe(Effect.tap(() => releaseStartup ?? Effect.void))
                  }),
              },
          transform,
          () => remote.urls,
        )
      const launchManaged = (candidate: number | undefined, fallback?: number) =>
        launch(candidate, fallback).pipe(
          Effect.catch((error) => {
            if (serviceOptions === undefined || !addressInUse(error)) return Effect.fail(error)
            return Effect.gen(function* () {
              const deadline = Date.now() + 15_000
              while (Date.now() < deadline) {
                const found = yield* findIncumbent().pipe(Effect.timeoutOption(deadline - Date.now()))
                if (Option.isSome(found) && found.value !== undefined) return
                yield* Effect.sleep("100 millis")
                if (Date.now() >= deadline) break
                // Failed binds close their scope; a successful bind may take longer than this window to boot.
                const server = yield* launch(candidate, fallback).pipe(Effect.catchIf(addressInUse, () => Effect.void))
                if (server !== undefined) return server
              }
              const owner = candidate === undefined ? undefined : yield* PortOwner.describe(candidate, hostname)
              return yield* Effect.fail(
                new Error(
                  `Managed service port ${candidate} on ${hostname} is already in use by ${owner ?? "another process"}. ` +
                    "Configure another port with `loginom-ai-agent-cli service set port <port>` and start the service again.",
                  { cause: error },
                ),
              )
            })
          }),
        )
      const server = yield* (fallbackPort !== undefined && port !== undefined
        ? Effect.gen(function* () {
            const fallback = Effect.gen(function* () {
              if ((yield* findIncumbent()) !== undefined) return
              yield* Effect.logWarning(`Saved service port ${port} is unavailable. Using default port ${fallbackPort}.`)
              return yield* launchManaged(fallbackPort, port)
            })
            if (port > ServiceConfig.maximumPort(platform)) return yield* fallback
            // Give a competing launch time to register before switching to a second listener.
            return yield* launchManaged(port).pipe(Effect.catchIf(portUnavailable, () => fallback))
          })
        : launchManaged(port))
      if (server === undefined) return
      if (serviceOptions === undefined && NetAddress.isInetAddress(server.address)) settings.listening(server.address.port)
      if (mode === "online" && serviceOptions !== undefined && config.remote !== undefined && NetAddress.isInetAddress(server.address)) {
        const bound = NetAddress.formatIp(server.address.address)
        // A wildcard bind also listens on loopback, which is all the tunnel needs to reach.
        const target =
          bound === "0.0.0.0" || bound === "::"
            ? `127.0.0.1:${server.address.port}`
            : NetAddress.formatInet(server.address)
        // The tunnel opens its own connection to an outside service, so the closed contour never has one.
        const contourCloses = Effect.callback<void>((resume) => {
          const closed = NetworkGate.untilClosed()
          if (closed.aborted) return resume(Effect.void)
          closed.addEventListener("abort", () => resume(Effect.void), { once: true })
        })
        yield* Effect.forkScoped(
          RemoteTunnel.run({
            route: config.remote.route,
            target,
            onURL: (url) => {
              remote.urls = url === undefined ? [] : [url]
            },
          }).pipe(Effect.raceFirst(contourCloses)),
        )
      }
      const url = HttpServer.formatAddress(server.address)
      console.log(options.mode === "stdio" ? JSON.stringify({ url }) : `server listening on ${url}`)
      if (foreground && !environmentPassword) console.log(`server password ${password}`)
      return yield* options.mode === "service"
        ? // Loginom AI Agent (B2.3b): once asked to stop, the service gets a bounded time to close its plugins.
          server.shutdown.pipe(Effect.andThen(ShutdownDeadline.arm(ShutdownDeadline.SERVICE_STOP, "service stop")))
        : options.mode === "stdio"
          ? waitForStdinClose()
          : Effect.never
    }).pipe(Effect.annotateLogs({ role: "server" })),
  )
})

function truthy(value?: string) {
  return value === "1" || value?.toLowerCase() === "true"
}

function addressInUse(error: unknown): boolean {
  return bindError(error, "EADDRINUSE")
}

function portUnavailable(error: unknown): boolean {
  return addressInUse(error) || bindError(error, "EACCES")
}

function bindError(error: unknown, code: string): boolean {
  if (typeof error !== "object" || error === null) return false
  if ("code" in error && error.code === code) return true
  return "cause" in error && bindError(error.cause, code)
}

function waitForStdinClose() {
  return Effect.callback<void>((resume) => {
    const close = () => resume(Effect.void)
    process.stdin.once("end", close)
    process.stdin.once("close", close)
    process.stdin.resume()
    if (process.stdin.readableEnded || process.stdin.destroyed) close()
    return Effect.sync(() => {
      process.stdin.off("end", close)
      process.stdin.off("close", close)
      process.stdin.pause()
    })
  })
}
