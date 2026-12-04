import { dialog } from "electron"
import { Effect, Exit, Schedule, Schema, Scope, Semaphore } from "effect"
import { Product } from "@loginom-ai-agent/product"
import { builtinMainContext } from "@opencode/plugin/gui/builtin"
import { MenubarItem, type Plugin } from "@opencode/plugin/gui/main"
import { Updater, type UpdaterState } from "@opencode/plugin/gui/updater"
import { updateErrorKey, updateStatus } from "./action"
import { logContext } from "./log"
import type { readDesktopUpdateSettings } from "../update-feed"
import { make } from "./machine"
import { systemProxyPreference } from "./proxy-preference"

const setup: Plugin.MainSetup = async (ctx) => {
  const builtin = builtinMainContext(ctx)
  const build = ctx.app
  const channel = build.channel
  const lifecycle = builtin.lifecycle
  const proxy = systemProxyPreference(builtin.storage)
  // Holds no resources, so it needs no cleanup.
  const context = logContext(ctx.log.write)
  const runPromise = Effect.runPromiseWith(context)
  const runFork = Effect.runForkWith(context)

  // The update main staged for the next start; stored before in the updater's settings file.
  const ready = builtin.storage.store("ready", {
    schema: Schema.NullOr(Schema.Struct({ version: Schema.String })),
    initial: null,
    from: { settings: "ready", file: Product.stores.updater },
  })

  const mac = process.platform === "darwin"

  const publish = { changed: () => {} }
  let settings: Awaited<ReturnType<typeof readDesktopUpdateSettings>> | undefined
  let invalid = false

  const scope = Scope.makeUnsafe()
  ctx.onCleanup(() => runPromise(Scope.close(scope, Exit.void)))

  const platform = build.packaged && (channel === "prod" || channel === "beta")
    ? await (async () => {
        const preference = builtin.storage.store("channel", {
          schema: Schema.NullOr(Schema.Literals(["stable", "unstable"])),
          initial: null,
          from: { settings: "channel", file: Product.stores.updater },
        })

        const [{ readDesktopUpdateSettings }, module] = await Promise.all([
          import("../update-feed"),
          import("./platform"),
        ])

        if (ctx.signal.aborted) return undefined

        const admission = Semaphore.makeUnsafe(1)
        const read = async () => Effect.runPromise(admission.withPermit(Effect.promise(async () => {
          const previous = settings
          const wasInvalid = invalid

          try {
            settings = await readDesktopUpdateSettings({ channel, preference: preference.value })
            invalid = false
          } catch {
            if (!wasInvalid) ctx.log.write("error", "updater administrator policy or product feed rejected")
            settings = undefined
            invalid = true
          }

          if (previous?.blocked !== settings?.blocked || previous?.network !== settings?.network ||
            managed(previous) !== managed(settings) || wasInvalid !== invalid)
            publish.changed()

          return settings
        })))

        runFork(
          Effect.promise(read).pipe(Effect.delay("1 second"), Effect.repeat(Schedule.spaced("1 second")), Effect.forkIn(scope)),
        )

        return runPromise(module.make(read, channel, () => proxy.value).pipe(Scope.provide(scope)))
      })()
    : undefined

  if (ctx.signal.aborted) return

  const updater = await runPromise(
    make({
      currentVersion: build.version,
      platform,
      // The updater stays active through the handoff, so a failed install returns to a state the user can retry.
      restart: (handoff) =>
        Effect.tryPromise({
          try: () => lifecycle.restart(() => runPromise(handoff)),
          catch: (error) => error,
        }),
      persistence: {
        get: Effect.sync(() => ready.value ?? undefined),
        set: (value) => Effect.sync(() => ready.set(value)),
        clear: Effect.sync(() => ready.set(null)),
      },
      changed: () => publish.changed(),
    }).pipe(Scope.provide(scope)),
  )

  const view = (state: UpdaterState): UpdaterState => {
    if (state.status === "disabled" || invalid || settings?.enabled === false)
      return {
        status: "disabled",
        reason: invalid ? "invalid" : settings?.blocked ?? "unavailable",
        managed: managed(settings),
        ...(invalid ? { network: "device" as const } : settings && { network: settings.network }),
      }

    return {
      ...state,
      network: settings?.network ?? "online",
      delivery: platform?.externalInstall ? "manual" : "automatic",
      managed: managed(settings),
      publicNotes: settings?.enabled === true && !settings.sources.some((source) => source.kind === "policy"),
    }
  }

  const confirm = Effect.fnUntraced(function* (
    state: Extract<UpdaterState, { status: "ready" | "download-required" }>,
  ) {
    const manual = state.status === "download-required"

    const response = yield* promise(() =>
      dialog.showMessageBox({
        type: "info",
        message: ctx.t(manual ? "manual.description" : "dialog.ready.message", { version: state.version }),
        title: ctx.t(manual ? "manual.title" : "dialog.ready.title"),
        buttons: [ctx.t(manual ? "action.download" : "dialog.restart"), ctx.t("dialog.later")],
        defaultId: 0,
        cancelId: 1,
      }),
    )

    if (response.response === 0 && !ctx.signal.aborted)
      yield* updater.install(manual ? state.version : undefined).pipe(
        Effect.catch((error) =>
          Effect.logWarning("update install failed", { message: error.message }).pipe(
            Effect.andThen(promise(() =>
              dialog.showMessageBox({
                type: "error",
                message: ctx.t(updateErrorKey(error.message)),
                title: ctx.t("dialog.checkFailed.title"),
              }),
            )),
          ),
        ),
      )
  })

  const show = Effect.gen(function* () {
    const state = view(yield* updater.check)

    if (ctx.signal.aborted) return

    if (state.status === "error" || state.status === "disabled" || state.status === "up-to-date") {
      const message = state.status === "up-to-date" ? "dialog.upToDate.message" : updateStatus(state).key

      yield* promise(() =>
        dialog.showMessageBox({
          type: state.status === "error" ? "error" : "info",
          message: ctx.t(message),
          title: ctx.t(state.status === "up-to-date" ? "dialog.upToDate.title" : "dialog.checkFailed.title"),
        }),
      )

      return
    }

    if (state.status !== "ready" && state.status !== "download-required") return

    yield* confirm(state)
  })

  const provider = ctx.provide(Updater, {
    state: () => view(updater.state()),
    check: () => runPromise(updater.check).then(view),
    install: () => {
      const current = updater.state()

      return runPromise(current.status === "download-required" ? confirm(current) : updater.install())
    },
    download: ({ version }) => runPromise(updater.install(version)),
  })

  publish.changed = () => provider.changed()
  ctx.add(
    MenubarItem,
    (): MenubarItem => ({
      menu: mac ? "app" : "help",
      id: "check",
      label: ctx.t("menu.check"),
      after: mac ? "about" : "logs.export",
      enabled: () => !!platform,
      run(window) {
        if (window && view(updater.state()).status !== "disabled") provider.emit("check", null, window.id)
        else void runFork(show)
      },
    }),
  )
}

function managed(settings: Awaited<ReturnType<typeof readDesktopUpdateSettings>> | undefined) {
  return settings?.managed ?? false
}

function promise<A>(evaluate: () => Promise<A>) {
  return Effect.tryPromise(evaluate).pipe(Effect.orDie)
}

export default setup
