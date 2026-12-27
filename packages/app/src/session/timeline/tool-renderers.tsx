import type { JsonValue, SessionMessageInfo } from "@opencode/client/promise"
import { ToolRenderer, type ToolProjectionCall, type ToolRendererProps } from "@opencode/plugin/gui/builtin"
import type { ToolRenderContribution, ToolRenderers, ToolSeparation } from "@opencode/session-ui/context"
import { Predicate } from "effect"
import { createMemo, For, mergeProps } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { usePluginHost, type Item } from "@/runtime/plugin/host"
import { callKey, retriedCalls } from "./retried-calls"
import { useManagedNavigationConnection } from "@/runtime/plugin/navigation"
import { Contribution } from "@/runtime/plugin/render"

type RendererEntry = {
  renderer: ToolRenderContribution
  separate: boolean
  matches?: ToolRenderer["matches"]
  project?: ToolRenderer["project"]
  activity?: ToolRenderer["activity"]
}

function localizedGroup(group: JsonValue | undefined, locale: string, legacySummary?: string) {
  if (!Predicate.isObject(group) || Array.isArray(group)) return

  const translations = group.translations

  if (Predicate.isObject(translations) && !Array.isArray(translations)) {
    const summary = translations[locale]

    if (Predicate.isString(summary) && summary) return summary === group.summary ? undefined : { ...group, summary }
  }

  if (!legacySummary || !Predicate.isString(group.formID) || !group.formID) return

  if (!Predicate.isString(group.summary) || !group.summary || group.summary === legacySummary) return

  return { ...group, summary: legacySummary }
}

// OpenCode's own calls whose row would only say that work went on.
const silent = new Set(["todowrite", "read", "list", "glob", "grep", "skill", "shell", "execute"])

const projectionKey = (messageID: string, callID: string) => JSON.stringify([messageID, callID])

export function createToolRenderers(
  messages?: () => readonly SessionMessageInfo[],
  sessionKey?: () => string | undefined,
): ToolRenderers {
  const host = usePluginHost()
  const language = useLanguage()
  // Plain words instead of tool names belong to the product, whose conversations run on the managed connection.
  const managed = useManagedNavigationConnection()
  const wrapped = new WeakMap<Item<ToolRenderer>, ToolRenderContribution>()

  const items = createMemo(() => {
    const byTool = new Map<string, RendererEntry>()
    const prefixes: { prefix: string; entry: RendererEntry }[] = []

    for (const item of host.items(ToolRenderer)) {
      const name = item.value.tool
      // A new status gives a failed renderer a fresh error boundary.

      const wrap = (draw: ToolRenderer["render"]): ToolRenderContribution["render"] =>
        (props, fallback) => (
          <For each={[props.status]}>
            {() => (
              <Contribution plugin={item.plugin} fallback={fallback}>
                {() =>
                  draw(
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
        )

      const renderer =
        wrapped.get(item) ??
        ({
          get title() {
            return item.value.title
          },
          get handlesFailure() {
            return item.value.handlesFailure
          },
          render: wrap((props) => item.value.render(props)),
          renderBeforeError: item.value.renderBeforeError && wrap((props) => item.value.renderBeforeError?.(props)),
        } satisfies ToolRenderContribution)

      wrapped.set(item, renderer)

      const entry = {
        renderer,
        separate: item.value.separate === true,
        matches: item.value.matches,
        project: item.value.project,
        activity: item.value.activity,
      }

      if (name.endsWith("*")) prefixes.push({ prefix: name.slice(0, -1), entry })
      else byTool.set(name, entry)
    }

    prefixes.sort((a, b) => b.prefix.length - a.prefix.length)

    const findEntry = (name: string, matches: (entry: RendererEntry) => boolean) => {
      const exact = byTool.get(name)

      if (exact && matches(exact)) return exact

      return prefixes.find(({ prefix, entry }) => name.startsWith(prefix) && matches(entry))?.entry
    }

    const find = (
      name: string,
      status: ToolRendererProps["status"],
      metadata: ToolRendererProps["metadata"],
      stopped?: boolean,
    ) => findEntry(name, (entry) => entry.matches?.(status, metadata, stopped) !== false)

    const entries = [...byTool.values(), ...prefixes.map(({ entry }) => entry)]
    const hasSeparate = entries.some(({ separate }) => separate)
    const hasProjection = entries.some(({ project }) => project)

    const separate: ToolSeparation | undefined = hasSeparate
      ? { has: (name, status, metadata, stopped) => find(name, status, metadata, stopped)?.separate === true }
      : undefined

    const project = (messages: SessionMessageInfo[]) => {
      const locale = language.locale()
      const legacyRepeatSummary = locale === "en" ? language.t("session.timeline.legacyRepeatSummary") : undefined

      const localize = (tool: string, group: JsonValue | undefined) =>
        localizedGroup(group, locale, tool.startsWith("loginom_") ? legacyRepeatSummary : undefined)

      const groups = new Map<string, NonNullable<ReturnType<typeof localizedGroup>>>()
      const byRenderer = new Map<RendererEntry, ToolProjectionCall[]>()

      for (const message of messages) {
        if (message.type !== "assistant") continue

        for (const call of message.content) {
          if (call.type !== "tool" || call.state.status === "streaming") continue
          const group = localize(call.name, call.state.metadata?.timelineGroup)
          if (group) groups.set(projectionKey(message.id, call.id), group)
          if (!hasProjection || call.state.status === "running") continue

          // A projection can supply the metadata required to render an older call.
          const entry = find(call.name, call.state.status, call.state.metadata ?? {}) ??
            findEntry(call.name, (entry) => entry.project !== undefined)

          if (!entry?.project) continue

          const selected = { key: projectionKey(message.id, call.id), call }
          const calls = byRenderer.get(entry)

          if (calls) calls.push(selected)
          else byRenderer.set(entry, [selected])
        }
      }

      const display = new Map<string, Record<string, JsonValue> | null>()

      for (const [entry, calls] of byRenderer) {
        try {
          const changes = entry.project?.(calls)

          for (const { key } of calls) {
            const change = changes?.get(key)

            if (change !== undefined) display.set(key, change)
          }
        } catch {
          // A failing contribution leaves its original transcript visible.
        }
      }

      if (!display.size && !groups.size) return messages

      return messages.map((message): SessionMessageInfo => {
        if (message.type !== "assistant") return message

        const content = message.content.flatMap((part): typeof message.content => {
          if (part.type !== "tool" || part.state.status === "streaming") return [part]

          const key = projectionKey(message.id, part.id)
          const edit = display.get(key)
          if (edit === null) return []

          const group = edit?.timelineGroup === undefined ? groups.get(key) : localize(part.name, edit.timelineGroup)
          if (edit === undefined && group === undefined) return [part]

          const metadata = { ...part.state.metadata, ...edit, ...(group && { timelineGroup: group }) }
          return [{ ...part, state: { ...part.state, metadata } }]
        })

        return content.length === message.content.length && content.every((part, index) => part === message.content[index])
          ? message
          : { ...message, content }
      })
    }

    // A plain-words namer speaks for a call whether or not its renderer draws it.
    const activity = entries.some((entry) => entry.activity)
      ? (call: Parameters<NonNullable<ToolRenderers["activity"]>>[0]) =>
          findEntry(call.tool, (entry) => entry.activity !== undefined)?.activity?.(call)
      : undefined

    return { find, separate, project, activity, hasRenderers: byTool.size > 0 || prefixes.length > 0 }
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
    separate: () => {
      const separate = items().separate
      const activity = items().activity

      if (!separate || !activity || !managed()) return separate

      // A failure the agent gets past on its own joins its neighbours as one quiet line.
      const soft = retriedCalls(messages?.() ?? [])
      const retried: NonNullable<ToolSeparation["retried"]> = (metadata) => soft.get(callKey(metadata))

      // A card drawn by a renderer of its own, such as a connection or a skill, may wait for the person.
      const card = (tool: string, status: ToolRendererProps["status"], metadata: ToolRendererProps["metadata"]) => {
        const chosen = items().find(tool, status, metadata)

        return chosen !== undefined && !chosen.activity
      }

      // The product's live line says what is under way, so a call gets a row only once it has something to tell.
      const quiet: NonNullable<ToolSeparation["quiet"]> = (call) => {
        if (card(call.name, call.state.status, call.state.status === "streaming" ? {} : (call.state.metadata ?? {})))
          return false

        if (call.state.status === "streaming" || call.state.status === "running") return call.name !== "question"

        // The product sent this terminal command back to the model by itself; nothing failed that a person could mend.
        if (call.state.status === "error") return call.state.metadata?.loginomDataCommand === true

        if (call.state.status !== "completed") return false

        if (silent.has(call.name)) return true

        return activity({ tool: call.name, input: call.state.input, metadata: call.state.metadata ?? {}, running: false })
          ?.quiet === true
      }

      return {
        has: (tool, status, metadata, stopped) =>
          separate.has(tool, status, metadata, stopped) &&
          !(status === "error" && retried(metadata ?? {})) &&
          (card(tool, status, metadata) ||
            (status !== "running" &&
              status !== "streaming" &&
              // A finished call that says nothing joins its neighbours instead of standing on a row of its own.
              !(status === "completed" &&
                activity({ tool, input: {}, metadata: metadata ?? {}, running: false })?.quiet === true))),
        quiet,
        retried,
      }
    },
    get activity() {
      return managed() ? items().activity : undefined
    },
    project: (messages) => items().project(messages),
  }
}
