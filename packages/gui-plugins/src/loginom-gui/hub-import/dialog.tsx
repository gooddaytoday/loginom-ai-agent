import {
  hubBundleUploadLimit,
  type HubBundlePreview,
  type HubInstallation,
} from "@loginom-ai-agent/loginom-agent/hub-catalog"
import { usePlugin } from "@opencode/plugin/gui"
import { Checkbox } from "@opencode/ui/checkbox"
import { Icon } from "@opencode/ui/icon"
import { Option, Schema } from "effect"
import { createSignal, For, Match, onCleanup, Show, Switch } from "solid-js"
import { visibleText } from "../hub-review-text"
import type definition from "../index"
import { bundleDate, canImport, expiresSoon, requiresAcceptance, transitionImport, type HubImport, type ImportFailure } from "./machine"

const knownError = Schema.decodeUnknownOption(Schema.Struct({
  type: Schema.Literals(["expired", "preview", "revoked", "blocked", "installed"]),
}))

export function HubImportDialog(props: {
  unconfigured: boolean
  preview: (archive: string, signal: AbortSignal) => Promise<HubBundlePreview>
  install: (ticket: string, accepted: boolean, signal: AbortSignal) => Promise<readonly HubInstallation[]>
  start: (installation: HubInstallation) => void
  showInstalled: () => void
  close: () => void
}) {
  const { t, plural, ui, locale } = usePlugin<typeof definition>()
  const lifetime = new AbortController()
  onCleanup(() => lifetime.abort())
  const [state, setState] = createSignal<HubImport>({ type: "choose" })
  const send = (event: Parameters<typeof transitionImport>[1]) => setState((value) => transitionImport(value, event))

  const review = () => {
    const value = state()

    return value.type === "review" || value.type === "installing" ? value : undefined
  }

  const picked = () => {
    const value = state()

    return value.type === "reading" || value.type === "checking" ? value : undefined
  }

  const failure = () => {
    const value = state()

    return value.type === "failed" ? value : undefined
  }

  const done = () => {
    const value = state()

    return value.type === "done" ? value.installations : undefined
  }

  const fail = (reason: ImportFailure) => {
    if (!lifetime.signal.aborted) send({ type: "fail", reason })
  }

  async function load(file?: File) {
    if (!file || props.unconfigured || state().type !== "choose") return
    send({ type: "read", filename: file.name })

    if (file.size > hubBundleUploadLimit) {
      send({ type: "fail", reason: "size" })

      return
    }

    const bytes = await file.bytes().catch(() => undefined)

    if (lifetime.signal.aborted) return

    if (!bytes) {
      send({ type: "fail", reason: "read" })

      return
    }

    send({ type: "check" })

    try {
      const preview = await props.preview(bytes.toBase64(), lifetime.signal)

      if (!lifetime.signal.aborted) send({ type: "preview", preview })
    } catch (error) {
      fail(Option.getOrUndefined(knownError(error))?.type ?? "invalid")
    }
  }

  async function install() {
    const next = send({ type: "install" })

    if (next.type !== "installing" || !next.preview.ticket) return

    try {
      const installations = await props.install(next.preview.ticket, next.accepted, lifetime.signal)

      if (!lifetime.signal.aborted) send({ type: "done", installations })
    } catch (error) {
      fail(Option.getOrUndefined(knownError(error))?.type ?? "invalid")
    }
  }

  function installLabel(preview: HubBundlePreview) {
    if (state().type === "installing") return t("catalog.import.installing")

    const count = preview.items.filter(({ status }) => status === "new").length

    return count ? plural("catalog.import.install", count) : t("catalog.hub.install")
  }

  return (
    <ui.Dialog
      title={t(done() ? "catalog.import.done" : review() ? "catalog.import.review"
        : failure() ? "catalog.import.failed" : picked() ? "catalog.import.checking" : "catalog.import.title")}
      footer={
        <div class="flex min-w-0 flex-wrap justify-end gap-2">
          <ui.Button class="whitespace-nowrap" onClick={props.close}>{t("catalog.close")}</ui.Button>
          <Show when={failure() || state().type === "review"}>
            <ui.Button class="whitespace-nowrap" onClick={() => send({ type: "choose" })}>{t("catalog.import.other")}</ui.Button>
          </Show>
          <Show when={review()}>
            {(value) => (
              <ui.Button class="whitespace-nowrap" variant="contrast" disabled={!canImport(state())} onClick={() => void install()}>
                {installLabel(value().preview)}
              </ui.Button>
            )}
          </Show>
          <Show when={done()}>
            {(value) => (
              <Show when={value().length === 1 && value()[0]} fallback={
                <ui.Button variant="contrast" onClick={props.showInstalled}>{t("catalog.tab.installed")}</ui.Button>
              }>
                {(installation) => (
                  <ui.Button variant="contrast" onClick={() => props.start(installation())}>
                    {t("catalog.use.skill")}
                  </ui.Button>
                )}
              </Show>
            )}
          </Show>
        </div>
      }
    >
      <div class="flex max-h-[calc(100dvh-12rem)] min-w-0 flex-col gap-4 overflow-y-auto text-sm">
        <Switch>
          <Match when={state().type === "choose"}>
            <p>{t(props.unconfigured ? "catalog.import.unconfigured" : "catalog.import.intro")}</p>
            <Show when={!props.unconfigured}>
              <label
              class="flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed border-v2-border-border-muted bg-v2-background-bg-layer-02 p-5 text-center focus-within:ring-2"
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault()
                void load(event.dataTransfer?.files[0])
              }}
            >
              <Icon name="file" />
              <span class="font-semibold">{t("catalog.import.pick")}</span>
              <input
                class="sr-only"
                type="file"
                accept=".loginom-hub"
                aria-label={t("catalog.import.pick")}
                onChange={(event) => void load(event.currentTarget.files?.[0])}
              />
              </label>
            </Show>
          </Match>
          <Match when={picked()}>
            {(value) => (
              <div role="status" class="break-words">
                <p class="font-semibold">{value().filename}</p>
                <p>{t(value().type === "reading" ? "catalog.import.reading" : "catalog.import.verifying")}</p>
              </div>
            )}
          </Match>
          <Match when={failure()}>
            {(value) => (
              <>
                <p class="break-words">{value().filename}</p>
                <p role="alert">{t(`catalog.import.error.${value().reason}`, { limit: hubBundleUploadLimit / 1024 / 1024 })}</p>
              </>
            )}
          </Match>
          <Match when={review()}>
            {(value) => {
              const preview = () => value().preview

              return (
                <>
                  <div class="break-words">
                    <p class="font-semibold">{preview().name}</p>
                    <p class="text-v2-text-text-muted">{value().filename}</p>
                  </div>
                  <dl class="grid grid-cols-2 gap-2 rounded-lg bg-v2-background-bg-layer-02 p-3">
                    <dt>{t("catalog.import.signature")}</dt><dd>{t("catalog.import.verified")}</dd>
                    <dt>{t("catalog.import.expires")}</dt><dd>{bundleDate(preview().expires, locale.locale())}</dd>
                    <dt>{t("catalog.import.network")}</dt><dd>{t("catalog.import.offline")}</dd>
                  </dl>
                  <Show when={expiresSoon(preview().expires)}>
                    <p role="status">{t("catalog.import.renew")}</p>
                  </Show>
                  <Show when={preview().older}>
                    <div role="status">
                      <p>{t("catalog.import.older")}</p>
                      <p>{t("catalog.import.currentExpiry", {
                        expires: bundleDate(preview().currentExpires, locale.locale()),
                      })}</p>
                    </div>
                  </Show>
                  <section class="flex min-w-0 flex-col gap-2">
                    <h3 class="font-semibold">{t("catalog.import.contents")}</h3>
                    <Show when={!preview().items.length}><p>{t("catalog.import.empty")}</p></Show>
                    <ul class="flex min-w-0 flex-col gap-2">
                      <For each={preview().items}>
                        {(item) => (
                          <li class="min-w-0 break-words rounded-lg border border-v2-border-border-muted p-3">
                            <div class="flex flex-wrap justify-between gap-1">
                              <strong>{item.card.title}</strong>
                              <span>{t(`catalog.import.status.${item.status}`)}</span>
                            </div>
                            <p>{t(`catalog.tier.${item.card.tier}`)} · {t(`catalog.types.${item.card.kind}`)} · {item.card.version}</p>
                            <p class="text-v2-text-text-muted">
                              {t("catalog.compatibility")}{": "}Loginom AI Agent {item.card.requires.agent}
                              <Show when={item.card.requires.loginom}>{(range) => <> · Loginom {range()}</>}</Show>
                            </p>
                            <Show when={item.reason}>
                              {(reason) => <p>{t(`catalog.import.reason.${reason()}`)}</p>}
                            </Show>
                            <Show when={item.card.tier === "community" && item.files}>
                              {(files) => (
                                <div class="mt-2 flex min-w-0 flex-col gap-2">
                                  <For each={files()}>
                                    {({ path, text }) => (
                                      <section class="min-w-0">
                                        <h4 class="break-all font-semibold">{visibleText(path)}</h4>
                                        <pre class="whitespace-pre-wrap rounded-md bg-v2-background-bg-layer-02 p-2 [overflow-wrap:anywhere]">{visibleText(text)}</pre>
                                      </section>
                                    )}
                                  </For>
                                </div>
                              )}
                            </Show>
                          </li>
                        )}
                      </For>
                    </ul>
                  </section>
                  <Show when={requiresAcceptance(preview())}>
                    <Checkbox appearance="compact" checked={value().accepted} disabled={state().type === "installing"}
                      onChange={(accepted) => send({ type: "accept", accepted })}>
                      {t("catalog.acknowledge")}
                    </Checkbox>
                  </Show>
                </>
              )
            }}
          </Match>
          <Match when={done()}>
            {(value) => (
              <div class="flex flex-col items-center gap-3 p-4 text-center">
                <Icon name="check" />
                <p>{t("catalog.import.added")}</p>
                <ul><For each={value()}>{({ card }) => <li>{card.title}</li>}</For></ul>
              </div>
            )}
          </Match>
        </Switch>
      </div>
    </ui.Dialog>
  )
}
