import { BeforeSessionClose, type SessionCloseTarget } from "@opencode/plugin/gui/builtin"
import { usePluginHost } from "./host"

export type SessionCloseOptions = {
  signal?: AbortSignal
  validateBeforeActions?: (signal: AbortSignal) => Promise<boolean>
  beginCommit?: () => boolean
}

export function useBeforeSessionClose() {
  const host = usePluginHost()

  const prepare = async (targets: readonly SessionCloseTarget[], options?: SessionCloseOptions) => {
    const lifetime = new AbortController()
    const signal = options?.signal ? AbortSignal.any([lifetime.signal, options.signal]) : lifetime.signal
    const actions: { plugin: string; run: () => Promise<boolean> }[] = []

    try {
      for (const item of host.items(BeforeSessionClose)) {
        if (signal.aborted) return false

        try {
          const run = await item.value.prepare({ targets, signal })

          if (run === false) return false

          if (run) actions.push({ plugin: item.plugin, run })
        } catch (error) {
          if (!signal.aborted) host.fail(item.plugin, error)

          return false
        }
      }

      if (signal.aborted) return false

      if (actions.length && options?.validateBeforeActions && !(await options.validateBeforeActions(signal)))
        return false

      if (signal.aborted || options?.beginCommit?.() === false) return false

      for (const { plugin, run } of actions) {
        try {
          if (signal.aborted || !(await run())) return false
        } catch (error) {
          if (!signal.aborted) host.fail(plugin, error)

          return false
        }
      }

      return !signal.aborted
    } finally {
      lifetime.abort()
    }
  }

  return {
    prepare,
    async requiresTree(target: SessionCloseTarget, signal: AbortSignal) {
      for (const { value } of host.items(BeforeSessionClose)) {
        signal.throwIfAborted()

        if (!value.requiresTree || (await value.requiresTree(target, signal))) return true
      }

      return false
    },
  }
}
