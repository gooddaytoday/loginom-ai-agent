import type { ConversationSkillDraft } from "@loginom-ai-agent/loginom-agent/conversation-skill"
import { skillDescriptionLimit, skillNameLimit, SkillSaveIntent } from "@loginom-ai-agent/loginom-agent/own-skills"
import { usePlugin } from "@opencode/plugin/gui"
import { Checkbox } from "@opencode/ui/checkbox"
import { builtinContext } from "@opencode/plugin/gui/builtin"
import { Schema } from "effect"
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import {
  canSave,
  conversationSkillForm,
  readSkillSelection,
  skillForm,
  transitionSkill,
  type FormEvent,
  type SkillForm,
} from "./catalog-machine"
import { useCatalogProfile } from "./catalog-profile"
import { ConversationSkillReview } from "./conversation-skill-review"
import type definition from "./index"

const sameSave = Schema.toEquivalence(SkillSaveIntent)

const field = "w-full rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-3 py-2 text-sm"

export default function NewSkillPage(props: { fromConversation?: ConversationSkillDraft }) {
  const ctx = usePlugin<typeof definition>()
  const { t, ui } = ctx
  const profile = useCatalogProfile()
  // getRandomValues is available on the plain HTTP origins used for LAN connections.

  const request = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("")

  let submitted: typeof SkillSaveIntent.Type | undefined
  let revision = 0

  const [form, setForm] = createSignal(props.fromConversation ? conversationSkillForm(props.fromConversation) : skillForm())

  const sources = (): readonly SkillForm["source"][] =>
    props.fromConversation ? ["conversation", "scratch", "file"] : ["scratch", "file"]

  const draft = createMemo(() => {
    const current = form()

    return "draft" in current ? current.draft : undefined
  })

  const saving = () => {
    const current = form()

    return "saving" in current && current.saving
  }

  const locked = () => {
    const current = form()

    return "saving" in current && (current.saving || current.saved === true)
  }

  const importing = () => {
    const current = form()

    return current.source === "file" && current.phase === "reading"
  }

  const blocked = () => profile.inventory()?.importAvailable === false
  let reading: AbortController | undefined
  onCleanup(() => reading?.abort())

  function dispatch(event: FormEvent) {
    setForm((current) => transitionSkill(current, event))
  }

  function chooseSource(source: SkillForm["source"]) {
    if (form().source === source) return

    reading?.abort()

    if (source !== "conversation") return dispatch({ type: "source", source })

    const draft = props.fromConversation

    if (draft) dispatch({ type: "conversation", draft })
  }

  function goBack() {
    builtinContext(ctx).router.openPage("catalog", new URLSearchParams({ tab: "mine" }))
  }

  async function read(files: FileList | null, directory: boolean) {
    if (!files?.length) return
    reading?.abort()
    const task = new AbortController()
    reading = task
    dispatch({ type: "read" })

    try {
      const { skipped, ...input } = await readSkillSelection(Array.from(files), directory)
      task.signal.throwIfAborted()

      const draft = await profile.request(
        profile.server(),
        ({ rpc, options }) => rpc.inspect(input, options),
        task.signal,
      )

      if (!task.signal.aborted) dispatch({ type: "read-done", draft, skipped })
    } catch {
      if (!task.signal.aborted) dispatch({ type: "read-failed" })
    }
  }

  const accepted = () => {
    const current = form()

    return "accepted" in current && current.accepted
  }

  const canUse = () =>
    canSave(form()) &&
    (form().source === "file" ? !blocked() && accepted() : profile.inventory()?.scratchAvailable === true)

  async function save(action?: "enable" | "try") {
    const current = form()

    if (!("draft" in current) || !canSave(current) || (action && !canUse())) return
    dispatch({ type: "save" })
    const server = profile.server()

    try {
      const intent = {
        origin: current.source,
        draft: current.draft,
      }

      const saveIntent = action ? { ...intent, use: { action, accept: accepted() } } : intent

      if (!submitted || !sameSave(submitted, saveIntent)) {
        revision += 1
        submitted = saveIntent
      }

      const input = { request, revision, ...saveIntent }

      const updated = await profile.request(server, ({ rpc, options }) => rpc.create(input, options))

      if (profile.signal.aborted) return

      if (action === "try") {
        dispatch({ type: "saved" })
        profile.trySkill(server, updated)

        return
      }

      goBack()
    } catch {
      if (!profile.signal.aborted) dispatch({ type: "save-failed" })
    }
  }

  return (
    <div class="min-h-0 flex-1 overflow-y-auto">
      <section class="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-6 sm:px-8 sm:py-8">
        <div>
          <ui.Button onClick={goBack} disabled={saving()}>
            {t("catalog.tab.mine")}
          </ui.Button>
        </div>
        <header class="flex flex-col gap-1">
          <h1 class="text-20-medium">{t("catalog.own.new")}</h1>
          <p class="text-sm text-v2-text-text-muted">{t("catalog.own.intro")}</p>
        </header>
        <div role="group" aria-label={t("catalog.own.source")} class="flex flex-wrap gap-2">
          <For each={sources()}>
            {(source) => (
              <button
                type="button"
                class="rounded-md border border-v2-border-border-muted px-3 py-2 text-sm aria-pressed:bg-v2-background-bg-layer-02 aria-pressed:font-semibold"
                aria-pressed={form().source === source}
                disabled={locked()}
                onClick={() => chooseSource(source)}
              >
                {t(source === "conversation" ? "conversationSkill.source" : `catalog.own.${source}`)}
              </button>
            )}
          </For>
        </div>

        <div class="grid items-start gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div class="flex min-w-0 flex-col gap-4 rounded-lg border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-4 sm:p-5">
            <Show when={form().source === "file"}>
              <Show when={!blocked()} fallback={<p role="status">{t("catalog.own.status.blocked")}</p>}>
                <p class="text-sm text-v2-text-text-muted">{t("catalog.own.onlyText")}</p>
                <div class="flex flex-col gap-3 text-sm">
                  <label class="flex flex-col gap-1">
                    {t("catalog.own.pickFile")}
                    <input
                      class={field}
                      type="file"
                      accept=".md"
                      disabled={locked() || !profile.inventory()}
                      onChange={(event) => {
                        void read(event.currentTarget.files, false)
                        event.currentTarget.value = ""
                      }}
                    />
                  </label>
                  <label class="flex flex-col gap-1">
                    {t("catalog.own.pickFolder")}
                    <input
                      class={field}
                      type="file"
                      ref={(input) => (input.webkitdirectory = true)}
                      disabled={locked() || !profile.inventory()}
                      onChange={(event) => {
                        void read(event.currentTarget.files, true)
                        event.currentTarget.value = ""
                      }}
                    />
                  </label>
                </div>
                <Show when={importing()}>
                  <p role="status">{t("catalog.own.reading")}</p>
                </Show>
                <Show when={form().issue === "file"}>
                  <p role="alert">{t("catalog.own.invalidFile")}</p>
                </Show>
              </Show>
            </Show>
            <Show when={draft() && (form().source !== "file" || !blocked())}>
              <form
                class="flex flex-col gap-4 text-sm"
                onSubmit={(event) => {
                  event.preventDefault()
                  void save()
                }}
              >
                <Show when={form().source === "file"}>
                  <p class="rounded-md bg-v2-background-bg-layer-02 p-3">{t("catalog.own.importNotice")}</p>
                </Show>
                <Show when={form().source === "conversation"}>
                  <p class="rounded-md bg-v2-background-bg-layer-02 p-3">{t("conversationSkill.reviewNotice")}</p>
                </Show>
                <label class="flex flex-col gap-1 font-medium">
                  {t("catalog.own.name")}
                  <input
                    class={field}
                    required
                    maxLength={skillNameLimit}
                    value={draft()?.name ?? ""}
                    disabled={locked()}
                    onInput={(event) => dispatch({ type: "edit", field: "name", value: event.currentTarget.value })}
                  />
                </label>
                <label class="flex flex-col gap-1 font-medium">
                  {t("catalog.own.description")}
                  <input
                    class={field}
                    required
                    maxLength={skillDescriptionLimit}
                    value={draft()?.description ?? ""}
                    disabled={locked()}
                    onInput={(event) =>
                      dispatch({ type: "edit", field: "description", value: event.currentTarget.value })
                    }
                  />
                </label>
                <label class="flex flex-col gap-1 font-medium">
                  {t("catalog.own.instructions")}
                  <textarea
                    class={field}
                    rows={8}
                    required
                    value={draft()?.instructions ?? ""}
                    disabled={locked()}
                    onInput={(event) =>
                      dispatch({ type: "edit", field: "instructions", value: event.currentTarget.value })
                    }
                  />
                </label>
                <Show when={form().source === "conversation" && draft()}>
                  {(value) => (
                    <ConversationSkillReview
                      draft={value()}
                      disabled={saving()}
                      remove={(detail) => dispatch({ type: "remove-detail", detail })}
                    />
                  )}
                </Show>
                <Show when={draft()?.files.length}>
                  <h2 class="font-medium">{t("catalog.own.files")}</h2>
                  <ul class="flex flex-col gap-1">
                    <For each={draft()?.files}>
                      {(file) => (
                        <li class="break-words">
                          <details>
                            <summary>{file.path}</summary>
                            <pre class="mt-1 max-h-40 overflow-auto whitespace-pre-wrap">{file.text}</pre>
                          </details>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
                <Show
                  when={(() => {
                    const value = form()

                    return "skipped" in value && value.skipped.length ? value.skipped.join(", ") : undefined
                  })()}
                >
                  {(files) => <p class="break-words">{t("catalog.own.skipped", { files: files() })}</p>}
                </Show>
                <Show when={form().issue === "save"}>
                  <p role="alert">{t("catalog.own.saveFailed")}</p>
                </Show>
                <Show when={form().source === "file"}>
                  <Checkbox
                    checked={accepted()}
                    disabled={locked()}
                    onChange={(value) => dispatch({ type: "accept", value })}
                  >
                    {t("catalog.own.consent")}
                  </Checkbox>
                </Show>
                <div class="flex flex-wrap gap-2">
                  <ui.Button variant="contrast" type="submit" disabled={!canSave(form()) || !profile.inventory()}>
                    {t(saving() ? "catalog.own.saving" : "catalog.own.save")}
                  </ui.Button>
                  <ui.Button type="button" disabled={!canUse()} onClick={() => void save("try")}>
                    {t("catalog.own.try")}
                  </ui.Button>
                  <ui.Button type="button" disabled={!canUse()} onClick={() => void save("enable")}>
                    {t("catalog.own.enable")}
                  </ui.Button>
                </div>
              </form>
            </Show>
            <Show when={!profile.inventory() && !profile.loading()}>
              <p role="alert" class="text-sm">
                {t("catalog.own.unavailable")}
              </p>
            </Show>
          </div>
          <aside class="flex min-w-0 flex-col gap-3 break-words rounded-lg border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-4 text-sm sm:p-5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h2 class="text-16-medium">{t("catalog.own.preview")}</h2>
              <span class="rounded-md bg-v2-background-bg-layer-02 px-2 py-1 text-xs">
                {t("catalog.own.status.draft")}
              </span>
            </div>
            <p class="font-medium">{draft()?.name || t("catalog.own.name")}</p>
            <p class="text-v2-text-text-muted">{draft()?.description || t("catalog.own.description")}</p>
            <dl class="flex flex-col gap-2">
              <div>
                <dt class="font-medium">{t("catalog.can")}</dt>
                <dd>{t("catalog.own.can")}</dd>
              </div>
              <div>
                <dt class="font-medium">{t("catalog.cannot")}</dt>
                <dd>{t("catalog.own.cannot")}</dd>
              </div>
            </dl>
          </aside>
        </div>
      </section>
    </div>
  )
}
