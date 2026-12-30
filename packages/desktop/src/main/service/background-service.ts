import { app } from "electron"
import { setTimeout } from "node:timers/promises"
import { Definition, type ProxyStatus } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
import { serviceNoProxy, serviceProxyStatus } from "@loginom-ai-agent/loginom-host/system-proxy"
import type { Endpoint } from "@opencode/client/service"
import { Cause, Context, Effect, FileSystem, Layer, Option, Path, Schema } from "effect"
import { SidecarChanged } from "../../shared/ipc-rpc/events"
import { CHANNEL } from "../constants"
import { emitIpcEvent } from "../ipc-events"
import { LoginomResources } from "../loginom/resources"
import { DesktopInitialization } from "../lifecycle/desktop-initialization"
import { serviceLogDirectory, writeCrash } from "../native/log-files"
import { getMainWindows } from "../windows"
import { BackgroundServiceMachine } from "./background-service-machine"
import { cleanStages } from "./cli-stages"
import { keptStages, serviceVersion, shouldRetryEnsure } from "./cli-version"
import { DesktopCli } from "./desktop-cli"
import { legacyMigrationStartupError } from "./legacy-migration-failure"
import { SidecarCredentials } from "./sidecar-credentials"
import {
  claimService,
  ownerEnvironment,
  serviceEnvironment,
  serviceFile,
  stopService,
  withoutWindowDescriptors,
} from "./service-identity"
import { observeServiceExits } from "./service-exits"
import { takeSidecarProbe } from "./sidecar-probe"

export * as BackgroundService from "./background-service"

const RegisteredService = Schema.Struct({
  version: Schema.optional(Schema.String),
  pid: Schema.optional(Schema.Int),
  url: Schema.optional(Schema.String),
})

export interface Interface {
  readonly connection: Effect.Effect<SidecarCredentials.Data>
  readonly reconnect: Effect.Effect<SidecarCredentials.Data>
}

export class Service extends Context.Service<Service, Interface>()("opencode/desktop/BackgroundService") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const context = yield* Effect.context<
      FileSystem.FileSystem | Path.Path | DesktopCli.Service | DesktopInitialization.Service
    >()
    const exits = observeServiceExits()
    yield* Effect.addFinalizer(() => Effect.sync(exits.close))

    return Service.of(
      yield* BackgroundServiceMachine.make({
        probe: probe().pipe(Effect.provide(context)),
        ensure: (mode, replacing) =>
          ensure(mode, replacing).pipe(
            Effect.tapCause((cause) =>
              Effect.sync(() => {
                if (!Cause.hasInterruptsOnly(cause))
                  writeCrash("background service connection failed", { mode, error: Cause.squash(cause) })
              }),
            ),
            Effect.provide(context),
          ),
        watch: exits.watch,
        reportExit: (result) => writeCrash("background service exited unexpectedly", result),
        publish: (data) => {
          SidecarCredentials.set(data)
          const event = new SidecarChanged(SidecarCredentials.ready(data))
          getMainWindows().forEach((win) => emitIpcEvent(win.webContents, event))
        },
        // Loginom AI Agent (B4.10): the app's quit waits for this stop (`lifecycle/index.ts`).
        stop: Effect.logInfo("stopping v2 CLI background service").pipe(
          Effect.andThen(Effect.tryPromise(stopService)),
          Effect.flatMap((stopped) =>
            stopped
              ? Effect.logInfo("v2 CLI background service stopped")
              : Effect.logInfo("v2 CLI background service stop skipped", { reason: "no active claim" }),
          ),
          Effect.catch((error) => Effect.logError("failed to stop v2 CLI background service", { error })),
        ),
      }),
    )
  }),
)

// The machine verifies an eagerly adopted service with `ensure("initial")`, off the renderer's path.
const probe = Effect.fn("BackgroundService.probe")(function* () {
  // Windows must resolve its proxy before any connection details reach the renderer.
  if (process.platform === "win32") return undefined

  const service = yield* Effect.promise(takeSidecarProbe)

  if (!service) return undefined
  const setup = yield* prepare("initial")

  return (yield* adopt(setup, service, true)).credentials
})

const ensure = Effect.fn("BackgroundService.ensure")(function* (
  mode: BackgroundServiceMachine.ConnectMode,
  replacing: () => void,
) {
  const runFork = Effect.runForkWith(yield* Effect.context<FileSystem.FileSystem | Path.Path>())
  const setup = yield* prepare(mode)
  const { systemProxy } = yield* DesktopInitialization.Service
  const env = yield* systemProxy.environment(setup.env)
  let starting = false

  const run = (version = setup.version) =>
    setup.client.Service.ensure({
      file: setup.file,
      version,
      env,
      // A second contender could repeat a migration as soon as the first releases the startup lock.
      parallelStarts: false,
      // A fixed port makes a second contender fail to bind and back off; port 0 never collides, so two
      // services could boot against the same database.
      command: withoutWindowDescriptors([
        ...setup.cli.command,
        "serve",
        "--service",
        ...(setup.isolated ? ["--hostname", "0.0.0.0", "--port", String(0x0c0c)] : []),
      ]),
      onStart: (reason, previousVersion) => {
        starting = true

        if (reason === "version-mismatch") replacing()
        runFork(Effect.logInfo("v2 CLI background service starting", { reason, previousVersion }))
      },
    })

  const ensureCompatible = () =>
    run().catch((error) => {
      if (starting || !shouldRetryEnsure(setup.version, error instanceof Error ? error.message : String(error)))
        throw error

      return run(setup.cli.version)
    })

  const service = yield* Effect.tryPromise({
    try: async () => {
      const current = await ensureCompatible()

      if (starting || process.platform !== "win32") return current

      const environment = { ...process.env, ...env }
      const expected = serviceProxyStatus({ ...environment, no_proxy: serviceNoProxy(environment) })

      const active = await readProxyStatus(current, setup.client.headers(current)).catch((cause: unknown) => {
        throw new Error("Could not verify the background service proxy route", { cause })
      })

      if (sameProxyRoute(expected, active)) return current

      // An existing process keeps the environment it started with.
      replacing()
      await setup.client.Service.stop({ file: setup.file, pty: "handoff" })

      return ensureCompatible()
    },
    catch: (error) => (error instanceof Error ? legacyMigrationStartupError(error) : error),
  })

  const ready = yield* adopt(setup, service, false)

  // Only packaged and isolated builds run a staged copy; any other binary sits in the source tree.
  // Keep both the bundled stage and the running server's stage so its executable stays on disk. This runs only
  // once `Service.ensure` settled which server runs, never for a probed one it may still replace.
  if (mode === "initial" && (app.isPackaged || setup.isolated) && setup.cli.binary && ready.runningVersion)
    runFork(
      cleanStages(setup.cli.binary, { keep: keptStages(setup.cli.version, ready.runningVersion) }).pipe(
        Effect.catch((error) => Effect.logError("failed to clean staged v2 CLIs", { error })),
      ),
    )

  return ready.credentials
})

async function readProxyStatus(service: Endpoint, headers: RequestInit["headers"]) {
  const { OpenCode, isRpcError } = await import("@opencode/client")
  const client = OpenCode.make({ baseUrl: serviceUrl(service).origin, headers })
  const signal = AbortSignal.timeout(2_000)

  // The service answers health checks before its default Location has registered plugin RPCs.
  while (true) {
    try {
      const { output } = await client.rpc.call({ rpcID: Definition.id, method: "status", input: {} }, { signal })
      const decoded = await Definition.methods.status.output["~standard"].validate(output)

      if (decoded.issues !== undefined) throw new Error("Invalid network settings status")

      return decoded.value.proxy
    } catch (error) {
      if (!isRpcError(error) || error.type !== "rpc.unavailable") throw error

      await setTimeout(100, undefined, { signal })
    }
  }
}

function sameProxyRoute(expected: ProxyStatus, active: ProxyStatus) {
  if (expected.routeFingerprint !== undefined) return expected.routeFingerprint === active.routeFingerprint

  // An older status can prove direct access, but its proxy host list cannot prove that the exclusions match.
  return active.routeFingerprint === undefined && (active.source === "bypassed" || active.hosts.length === 0)
}

const prepare = Effect.fn("BackgroundService.prepare")(function* (mode: BackgroundServiceMachine.ConnectMode) {
  yield* Effect.logInfo("starting v2 background service")
  const desktopCli = yield* DesktopCli.Service
  const isolated = !app.isPackaged && process.env.LOGINOM_AI_AGENT_DESKTOP_ISOLATED_SERVER === "1"
  const cli = yield* desktopCli.resolve
  const version = serviceVersion({ channel: CHANNEL, isolated, mode, version: cli.version })

  if (isolated) process.env.XDG_STATE_HOME = app.getPath("userData")
  const client = yield* Effect.promise(() => import("@opencode/client/service"))

  const file = serviceFile()
  const installation = LoginomResources.installation(app)
  // Loginom AI Agent (B4.8a): a packaged app's service takes its Loginom resources, or the app does not start it.
  const resources = yield* Effect.promise(() => LoginomResources.serviceEnvironment(installation))

  // Loginom AI Agent (B4.9): its own identity and port, and the version the installer verified the resources with.
  const env = {
    ...serviceEnvironment(installation.version),
    // Loginom AI Agent (Desktop browser recovery): clear inherited grants even in an unpackaged window.
    LOGINOM_AI_AGENT_DESKTOP_RECOVERY: "0",
    ...resources,
    ...ownerEnvironment(),
    LOGINOM_AI_AGENT_SERVICE_LOG_DIR: serviceLogDirectory(),
    LOGINOM_AI_AGENT_PRINT_LOGS: "0",
  }

  // Loginom AI Agent (B4.16): this window owns the service it starts or adopts; its predecessor's claim ends here.
  yield* Effect.promise(claimService)

  return { cli, client, env, file, isolated, version }
})

const adopt = Effect.fn("BackgroundService.adopt")(function* (
  setup: Effect.Success<ReturnType<typeof prepare>>,
  service: Endpoint,
  probed: boolean,
 ) {
  const fs = yield* FileSystem.FileSystem

  if (service.auth?.type !== "basic") throw new Error("V2 CLI background service did not provide authentication")
  const url = serviceUrl(service)

  const registration = yield* fs.readFileString(setup.file ?? setup.client.fallback()).pipe(
    Effect.map((text) =>
      Option.getOrUndefined(Schema.decodeUnknownOption(Schema.fromJsonString(RegisteredService))(text)),
    ),
    Effect.orElseSucceed(() => undefined),
  )

  const pid = registration?.url === service.url && (registration.pid ?? 0) > 0 ? registration.pid : undefined
  const runningVersion = registration?.version

  yield* Effect.logInfo("v2 CLI background service ready", {
    version: setup.version,
    runningVersion,
    probed,
    ...endpoint(url.origin),
  })

  return {
    credentials: { url: url.origin, password: service.auth.password, pid },
    runningVersion,
  }
})

function serviceUrl(service: Endpoint) {
  const url = new URL(service.url)

  if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1"

  return url
}

function endpoint(url: string | undefined) {
  if (!url || !URL.canParse(url)) return {}
  const parsed = new URL(url)

  return { url, hostname: parsed.hostname, port: parsed.port }
}
