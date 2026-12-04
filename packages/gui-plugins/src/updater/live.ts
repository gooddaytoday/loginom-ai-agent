import { Effect, Exit, Schedule, Scope, Semaphore } from "effect"
import type { UpdaterState } from "@opencode/plugin/gui/updater"
import { make, type Dependencies, type Platform } from "./machine"
import type { UpdateSource } from "../update-feed"

export type Plan = {
  readonly managed: boolean
  readonly organization: boolean
  readonly sources: readonly UpdateSource[]
}

export const live = Effect.fn("Updater.live")(function* (
  dependencies: Omit<Dependencies, "platform"> & {
    readonly plan: (signal: AbortSignal) => Promise<Plan>
    readonly platform: (plan: Plan) => Effect.Effect<Platform, never, Scope.Scope>
  },
) {
  const parent = yield* Scope.Scope
  const gate = Semaphore.makeUnsafe(1)
  let current: {
    key: string
    plan: Plan
    active?: { scope: Scope.Closeable; updater: Effect.Success<ReturnType<typeof make>>; platform: Platform }
  } | undefined

  const decorated = (state: UpdaterState): UpdaterState => current?.plan.managed ? { ...state, managed: true } : state
  const state = (): UpdaterState => decorated(current?.active?.updater.state() ?? { status: "disabled" })

  const refresh = gate.withPermit(Effect.gen(function* () {
    const plan = yield* Effect.promise(dependencies.plan)
    const key = JSON.stringify(plan)
    if (current?.key === key) return current.active

    const previous = current?.active
    current = { key, plan }
    if (previous) yield* Scope.close(previous.scope, Exit.void)

    if (plan.sources.length) {
      const scope = yield* Scope.fork(parent)
      const platform = yield* dependencies.platform(plan).pipe(Scope.provide(scope))
      const updater = yield* make({ ...dependencies, platform, changed: (view) => dependencies.changed(decorated(view)) })
        .pipe(Scope.provide(scope))
      current.active = { scope, platform, updater }
    }

    dependencies.changed(state())
    return current.active
  }))

  yield* refresh.pipe(Effect.repeat(Schedule.spaced("1 second")), Effect.forkScoped)

  return {
    state,
    check: refresh.pipe(Effect.flatMap((active) => active ? active.updater.check.pipe(Effect.map(decorated)) : Effect.sync(state))),
    install: refresh.pipe(Effect.flatMap((active) => active?.updater.install ?? Effect.fail(Error("Updates are disabled")))),
    external: () => !!current?.active?.platform.externalInstall,
  }
})
