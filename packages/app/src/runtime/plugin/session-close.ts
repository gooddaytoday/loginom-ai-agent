import { BeforeSessionClose, type SessionCloseTarget, type SessionRemovalDecisions } from "@opencode/plugin/gui/builtin"
import { usePluginHost } from "./host"

export type SessionCloseOptions = {
  signal?: AbortSignal
  validateBeforeActions?: (signal: AbortSignal) => Promise<boolean>
  beginCommit?: () => boolean
}

type ApplyDecisions = Required<SessionRemovalDecisions>

export function useBeforeSessionClose() {
  const host = usePluginHost()

  async function withDecisions<T>(
    targets: readonly SessionCloseTarget[],
    options: SessionCloseOptions | undefined,
    commit: (apply: ApplyDecisions) => Promise<T>,
    removal = false,
  ): Promise<T | false> {
    const lifetime = new AbortController()
    const signal = options?.signal ? AbortSignal.any([lifetime.signal, options.signal]) : lifetime.signal
    const actions: { plugin: string; run: SessionRemovalDecisions }[] = []

    try {
      for (const item of host.items(BeforeSessionClose)) {
        if (signal.aborted) return false

        try {
          const input = { targets, signal }
          const run =
            removal && item.value.prepareRemoval
              ? await item.value.prepareRemoval(input)
              : await item.value.prepare(input)

          if (run === false) return false

          if (typeof run === "function") {
            let legacy = run
            actions.push({
              plugin: item.plugin,
              run: {
                beforeRemove() {
                  const apply = legacy
                  legacy = () => Promise.resolve(true)
                  return apply()
                },
              },
            })
          } else if (run) actions.push({ plugin: item.plugin, run })
        } catch (error) {
          if (!signal.aborted) host.fail(item.plugin, error)

          return false
        }
      }

      if (signal.aborted) return false

      if (actions.length && options?.validateBeforeActions && !(await options.validateBeforeActions(signal)))
        return false

      if (signal.aborted || options?.beginCommit?.() === false) return false

      async function apply(phase: keyof ApplyDecisions, group: readonly SessionCloseTarget[]) {
        if (phase === "beforeRemove" && signal.aborted) return false

        let accepted = true
        for (const { plugin, run } of actions) {
          try {
            if ((await run[phase]?.(group)) === false) accepted = false
          } catch (error) {
            if (!options?.signal?.aborted) host.fail(plugin, error)
            accepted = false
          }

          if (phase === "beforeRemove" && (!accepted || signal.aborted)) return false
        }

        return accepted
      }

      return await commit({
        beforeRemove: (group) => apply("beforeRemove", group),
        afterRemove: (group) => apply("afterRemove", group),
      })
    } finally {
      lifetime.abort()
    }
  }

  return {
    prepare(targets: readonly SessionCloseTarget[], options?: SessionCloseOptions) {
      return withDecisions(targets, options, (apply) => apply.beforeRemove(targets))
    },
    withRemovalDecisions<T>(
      targets: readonly SessionCloseTarget[],
      options: SessionCloseOptions | undefined,
      commit: (apply: ApplyDecisions) => Promise<T>,
    ) {
      return withDecisions(targets, options, commit, true)
    },
    async requiresTree(target: SessionCloseTarget, signal: AbortSignal) {
      for (const { value } of host.items(BeforeSessionClose)) {
        signal.throwIfAborted()

        if (!value.requiresTree || (await value.requiresTree(target, signal))) return true
      }

      return false
    },
  }
}
