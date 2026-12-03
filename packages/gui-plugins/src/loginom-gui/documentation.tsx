import { documentName, type Format } from "@loginom-ai-agent/loginom-host/runner-rpc"
import { createKeyed, createLatest, usePlugin } from "@opencode/plugin/gui"
import { getFilename } from "@opencode/util/path"
import { createMemo, createSignal, createUniqueId, For, Match, onCleanup, Show, Switch } from "solid-js"
import { PackagePicker, type PackageInput } from "./contract"
import { formats, type ChatAction } from "./documentation-run"
import { documentationDriver } from "./documentation-driver"
import { initial, view, type State } from "./documentation-machine"
import type definition from "./index"
import { profileService } from "./profile-service"

const steps = ["docs.parameters", "docs.access", "docs.execution", "docs.result"] as const

const stages = ["docs.prepare", "docs.extract", "docs.draft", "docs.save"] as const

const contents = ["brief", "detailed", "custom"] as const

export default function Documentation(props: { source?: PackageInput; onChatAction: (action: ChatAction) => void }) {
  const ctx = usePlugin<typeof definition>()
  const Button = ctx.ui.Button
  const contentHint = createUniqueId()
  const [state, write] = createSignal<State>(initial)
  const wizard = createMemo(() => view(state()))
  const { dispatch, start, stop, check, dispose } = documentationDriver(state, write)
  onCleanup(dispose)

  const server = createMemo(() => profileService(ctx))

  const picker = ctx.use(PackagePicker)
  const source = () => wizard().form.source

  const remote = () => {
    const current = source()

    if (current.kind === "loginom") return current.package
  }

  const local = () => {
    const current = source()

    if (current.kind === "local") return current
  }

  const reportNames = () => {
    const filename = remote()?.name ?? getFilename(local()?.path.trim())

    return formats.filter((format) => wizard().form.formats.includes(format)).map((format) => documentName(filename, format))
  }

  createKeyed(() => props.source, (input) => dispatch({ type: "source", source: input }))

  function chooseLocal() {
    if (remote()) dispatch({ type: "local", path: "" })

    if (ctx.desktop) void pick()
  }

  function choosePackage() {
    const current = picker()

    if (current.status !== "active") return

    current.value.open({
      id: "document-package",
      title: ctx.t("docs.action"),
      acceptsFile: true,
      chooseLocal,
      run: (source) => dispatch({ type: "source", source }),
    })
  }

  const stageLabel = (label: (typeof stages)[number]) =>
    ctx.t(label === "docs.prepare" && remote() ? "docs.readPackage" : label)

  const models = createLatest(
    () => wizard().step === 1 && server(),
    async (target, signal) => {
      const result = await target.client.model.list(
        { types: ["chat"] },
        { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) },
      )

      return { serverID: target.id, entries: result.data ?? [] }
    },
  )

  const options = () =>
    models.latest?.serverID === server()?.id && !models.loading && !models.error ? models.latest?.entries : undefined

  const model = () => options()?.find((item) => modelKey(item) === wizard().form.model)

  function modelKey(item: { providerID: string; id: string }) {
    return `${item.providerID}/${item.id}`
  }

  async function pick() {
    const previous = state()
    dispatch({ type: "pick" })

    if (state() === previous) return

    try {
      const [filename] = (await ctx.desktop?.pick({ title: ctx.t("docs.pick"), extensions: ["lgp"] })) ?? []
      dispatch({ type: "picked", path: filename })
    } catch {
      dispatch({ type: "picked", error: true })
    }
  }

  function conversation(discuss = false) {
    const run = wizard().run

    if (!run) return

    if (discuss) {
      props.onChatAction({
        ...run,
        kind: "discuss",
        files: wizard().files.map(([format]) => documentName(run.filename, format)),
      })
    }

    ctx.tabs.open({ server: run.server, id: run.sessionID }, { focus: true })
  }

  async function openReport(format: Format, file: string) {
    const current = state()

    if (current.kind !== "result" || !current.run) return

    dispatch({ type: "open", attempt: current.attempt })

    if (ctx.desktop) {
      await ctx.desktop.launch(file).catch(() => dispatch({ type: "open", attempt: current.attempt, error: true }))

      return
    }

    props.onChatAction({ ...current.run, kind: "preview", file: documentName(current.run.filename, format) })
    conversation()
  }

  return (
    <section class="mx-auto flex h-full min-h-0 w-full max-w-3xl flex-col text-text-base">
      <div class="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-8 sm:py-8">
        <h1 class="text-20-medium text-text-strong">{ctx.t("docs.title")}</h1>
        <p class="mt-2 text-text-weak">{ctx.t("docs.intro")}</p>
        <ol class="mt-6 grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label={ctx.t("docs.steps")}>
          <For each={steps}>
            {(label, index) => (
              <li
                aria-current={wizard().step === index() ? "step" : undefined}
                class="rounded-md border border-border-weak-base px-2 py-2"
                classList={{ "bg-surface-base-hover font-semibold": wizard().step === index() }}
              >
                {index() + 1}. {ctx.t(label)}
              </li>
            )}
          </For>
        </ol>
        <div class="mt-5 flex flex-col gap-5 rounded-lg border border-border-weak-base p-4 sm:p-5">
          <Switch>
            <Match when={wizard().step === 0}>
              <div class="flex flex-col gap-2">
                <Show when={remote()}>
                  {(entry) => (
                    <p class="break-words">{ctx.t("docs.fromLoginom", { name: entry().name, folder: entry().folder })}</p>
                  )}
                </Show>
                <div>
                  <Button onClick={choosePackage} disabled={picker().status !== "active"}>{ctx.t("docs.choosePackage")}</Button>
                </div>
                <Show when={local()}>
                  {(local) => (
                    <>
                      <Show when={local().name}>
                        {(name) => <p role="status">{ctx.t("docs.fromFile", { name: name() })}</p>}
                      </Show>
                      <label class="flex flex-col gap-2">
                        {ctx.t("docs.package")}
                        <input
                          class="rounded border border-border-base bg-background-base p-2"
                          value={local().path}
                          onInput={(event) => dispatch({ type: "local", path: event.currentTarget.value })}
                          placeholder={ctx.t("docs.pathHint")}
                        />
                      </label>
                      <Show when={ctx.desktop}>
                        <div>
                          <Button onClick={pick}>{ctx.t("docs.pick")}</Button>
                        </div>
                      </Show>
                    </>
                  )}
                </Show>
              </div>
              <Show when={wizard().pickFailed}>
                <p role="alert">{ctx.t("docs.pickFailed")}</p>
              </Show>
              <fieldset class="flex flex-wrap gap-4">
                <legend class="mb-2 font-semibold">{ctx.t("docs.format")}</legend>
                <For each={formats}>
                  {(format) => (
                    <label class="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={wizard().form.formats.includes(format)}
                        onChange={(event) =>
                          dispatch({
                            type: "edit",
                            form: {
                              formats: event.currentTarget.checked
                                ? [...wizard().form.formats, format]
                                : wizard().form.formats.filter((item) => item !== format),
                            },
                          })
                        }
                      />
                      {ctx.t(`docs.${format}`)}
                    </label>
                  )}
                </For>
              </fieldset>
              <fieldset class="flex flex-wrap gap-4">
                <legend class="mb-2 font-semibold">{ctx.t("docs.content")}</legend>
                <For each={contents}>
                  {(item) => {
                    const hint = `${contentHint}-${item}`

                    return (
                      <div class="flex flex-col gap-1">
                        <label class="flex items-center gap-2">
                          <input
                            type="radio"
                            name="documentation-content"
                            aria-describedby={hint}
                            checked={wizard().form.content === item}
                            onChange={() => dispatch({ type: "edit", form: { content: item } })}
                          />
                          {ctx.t(`docs.${item}`)}
                        </label>
                        <small class="text-text-weak" id={hint}>{ctx.t(`docs.${item}Hint`)}</small>
                      </div>
                    )
                  }}
                </For>
              </fieldset>
              <Show when={wizard().form.content === "custom"}>
                <label class="flex flex-col gap-2">
                  {ctx.t("docs.customLabel")}
                  <textarea
                    class="rounded border border-border-base bg-background-base p-2"
                    rows="3"
                    placeholder={ctx.t("docs.customExample")}
                    value={wizard().form.description}
                    onInput={(event) => dispatch({ type: "edit", form: { description: event.currentTarget.value } })}
                  />
                </label>
              </Show>
            </Match>
            <Match when={wizard().step === 1}>
              <p>{ctx.t("docs.oneRun")}</p>
              <div class="rounded-md bg-surface-base-hover p-3">
                <h2 class="font-semibold">{ctx.t("docs.app")}</h2>
                <Show when={remote()} fallback={<p>{ctx.t("docs.appBody")}</p>}>
                  {(entry) => <p class="break-words">{ctx.t("docs.appDownload", { name: entry().name, folder: entry().folder })}</p>}
                </Show>
              </div>
              <div class="grid gap-3 sm:grid-cols-2">
                <div class="rounded-md border border-border-weak-base p-3">
                  <h2 class="font-semibold">{ctx.t("docs.can")}</h2>
                  <p>{ctx.t("docs.canBody")}</p>
                  <ul class="mt-2 list-disc break-words ps-4">
                    <For each={reportNames()}>{(name) => <li>{name}</li>}</For>
                  </ul>
                </div>
                <div class="rounded-md border border-border-weak-base p-3">
                  <h2 class="font-semibold">{ctx.t("docs.cannot")}</h2>
                  <p>{ctx.t("docs.cannotBody")}</p>
                </div>
              </div>
              <div class="rounded-md border border-border-weak-base p-3">
                <h2 class="font-semibold">{ctx.t("docs.modelSees")}</h2>
                <p>{ctx.t(wizard().form.content === "custom" ? "docs.modelCustom" : "docs.modelBody")}</p>
                <label class="mt-2 flex flex-col gap-2">
                  {ctx.t("docs.model")}
                  <select
                    class="rounded border border-border-base bg-background-base p-2"
                    value={wizard().form.model}
                    onChange={(event) => dispatch({ type: "edit", form: { model: event.currentTarget.value } })}
                  >
                    <option value="" disabled>
                      {ctx.t(
                        models.loading ? "docs.modelLoading" : options()?.length ? "docs.chooseModel" : "docs.noModel",
                      )}
                    </option>
                    <For each={options()}>
                      {(item) => (
                        <option value={modelKey(item)}>
                          {item.name} · {item.providerID}
                        </option>
                      )}
                    </For>
                  </select>
                </label>
              </div>
            </Match>
            <Match when={wizard().step === 2}>
              <ol class="flex flex-col gap-2" aria-label={ctx.t("docs.execution")}>
                <For each={stages}>
                  {(label, index) => (
                    <li aria-current={index() === wizard().stage ? "step" : undefined}>
                      {index() < wizard().stage ? "✓" : `${index() + 1}.`} {stageLabel(label)}
                    </li>
                  )}
                </For>
              </ol>
              <Show when={wizard().downloading && remote()}>
                {(entry) => <p role="status" class="break-words">{ctx.t("docs.download", { name: entry().name })}</p>}
              </Show>
              <details>
                <summary>{ctx.t("docs.details")}</summary>
                <Show when={wizard().run}>
                  <Button onClick={() => conversation()}>{ctx.t("docs.fullChat")}</Button>
                </Show>
                <p>{stageLabel(stages[wizard().stage] ?? "docs.prepare")}</p>
              </details>
              <p aria-live="polite">{ctx.t(wizard().stopping ? "docs.stopping" : "docs.stopHint")}</p>
            </Match>
            <Match when={wizard().outcome}>
              {(result) => (
                <div class="flex flex-col gap-3" role="status">
                  <h2 class="text-16-medium">
                    {ctx.t(result() === "cleanupPending" && wizard().checking ? "docs.cleaning" : `docs.${result()}`)}
                  </h2>
                  <p>
                    {ctx.t(result() === "stopped" && !wizard().run ? "docs.stoppedBeforeRun" : `docs.${result()}Body`)}
                  </p>
                  <h3 class="font-semibold">{ctx.t("docs.checked")}</h3>
                  <Show when={wizard().run}>
                    <p>{ctx.t("docs.copyChecked")}</p>
                  </Show>
                  <Show when={wizard().files.length > 0} fallback={<p>{ctx.t("docs.noFiles")}</p>}>
                    <p>{ctx.t(wizard().form.content === "custom" ? "docs.customChecked" : "docs.filesChecked")}</p>
                    <ul class="flex flex-col gap-2">
                      <For each={wizard().files}>
                        {([format, file]) => (
                          <li class="break-all rounded-md border border-border-weak-base p-2">
                            <div>
                              {ctx.t(`docs.${format}`)} · {file}
                            </div>
                            <Button onClick={() => openReport(format, file)}>{ctx.t("docs.open")}</Button>
                          </li>
                        )}
                      </For>
                    </ul>
                    <Show when={wizard().openFailed}>
                      <p role="alert">{ctx.t("docs.openFailed")}</p>
                    </Show>
                  </Show>
                </div>
              )}
            </Match>
          </Switch>
        </div>
      </div>
      <footer class="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border-weak-base bg-background-base px-4 py-3 sm:px-8">
        <Switch>
          <Match when={wizard().step === 0}>
            <Button variant="contrast" disabled={!wizard().canContinue} onClick={() => dispatch({ type: "next" })}>
              {ctx.t("docs.next")}
            </Button>
          </Match>
          <Match when={wizard().step === 1}>
            <Button onClick={() => dispatch({ type: "back" })}>{ctx.t("docs.back")}</Button>
            <Button
              variant="contrast"
              disabled={!model() || !server()}
              onClick={() => {
                const target = server()
                const chosen = model()

                if (target && chosen) {
                  const language = ctx.locale.locale().startsWith("ru") ? "ru" : "en"

                  void start(target, chosen, ctx.t("docs.title"), language)
                }
              }}
            >
              {ctx.t("docs.start")}
            </Button>
          </Match>
          <Match when={wizard().step === 2}>
            <Button onClick={() => stop((id) => ctx.servers.get(id))} disabled={wizard().stopping}>
              {ctx.t("docs.stop")}
            </Button>
          </Match>
          <Match when={wizard().step === 3}>
            <Show when={wizard().run}>
              <Button onClick={() => conversation(wizard().outcome === "ready")}>
                {ctx.t(wizard().outcome === "ready" ? "docs.discuss" : "docs.fullChat")}
              </Button>
            </Show>
            <Switch fallback={<Button onClick={() => dispatch({ type: "again" })}>{ctx.t("docs.again")}</Button>}>
              <Match when={wizard().outcome === "cleanupPending"}>
                <Button variant="contrast" disabled={wizard().checking} onClick={() => check((id) => ctx.servers.get(id))}>
                  {ctx.t(wizard().checking ? "docs.cleaning" : "docs.retryCleanup")}
                </Button>
              </Match>
              <Match when={wizard().outcome === "unknown"}>
                <Button
                  variant="contrast"
                  disabled={wizard().checking || !wizard().run}
                  onClick={() => check((id) => ctx.servers.get(id))}
                >
                  {ctx.t(wizard().checking ? "docs.checking" : "docs.checkState")}
                </Button>
              </Match>
            </Switch>
          </Match>
        </Switch>
      </footer>
    </section>
  )
}
