import type { SessionMessageInfo } from "@opencode/client/promise"
import { ToolRenderer, type ToolRendererProps } from "@opencode/plugin/gui/builtin"
import type { ToolRenderContribution, ToolRenderers, ToolSeparation } from "@opencode/session-ui/context"
import { createMemo, For, mergeProps } from "solid-js"
import { usePluginHost, type Item } from "@/runtime/plugin/host"
import { Contribution } from "@/runtime/plugin/render"

type RendererEntry = {
  renderer: ToolRenderContribution
  separate: boolean
  matches?: ToolRenderer["matches"]
}

export function createToolRenderers(
  messages?: () => readonly SessionMessageInfo[],
  sessionKey?: () => string | undefined,
): ToolRenderers {
  const host = usePluginHost()
  const wrapped = new WeakMap<Item<ToolRenderer>, ToolRenderContribution>()

  const items = createMemo(() => {
    const byTool = new Map<string, RendererEntry>()
    const prefixes: { prefix: string; entry: RendererEntry }[] = []

    for (const item of host.items(ToolRenderer)) {
      const name = item.value.tool

      const renderer =
        wrapped.get(item) ??
        ({
          get title() {
            return item.value.title
          },
          get handlesFailure() {
            return item.value.handlesFailure
          },
          // A new status gives a failed renderer a fresh error boundary.
          render: (props, fallback) => (
            <For each={[props.status]}>
              {() => (
                <Contribution plugin={item.plugin} fallback={fallback}>
                  {() =>
                    item.value.render(
                      mergeProps(props, {
                        get sessionKey() {
                          return sessionKey?.()
                        },
                        get title() {
                          return item.value.title
                        },
                        get latest() {
                          const turn = latest()
                          const call = props.call

                          return !!call && call.turnID === turn.turnID && turn.calls.get(props.tool) === call.toolCallID
                        },
                      }),
                    )
                  }
                </Contribution>
              )}
            </For>
          ),
        } satisfies ToolRenderContribution)

      wrapped.set(item, renderer)
      const entry = { renderer, separate: item.value.separate === true, matches: item.value.matches }

      if (name.endsWith("*")) prefixes.push({ prefix: name.slice(0, -1), entry })
      else byTool.set(name, entry)
    }

    prefixes.sort((a, b) => b.prefix.length - a.prefix.length)

    const find = (
      name: string,
      status: ToolRendererProps["status"],
      metadata: ToolRendererProps["metadata"],
      stopped?: boolean,
    ) => {
      const exact = byTool.get(name)

      if (exact && exact.matches?.(status, metadata, stopped) !== false) return exact

      return prefixes.find(
        ({ prefix, entry }) => name.startsWith(prefix) && entry.matches?.(status, metadata, stopped) !== false,
      )?.entry
    }

    const hasSeparate = [...byTool.values(), ...prefixes.map(({ entry }) => entry)].some(({ separate }) => separate)

    const separate: ToolSeparation | undefined = hasSeparate
      ? { has: (name, status, metadata, stopped) => find(name, status, metadata, stopped)?.separate === true }
      : undefined

    return { find, separate, hasRenderers: byTool.size > 0 || prefixes.length > 0 }
  })

  const latest = createMemo(() => {
    const calls = new Map<string, string>()

    if (!items().hasRenderers) return { calls, turnID: undefined }
    const history = messages?.() ?? []

    for (let index = history.length - 1; index >= 0; index--) {
      const message = history[index]

      if (message?.type === "user" || message?.type === "synthetic") return { calls, turnID: message.id }

      if (message?.type !== "assistant") continue

      for (let index = message.content.length - 1; index >= 0; index--) {
        const part = message.content[index]

        if (part?.type === "tool" && !calls.has(part.name)) calls.set(part.name, part.id)
      }
    }

    return { calls, turnID: undefined }
  })

  return {
    find: (name, status, metadata, stopped) => items().find(name, status, metadata, stopped)?.renderer,
    separate: () => items().separate,
  }
}
