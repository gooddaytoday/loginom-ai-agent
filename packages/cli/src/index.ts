#!/usr/bin/env bun

import { ensurePluginRuntime } from "@opencode/plugin/runtime"
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Cause, Effect, Schema } from "effect"
import { LegacyMigrationFailure } from "@opencode/schema/legacy-migration-failure"
import { defaultTeardown, getErrorReported } from "effect/Runtime"
import { Commands } from "./commands/commands"
import { Runtime } from "./framework/runtime"
import { Observability } from "@opencode/util/observability"
import { Updater } from "./services/updater"
import { LOGINOM_AI_AGENT_ARTIFACT, LOGINOM_AI_AGENT_CHANNEL, LOGINOM_AI_AGENT_LOCAL, LOGINOM_AI_AGENT_VERSION } from "./version"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { AppProcess } from "@opencode/util/process"
import { Config } from "./config"
import { Npm } from "@opencode/util/npm"
import { EffectFlock } from "@opencode/util/effect-flock"
import { Heap } from "./heap"
import { CpuProfile } from "./cpu-profile"
import { desktopServiceLogger } from "./desktop-service-logging"
import { NetworkMode } from "./network-mode"
import { ShutdownDeadline } from "./shutdown-deadline"
import { StartupTelemetry, type WithStartupTelemetry } from "./startup-telemetry"

// Keep requests to the local service off any proxy. Bun reads lowercase `no_proxy` alone whenever it is set, so both
// spellings get the same merged list.
const noProxy = [
  ...new Set(
    [process.env.NO_PROXY, process.env.no_proxy, "127.0.0.1,localhost,::1"].flatMap((value) =>
      (value ?? "").split(",").flatMap((entry) => entry.trim() || []),
    ),
  ),
].join(",")

process.env.NO_PROXY = noProxy
process.env.no_proxy = noProxy

ensurePluginRuntime()

if (process.env.LOGINOM_AI_AGENT_SSH_ASKPASS_PORT) {
  const { askpass } = await import("./ssh-askpass")
  process.exit(await Effect.runPromise(askpass.pipe(Effect.provide(NodeServices.layer))))
}

let terminated = false
const isLegacyMigrationFailure = Schema.is(LegacyMigrationFailure)

const Handlers = Runtime.handlers(Commands, {
  $: () => import("./commands/handlers/default"),
  upgrade: () => import("./commands/handlers/upgrade"),
  uninstall: () => import("./commands/handlers/uninstall"),
  migrate: () => import("./commands/handlers/migrate"),
  acp: () => import("./commands/handlers/acp"),
  api: () => import("./commands/handlers/api"),
  auth: {
    list: () => import("./commands/handlers/auth/list"),
    login: () => import("./commands/handlers/auth/login"),
    logout: () => import("./commands/handlers/auth/logout"),
    export: () => import("./commands/handlers/auth/export"),
    import: () => import("./commands/handlers/auth/import"),
    switch: () => import("./commands/handlers/auth/switch"),
  },
  debug: {
    agents: () => import("./commands/handlers/debug/agents"),
    config: () => import("./commands/handlers/debug/config"),
    "heap-dump": () => import("./commands/handlers/debug/heap-dump"),
    paths: () => import("./commands/handlers/debug/paths"),
  },
  mcp: {
    list: () => import("./commands/handlers/mcp/list"),
    add: () => import("./commands/handlers/mcp/add"),
    auth: () => import("./commands/handlers/mcp/auth"),
    logout: () => import("./commands/handlers/mcp/logout"),
  },
  plugin: {
    list: () => import("./commands/handlers/plugin/list"),
    add: () => import("./commands/handlers/plugin/add"),
    check: () => import("./commands/handlers/plugin/check"),
    update: () => import("./commands/handlers/plugin/update"),
    remove: () => import("./commands/handlers/plugin/remove"),
  },
  models: () => import("./commands/handlers/models"),
  stats: () => import("./commands/handlers/stats"),
  mini: () => import("./commands/handlers/mini"),
  run: () => import("./commands/handlers/run"),
  pair: () => import("./commands/handlers/pair"),
  reload: () => import("./commands/handlers/reload"),
  session: {
    list: () => import("./commands/handlers/session/list"),
    delete: () => import("./commands/handlers/session/delete"),
    export: () => import("./commands/handlers/session/export"),
    import: () => import("./commands/handlers/session/import"),
  },
  service: {
    start: () => import("./commands/handlers/service/start"),
    restart: () => import("./commands/handlers/service/restart"),
    status: () => import("./commands/handlers/service/status"),
    stop: () => import("./commands/handlers/service/stop"),
    get: () => import("./commands/handlers/service/get"),
    set: () => import("./commands/handlers/service/set"),
    unset: () => import("./commands/handlers/service/unset"),
  },
  serve: () => import("./commands/handlers/serve"),
})

const serviceLogs = desktopServiceLogger()

const app = {
  client: process.env.LOGINOM_AI_AGENT_CLIENT ?? LOGINOM_AI_AGENT_ARTIFACT,
  version: LOGINOM_AI_AGENT_VERSION,
  channel: LOGINOM_AI_AGENT_CHANNEL,
}
const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT
const headers = process.env.OTEL_EXPORTER_OTLP_HEADERS

Effect.gen(function* () {
  yield* Heap.listen
  yield* CpuProfile.listen
  yield* ShutdownDeadline.install()
  // runMain reports every signal interruption as 130; remember a SIGTERM so the exit code is 143.
  process.once("SIGTERM", () => {
    terminated = true
  })
  const runFork = Effect.runForkWith(yield* Effect.context<never>())
  const uncaughtException = (cause: Error, origin: "uncaughtException" | "unhandledRejection") => {
    runFork(Effect.logError("uncaught exception", { cause, origin }))
  }
  const unhandledRejection = (cause: unknown) => {
    runFork(Effect.logError("unhandled rejection", { cause }))
  }
  process.on("uncaughtException", uncaughtException)
  process.on("unhandledRejection", unhandledRejection)
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      process.off("uncaughtException", uncaughtException)
      process.off("unhandledRejection", unhandledRejection)
    }),
  )
  const global = yield* Global.Service
  const profileNetwork = Effect.promise(() => NetworkMode.read(global.config))
  let started = false
  // Loginom AI Agent: no command line in the log on disk, as in 0.4: it carries keys (`--answer key=…`) and prompts.
  const startupLog = Effect.logInfo("cli starting", {
    version: LOGINOM_AI_AGENT_VERSION,
    channel: LOGINOM_AI_AGENT_CHANNEL,
    local: LOGINOM_AI_AGENT_LOCAL,
  }).pipe(
    Effect.annotateLogs({ role: "cli" }),
    Effect.tap(() =>
      Effect.sync(() => {
        started = true
      }),
    ),
  )
  const withStartup: WithStartupTelemetry = (effect, network) =>
    Effect.gen(function* () {
      const run = Effect.andThen(startupLog, effect)
      if (!endpoint || (network ?? (yield* profileNetwork)) !== "online") return yield* run
      return yield* run.pipe(Effect.provide(Observability.otlpLayer({ ...app, endpoint, headers })))
    })
  return yield* Runtime.run(Commands, Handlers, {
    version: LOGINOM_AI_AGENT_VERSION,
    // The parsed serve handler supplies the network mode from server startup, including its saved environment.
    wrapHandler: (command, effect) => (command === Commands.commands.serve ? effect : withStartup(effect)),
  }).pipe(
    Effect.provideService(StartupTelemetry, withStartup),
    Effect.ensuring(Effect.suspend(() => (started ? Effect.void : startupLog))),
  )
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logError("cli process failed", { cause }).pipe(Effect.andThen(Effect.failCause(cause))),
  ),
  Effect.annotateLogs({ role: "cli" }),
  Effect.provide(Config.layer),
  Effect.provide(Updater.layer),
  Effect.provide(Observability.layer(app, serviceLogs?.logger)),
  Effect.provide(
    LayerNode.compile(LayerNode.group([Global.node, AppProcess.node, Npm.node, EffectFlock.node]), {
      replacements: [
        Global.node.replace(
          Global.layerWith(
            process.env.LOGINOM_AI_AGENT_CONFIG_DIR ? { config: process.env.LOGINOM_AI_AGENT_CONFIG_DIR } : {},
          ),
        ),
      ],
    }),
  ),
  Effect.provide(NodeServices.layer),
  Effect.scoped,
  // runMain's default reporter logs the fatal cause to stdout. Write it to stderr instead: the
  // desktop and `Service.ensure` only capture stderr from `serve --service`, so this is the only
  // channel through which a startup failure's reason reaches the user.
  Effect.tapCause((cause) =>
    Effect.sync(() => {
      if (Cause.hasInterruptsOnly(cause)) return
      const error = Cause.squash(cause)
      if (!getErrorReported(error)) return
      process.stderr.write(Cause.pretty(cause) + "\n")
      // Service.ensure captures a bounded stderr tail. Keep the machine-readable record last.
      if (isLegacyMigrationFailure(error))
        process.stderr.write(
          JSON.stringify({ code: error.code, source: error.source, state: error.state, files: error.files }) + "\n",
        )
    }),
  ),
  NodeRuntime.runMain({
    disableErrorReporting: true,
    teardown: (exit) =>
      defaultTeardown(exit, (code) => {
        // Commands report failures through process.exitCode; a failing command keeps the failure code it set.
        const status =
          code === 0
            ? (process.exitCode ?? 0)
            : code === 130 && terminated
              ? 143
              : (code === 1 && process.exitCode) || code
        // process.exit drops output still queued for a pipe; ending the streams waits for it.
        void Promise.all([
          ...[process.stdout, process.stderr].map(
            (stream) => new Promise<void>((resolve) => stream.end(() => resolve())),
          ),
          serviceLogs?.flush(),
        ]).then(() => process.exit(status))
      }),
  }),
)
