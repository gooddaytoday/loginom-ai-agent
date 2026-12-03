import type { ConversationSkillDraft } from "@loginom-ai-agent/loginom-agent/conversation-skill"
import {
  skillArchiveLimit,
  skillDescriptionLimit,
  skillFileLimit,
  skillNameLimit,
  SkillSaveIntent,
  type SkillSnapshot,
} from "@loginom-ai-agent/loginom-agent/own-skills"
import { usePlugin } from "@opencode/plugin/gui"
import { Checkbox } from "@opencode/ui/checkbox"
import { builtinContext } from "@opencode/plugin/gui/builtin"
import { Schema } from "effect"
import { createMemo, createResource, createSignal, For, Index, onCleanup, Show } from "solid-js"
import {
  canSave,
  conversationSkillForm,
  readSkillSelection,
  skillForm,
  transitionSkill,
  type FormEvent,
  type SkillAction,
  type SkillForm,
} from "./catalog-machine"
import { useCatalogProfile } from "./catalog-profile"
import { ConversationSkillPicker } from "./conversation-skill-picker"
import { ConversationSkillReview } from "./conversation-skill-review"
import type definition from "./index"

const sameSave = Schema.toEquivalence(SkillSaveIntent)
const versionConflict = Schema.is(Schema.Struct({ type: Schema.Literals(["missing", "stale"]) }))

const field = "w-full rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-01 px-3 py-2 text-sm"

export default function NewSkillPage(props: { fromConversation?: ConversationSkillDraft }) {
  const ctx = usePlugin<typeof definition>()
  const router = builtinContext(ctx).router
  const profile = useCatalogProfile()
  const id = () => new URLSearchParams(router.path().split("?")[1]).get("edit")

  function goBack() {
    router.openPage("catalog", new URLSearchParams({ tab: "mine" }))
  }

  const [entry] = createResource(
    () => {
      const current = id()
      const server = profile.server()
      if (current && server) return { id: current, server }
    },
    ({ server, id }) => profile.request(server, ({ rpc, options }) => rpc.read({ id }, options)).catch(() => undefined),
  )

  return (
    <Show
      when={id()}
      fallback={<SkillFormPage profile={profile} goBack={goBack} fromConversation={props.fromConversation} />}
    >
      <Show
        when={!entry.loading && entry()}
        keyed
        fallback={
          <div class="mx-auto flex w-full max-w-6xl flex-col items-start gap-4 px-4 py-6 sm:px-8 sm:py-8">
            <ctx.ui.Button onClick={goBack}>{ctx.t("catalog.tab.mine")}</ctx.ui.Button>
            <p role="status">{ctx.t(entry.loading ? "catalog.own.reading" : "catalog.own.unavailable")}</p>
          </div>
        }
      >
        {(initial) => <SkillFormPage profile={profile} goBack={goBack} initial={initial} />}
      </Show>
    </Show>
  )
}

function SkillFormPage(props: {
  profile: ReturnType<typeof useCatalogProfile>
  goBack: () => void
  initial?: SkillSnapshot
  fromConversation?: ConversationSkillDraft
}) {
  const ctx = usePlugin<typeof definition>()
  const { t, ui } = ctx
  const { profile, initial, goBack } = props
  // getRandomValues is available on the plain HTTP origins used for LAN connections.

  const request = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("")

  let submitted: typeof SkillSaveIntent.Type | undefined
  let revision = 0

  const conversation = initial?.origin === "conversation" ? initial.draft : props.fromConversation
  const [form, setForm] = createSignal(
    conversation
      ? conversationSkillForm(conversation)
      : skillForm(initial?.origin === "file" ? "file" : "scratch", initial?.draft, initial?.accepted),
  )

  const sources: readonly SkillForm["source"][] = ["conversation", "scratch", "file"]
  const [conversationTitle, setConversationTitle] = createSignal<string>()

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

  const blocked = () => initial?.blocked ?? profile.inventory()?.importAvailable === false
  let reading: AbortController | undefined
  onCleanup(() => reading?.abort())

  function dispatch(event: FormEvent) {
    setForm((current) => transitionSkill(current, event))
  }

  function chooseSource(source: SkillForm["source"]) {
    if (form().source === source) return

    reading?.abort()

    setConversationTitle(undefined)

    if (source === "conversation" && props.fromConversation) {
      dispatch({ type: "conversation", draft: props.fromConversation })
      return
    }

    dispatch({ type: "source", source })
  }

  async function read(files: FileList | null, directory: boolean) {
    if (!files?.length) return
    reading?.abort()
    const task = new AbortController()
    reading = task
    dispatch({ type: "read" })

    try {
      const server = profile.server()
      const file = files[0]
      if (!directory && file && /\.(?:zip|loginom-skill)$/iu.test(file.name)) {
        if (file.size > skillArchiveLimit) throw new Error("Skill archive exceeds the size limit")
        const content = new Uint8Array(await file.arrayBuffer()).toBase64()
        const draft = await profile.request(
          server,
          ({ rpc, options }) => rpc.inspectArchive({ content }, options),
          task.signal,
        )
        if (!task.signal.aborted) dispatch({ type: "read-done", draft, skipped: [] })
        return
      }

      const { skipped, ...input } = await readSkillSelection(Array.from(files), directory)
      task.signal.throwIfAborted()

      const draft = await profile.request(server, ({ rpc, options }) => rpc.inspect(input, options), task.signal)

      if (!task.signal.aborted) dispatch({ type: "read-done", draft, skipped })
    } catch {
      if (!task.signal.aborted) dispatch({ type: "read-failed" })
    }
  }

  const accepted = () => {
    const current = form()

    return "accepted" in current && current.accepted
  }

  const mayTry = () =>
    canSave(form()) &&
    (initial
      ? !initial.blocked
      : form().source === "file"
        ? !blocked()
        : profile.inventory()?.scratchAvailable === true) &&
    (form().source !== "file" || accepted())

  async function save(action?: SkillAction) {
    const current = form()

    if (!("draft" in current) || !canSave(current) || (action && action !== "disable" && !mayTry())) return
    dispatch({ type: "save" })
    const server = profile.server()

    try {
      const updated = await profile.request(server, ({ rpc, options }) => {
        if (initial) {
          const { name, description, instructions } = current.draft
          return rpc.update(
            {
              id: initial.id,
              version: initial.version,
              name,
              description,
              instructions,
              files: current.draft.files,
              ...(action ? { use: { action, accept: accepted() } } : {}),
            },
            options,
          )
        }

        const intent = { origin: current.source, draft: current.draft }
        const saveIntent = action && action !== "disable" ? { ...intent, use: { action, accept: accepted() } } : intent

        if (!submitted || !sameSave(submitted, saveIntent)) {
          revision += 1
          submitted = saveIntent
        }
        return rpc.create({ request, revision, ...saveIntent }, options)
      })

      if (profile.signal.aborted) return

      if (action === "try") {
        dispatch({ type: "saved" })
        profile.trySkill(server, updated)

        return
      }

      goBack()
    } catch (error) {
      if (!profile.signal.aborted) dispatch({ type: "save-failed", stale: !!initial && versionConflict(error) })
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
          <h1 class="text-20-medium">{initial?.name ?? t("catalog.own.new")}</h1>
          <p class="text-sm text-v2-text-text-muted">{t("catalog.own.intro")}</p>
        </header>
        <Show when={!initial}>
          <div role="group" aria-label={t("catalog.own.source")} class="flex flex-wrap gap-2">
            <For each={sources}>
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
        </Show>

        <div class="grid items-start gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div class="flex min-w-0 flex-col gap-4 rounded-lg border border-v2-border-border-muted bg-v2-background-bg-layer-01 p-4 sm:p-5">
            <Show when={!initial && form().source === "file"}>
              <Show when={!blocked()} fallback={<p role="status">{t("catalog.own.importBlocked")}</p>}>
                <p class="text-sm text-v2-text-text-muted">{t("catalog.own.onlyText")}</p>
                <div class="flex flex-col gap-3 text-sm">
                  <label class="flex flex-col gap-1">
                    {t("catalog.own.pickFile")}
                    <input
                      class={field}
                      type="file"
                      accept=".md,.zip,.loginom-skill"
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
            <Show when={form().source === "conversation" && !draft()}>
              <ConversationSkillPicker
                profileServer={profile.server()}
                openDraft={(draft, title) => {
                  setConversationTitle(title)
                  dispatch({ type: "conversation", draft })
                }}
              />
            </Show>
            <Show when={draft() && (initial || form().source !== "file" || !blocked())}>
              <form
                class="flex flex-col gap-4 text-sm"
                onSubmit={(event) => {
                  event.preventDefault()
                  void save()
                }}
              >
                <Show when={form().source === "file"}>
                  <p class="rounded-md bg-v2-background-bg-layer-02 p-3">
                    {t("catalog.own.importNotice")}
                    <Show when={initial}> {t("catalog.own.keepsOrigin")}</Show>
                  </p>
                </Show>
                <Show when={form().source === "conversation"}>
                  <p class="rounded-md bg-v2-background-bg-layer-02 p-3">
                    <Show when={conversationTitle()} fallback={t("conversationSkill.reviewNotice")}>
                      {(title) => t("conversationSkill.generatedNotice", { title: title() })}
                    </Show>
                  </p>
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
                    <Index each={draft()?.files}>
                      {(file, index) => (
                        <li class="break-words">
                          <details>
                            <summary>
                              <Show when={initial}>{index + 1}. </Show>
                              {file().path}
                            </summary>
                            <Show
                              when={initial}
                              fallback={
                                <pre class="mt-1 max-h-40 overflow-auto whitespace-pre-wrap">{file().text}</pre>
                              }
                            >
                              <textarea
                                aria-label={t("catalog.own.referenceContents", { path: file().path })}
                                class={field}
                                rows={4}
                                maxLength={skillFileLimit}
                                value={file().text}
                                disabled={locked()}
                                onInput={(event) =>
                                  dispatch({
                                    type: "edit-reference",
                                    index,
                                    text: event.currentTarget.value,
                                  })
                                }
                              />
                              <ui.Button
                                type="button"
                                disabled={locked()}
                                onClick={() => dispatch({ type: "remove-reference", index })}
                              >
                                {t("catalog.own.removeReference")}
                              </ui.Button>
                            </Show>
                          </details>
                        </li>
                      )}
                    </Index>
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
                <Show when={form().issue === "stale"}>
                  <p role="alert">{t("catalog.own.stale")}</p>
                </Show>
                <Show when={form().source === "file" && !initial?.accepted && !blocked()}>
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
                    {t(saving() ? "catalog.own.saving" : initial ? "catalog.own.saveChanges" : "catalog.own.save")}
                  </ui.Button>
                  <ui.Button type="button" disabled={!mayTry()} onClick={() => void save("try")}>
                    {t("catalog.own.try")}
                  </ui.Button>
                  <ui.Button
                    type="button"
                    disabled={initial?.status === "enabled" ? !canSave(form()) : !mayTry()}
                    onClick={() => void save(initial?.status === "enabled" ? "disable" : "enable")}
                  >
                    {t(initial?.status === "enabled" ? "catalog.own.disable" : "catalog.own.enable")}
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
                {t(
                  initial?.blocked ? "catalog.own.status.blocked" : `catalog.own.status.${initial?.status ?? "draft"}`,
                )}
              </span>
            </div>
            <p class="font-medium">{draft()?.name || t("catalog.own.name")}</p>
            <p class="text-v2-text-text-muted">{draft()?.description || t("catalog.own.description")}</p>
            <Show when={initial}>
              {(skill) => (
                <p class="text-xs text-v2-text-text-muted" title={skill().version}>
                  {t("catalog.own.version", { version: skill().version.slice(0, 12) })}
                </p>
              )}
            </Show>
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
