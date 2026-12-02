import { usePlugin } from "@opencode/plugin/gui"
import { uuid } from "@opencode/util/uuid"
import { createSignal, Show } from "solid-js"
import { DocumentationFormats } from "./documentation-formats"
import { initial } from "./documentation-machine"
import type definition from "./index"
import { instructionsLimit, nameLimit, summaryLimit, type OwnAction } from "./own-actions"

const field = "w-full rounded-md border border-border-weak-base bg-background-base px-3 py-2 text-sm"

export default function OwnActionPage(props: { id?: string; close: () => void; run: (action: OwnAction) => void }) {
  const ctx = usePlugin<typeof definition>()
  const { t, ui } = ctx
  const store = ctx.stores.ownActions
  const id = props.id
  const existing = store.value.actions.find((action) => action.id === id)
  const unavailable = () => id !== undefined && !store.value.actions.some((action) => action.id === id)
  const [name, setName] = createSignal(existing?.name ?? "")
  const [summary, setSummary] = createSignal(existing?.summary ?? "")
  const [formats, setFormats] = createSignal(existing?.formats ?? initial.form.formats)
  const [instructions, setInstructions] = createSignal(existing?.instructions ?? "")
  const valid = () => !!name().trim() && formats().length > 0

  function save(event: SubmitEvent) {
    event.preventDefault()

    if (!valid() || unavailable()) return

    const action = {
      id: id ?? uuid(),
      name: name().trim(),
      summary: summary().trim(),
      formats: [...formats()],
      instructions: instructions().trim(),
    }

    store.update((draft) => {
      if (id === undefined) draft.actions.push(action)
      else draft.actions = draft.actions.map((entry) => (entry.id === id ? action : entry))
    })
    props.close()
  }

  return (
    <div class="min-h-0 flex-1 overflow-y-auto">
      <section class="mx-auto flex w-full max-w-4xl flex-col gap-5 px-4 py-6 sm:px-8 sm:py-8">
        <div>
          <ui.Button onClick={props.close}>{t("catalog.tab.mine")}</ui.Button>
        </div>
        <Show when={!unavailable()} fallback={<p role="status">{t("catalog.action.missing")}</p>}>
          <header class="flex flex-col gap-2">
            <p class="text-sm text-text-weak">{t("catalog.action.base")}</p>
            <h1 class="text-20-medium break-words text-text-strong">{existing?.name ?? t("catalog.action.new")}</h1>
            <p class="text-sm text-text-weak">{t("catalog.action.intro")}</p>
          </header>
          <div class="grid items-start gap-4 md:grid-cols-[3fr_2fr]">
            <form onSubmit={save} class="flex min-w-0 flex-col gap-4 rounded-lg border border-border-weak-base p-4">
              <label class="flex flex-col gap-2">
                {t("catalog.action.name")}
                <input
                  class={field}
                  required
                  maxLength={nameLimit}
                  value={name()}
                  onInput={(event) => setName(event.currentTarget.value)}
                />
              </label>
              <label class="flex flex-col gap-2">
                {t("catalog.action.summary")}
                <input
                  class={field}
                  maxLength={summaryLimit}
                  value={summary()}
                  onInput={(event) => setSummary(event.currentTarget.value)}
                />
              </label>
              <DocumentationFormats selected={formats()} change={setFormats} />
              <label class="flex flex-col gap-2">
                {t("docs.customLabel")}
                <textarea
                  class={field}
                  rows="4"
                  maxLength={instructionsLimit}
                  value={instructions()}
                  onInput={(event) => setInstructions(event.currentTarget.value)}
                />
              </label>
              <p class="text-xs text-text-weak">{t("catalog.action.instructionsHint")}</p>
              <div class="flex flex-wrap gap-2">
                <ui.Button type="submit" variant="contrast" disabled={!valid()}>
                  {t(existing ? "catalog.action.saveChanges" : "catalog.action.save")}
                </ui.Button>
                <Show when={existing}>
                  {(action) => (
                    <ui.Button type="button" onClick={() => props.run(action())}>
                      {t("catalog.use.action")}
                    </ui.Button>
                  )}
                </Show>
              </div>
            </form>
            <aside class="flex min-w-0 flex-col gap-2 break-words rounded-lg border border-border-weak-base p-4 text-sm">
              <h2 class="text-16-medium">{name().trim() || t("catalog.action.preview")}</h2>
              <Show when={summary().trim()}>
                <p>{summary().trim()}</p>
              </Show>
              <h3 class="font-semibold">{t("docs.can")}</h3>
              <p>{t("docs.canBody")}</p>
              <h3 class="font-semibold">{t("docs.cannot")}</h3>
              <p>{t("docs.cannotBody")}</p>
            </aside>
          </div>
        </Show>
      </section>
    </div>
  )
}
