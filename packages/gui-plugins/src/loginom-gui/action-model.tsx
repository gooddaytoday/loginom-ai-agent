import { createLatest, usePlugin, type ServerRef } from "@opencode/plugin/gui"
import type { ComposerSlotInput } from "@opencode/plugin/gui/builtin"
import { createSignal, For, Show, type Accessor } from "solid-js"
import type definition from "./index"

export type ActionModelPreference = Pick<ComposerSlotInput, "server" | "model">

const modelKey = (model: { providerID: string; id: string }) => `${model.providerID}/${model.id}`

export function createActionModels(
  server: Accessor<ServerRef | false | undefined>,
  preference: Accessor<ActionModelPreference | undefined>,
) {
  const [choice, setChoice] = createSignal<{ server: string; key: string }>()

  const models = createLatest(server, async (target, signal) => {
    const result = await target.client.model.list(
      { types: ["chat"] },
      { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) },
    )

    return { server: target.id, entries: result.data }
  })

  const options = () => {
    const latest = models.latest
    const target = server()

    if (target && latest?.server === target.id && !models.loading && !models.error) return latest.entries
  }

  return {
    options,
    loading: () => models.loading,
    current() {
      const explicit = choice()
      const preferred = preference()
      const target = server()

      if (!target) return

      if (explicit?.server === target.id) return options()?.find((entry) => modelKey(entry) === explicit.key)

      if (preferred?.server !== target.id) return

      const model = preferred.model

      return model && options()?.find((entry) => entry.id === model.modelID && entry.providerID === model.providerID)
    },
    select(key: string) {
      const target = server()

      if (target && options()?.some((entry) => modelKey(entry) === key)) setChoice({ server: target.id, key })
    },
    reset: () => setChoice(undefined),
  }
}

export function ActionModelPicker(props: { models: ReturnType<typeof createActionModels> }) {
  const { t } = usePlugin<typeof definition>()
  const [editing, setEditing] = createSignal(false)

  const value = () => {
    const model = props.models.current()

    return model ? modelKey(model) : ""
  }

  return (
    <Show
      when={!editing() && props.models.current()}
      fallback={
        <label class="flex flex-col gap-2">
          {t("docs.model")}
          <select
            class="rounded border border-border-base bg-background-base p-2"
            value={value()}
            ref={(element) => {
              if (editing()) queueMicrotask(() => element.focus())
            }}
            onChange={(event) => {
              props.models.select(event.currentTarget.value)
              setEditing(false)
            }}
          >
            <option value="" disabled>
              {t(props.models.loading() ? "docs.modelLoading" : props.models.options()?.length ? "docs.chooseModel" : "docs.noModel")}
            </option>
            <For each={props.models.options()}>
              {(entry) => <option value={modelKey(entry)}>{entry.name} · {entry.providerID}</option>}
            </For>
          </select>
        </label>
      }
    >
      {(model) => (
        <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span>{t("docs.model")}</span>
          <span class="break-words font-medium">{model().name}</span>
          <button type="button" class="rounded-sm underline" onClick={() => setEditing(true)}>
            {t("docs.changeModel")}
          </button>
        </div>
      )}
    </Show>
  )
}
