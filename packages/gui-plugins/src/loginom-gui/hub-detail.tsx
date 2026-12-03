import type { HubCard, HubInstallation, HubPreview } from "@loginom-ai-agent/loginom-agent/hub-catalog"
import { usePlugin } from "@opencode/plugin/gui"
import { Checkbox } from "@opencode/ui/checkbox"
import { Icon } from "@opencode/ui/icon"
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import type definition from "./index"
import { canInstall, transitionHubInstall, type HubInstall } from "./hub-install-machine"

function visibleText(text: string) {
  return text.replace(
    /\[(?=\[U\+)|(?![ \t\n])[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Zl}\p{Zp}\p{Zs}]/gu,
    (char) => `[[U+${char.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0")}]]`,
  )
}

export function HubDetail(props: {
  item: HubCard
  installation?: HubInstallation
  preview?: (signal: AbortSignal) => Promise<HubPreview>
  install: (ticket: string, accepted: boolean, signal: AbortSignal) => Promise<HubInstallation>
  updating: boolean
  remove?: () => void
  history: () => void
  start: (installation: HubInstallation) => void
  close: () => void
}) {
  const { t, ui } = usePlugin<typeof definition>()
  const [state, setState] = createSignal<HubInstall>({ type: "idle" })
  const lifetime = new AbortController()

  const send = (event: Parameters<typeof transitionHubInstall>[1]) =>
    setState((value) => transitionHubInstall(value, event))

  onCleanup(() => {
    send({ type: "dispose" })
    lifetime.abort()
  })

  async function load() {
    const type = state().type

    if (!props.preview || (type !== "idle" && type !== "failed")) return
    send({ type: "load" })

    try {
      send({ type: "preview", preview: await props.preview(lifetime.signal) })
    } catch {
      send({ type: "failed" })
    }
  }

  async function install() {
    if (!canInstall(state())) return
    const next = send({ type: "install" })

    if (next.type !== "installing") return

    try {
      const installation = await props.install(next.preview.ticket, next.accepted, lifetime.signal)
      send({ type: "installed", installation })
    } catch {
      send({ type: "failed" })
    }
  }

  onMount(() => {
    if (props.installation?.status !== "ready") void load()
  })

  const reviewed = createMemo(() => {
    const value = state()

    return value.type === "review" || value.type === "installing" ? value.preview : undefined
  })

  const installed = createMemo(() => {
    const value = state()

    if (value.type === "done") return value.installation

    if (props.installation?.status === "ready") return props.installation
  })

  const need = (required: boolean) => t(required ? "catalog.hub.change.yes" : "catalog.hub.change.no")

  const item = () => reviewed()?.card ?? props.item

  return (
    <ui.Dialog
      title={state().type === "done" ? t("catalog.hub.done") : item().title}
      description={state().type === "done" || item().kind === "skill" ? undefined : item().summary}
      footer={
        <>
          <ui.Button onClick={props.close}>{t("catalog.close")}</ui.Button>
          <Show when={props.remove && state().type !== "installing" && state().type !== "done"}>
            <ui.Button onClick={() => props.remove?.()}>{t("catalog.hub.remove")}</ui.Button>
          </Show>
          <Show when={props.updating && state().type === "done"}>
            <ui.Button onClick={props.history}>{t("catalog.tab.history")}</ui.Button>
          </Show>
          <Show when={installed()}>
            {(installation) => (
              <ui.Button variant="contrast" onClick={() => props.start(installation())}>
                {t("catalog.use.skill")}
              </ui.Button>
            )}
          </Show>
          <Show when={state().type === "failed"}>
            <ui.Button onClick={() => void load()}>{t("catalog.hub.retry")}</ui.Button>
          </Show>
          <Show when={reviewed()}>
            <ui.Button variant="contrast" disabled={!canInstall(state())} onClick={() => void install()}>
              {props.updating
                ? t("catalog.hub.updateTo", { version: item().version })
                : t(state().type === "installing" ? "catalog.hub.installing" : "catalog.hub.install")}
            </ui.Button>
          </Show>
        </>
      }
    >
      <Show
        when={state().type !== "done"}
        fallback={
          <div class="flex flex-col items-center gap-3 p-4 text-center">
            <span class="grid size-12 place-items-center rounded-lg bg-v2-background-bg-layer-02">
              <Icon name="check" />
            </span>
            <h3 class="text-16-medium">{installed()?.card.title}</h3>
            <p>{t(props.updating ? "catalog.hub.updated" : "catalog.hub.added")}</p>
          </div>
        }
      >
        <div
          class="flex flex-col gap-4 break-words text-sm leading-5"
          classList={{ "max-h-[calc(100dvh-12rem)] overflow-y-auto": item().kind === "skill" }}
        >
          <Show when={item().kind === "skill"}>
            <p>{item().summary}</p>
          </Show>
          <p class="whitespace-pre-line">{item().description}</p>
          <section>
            <h3 class="font-semibold">{t("catalog.who")}</h3>
            <p>
              {t(`catalog.tier.${item().tier}`)} · {item().publisher}
            </p>
            <p>{t(`catalog.trust.${item().tier}`)}</p>
          </section>
          <section>
            <h3 class="font-semibold">{t("catalog.hub.evidence")}</h3>
            <Show when={item().review} fallback={<p>{t("catalog.hub.evidenceNone")}</p>}>
              {(review) => (
                <>
                  <p>{t("catalog.hub.reviewDate", { date: review().date, reviewer: review().reviewer })}</p>
                  <ul class="list-disc ps-5">
                    <li>{t("catalog.hub.reviewPermissions")}</li>
                    <li>{t("catalog.hub.reviewText")}</li>
                    <li>{t("catalog.hub.reviewFiles")}</li>
                    <li>{t("catalog.hub.reviewExample")}</li>
                  </ul>
                </>
              )}
            </Show>
          </section>
          <section>
            <h3 class="font-semibold">{t("catalog.permissions")}</h3>
            <p>{t(item().needs.loginom ? "catalog.hub.loginomNeeded" : "catalog.hub.loginomNotNeeded")}</p>
            <p>{t("catalog.hub.noGrant")}</p>
          </section>
          <dl class="grid grid-cols-2 gap-3">
            <div>
              <dt class="font-semibold">{t("catalog.hub.version")}</dt>
              <dd>{reviewed()?.update ? `${reviewed()?.update?.before.version} → ${item().version}` : item().version}</dd>
            </div>
            <div>
              <dt class="font-semibold">{t("catalog.hub.size")}</dt>
              <dd>{t("catalog.hub.bytes", { size: item().size })}</dd>
            </div>
            <div>
              <dt class="font-semibold">{t("catalog.compatibility")}</dt>
              <dd>Loginom AI Agent {item().requires.agent}</dd>
              <Show when={item().requires.loginom}>{(range) => <dd>Loginom {range()}</dd>}</Show>
            </div>
            <div>
              <dt class="font-semibold">{t("catalog.hub.network")}</dt>
              <dd>{t(item().needs.internet ? "catalog.hub.internetNeeded" : "catalog.hub.offline")}</dd>
            </div>
          </dl>
          <Show when={props.installation?.status === "damaged"}>
            <p role="alert">{t("catalog.hub.damaged")}</p>
          </Show>
          <Show when={props.installation?.status === "blocked"}>
            <p role="status">{t("catalog.hub.blocked")}</p>
          </Show>
          <Show when={state().type === "loading"}>
            <p role="status">{t("catalog.hub.checking")}</p>
          </Show>
          <Show when={state().type === "failed"}>
            <p role="alert">{t("catalog.hub.installFailed")}</p>
          </Show>
          <Show when={reviewed()}>
            {(preview) => (
              <section class="flex min-w-0 flex-col gap-3">
                <Show when={preview().update}>
                  {(update) => (
                    <section class="rounded-md border border-v2-border-border-muted p-3">
                      <h3 class="font-semibold">{t("catalog.hub.changes")}</h3>
                      <dl>
                        <dt>{t("catalog.hub.change.tier")}</dt>
                        <dd>{t(`catalog.tier.${update().before.tier}`)} → {t(`catalog.tier.${preview().card.tier}`)}</dd>
                        <dt>{t("catalog.hub.change.loginom")}</dt>
                        <dd>{need(update().before.needs.loginom)} → {need(preview().card.needs.loginom)}</dd>
                        <dt>{t("catalog.hub.change.internet")}</dt>
                        <dd>{need(update().before.needs.internet)} → {need(preview().card.needs.internet)}</dd>
                      </dl>
                      <Show when={update().files.length} fallback={<p>{t("catalog.hub.change.noFiles")}</p>}>
                        <ul class="mt-2 space-y-2">
                          <For each={update().files}>
                            {(file) => (
                              <li>
                                <span class="break-all">
                                  {t(`catalog.hub.change.${file.kind}`)} · {visibleText(file.path)}
                                </span>
                                <Show when={file.before !== undefined}>
                                  <details>
                                    <summary class="cursor-pointer">{t("catalog.hub.change.before")}</summary>
                                    <pre class="whitespace-pre-wrap font-mono text-xs [overflow-wrap:anywhere]">
                                      {visibleText(file.before ?? "")}
                                    </pre>
                                  </details>
                                </Show>
                              </li>
                            )}
                          </For>
                        </ul>
                      </Show>
                    </section>
                  )}
                </Show>
                <div>
                  <h3 class="font-semibold">{t("catalog.hub.preview")}</h3>
                  <p>{t("catalog.hub.invisible")}</p>
                </div>
                <For each={preview().files}>
                  {(file) => (
                    <section class="min-w-0 rounded-md border border-v2-border-border-muted bg-v2-background-bg-layer-02">
                      <h4 class="break-all px-3 pt-2 font-semibold">{visibleText(file.path)}</h4>
                      <pre class="whitespace-pre-wrap px-3 py-2 font-mono text-xs [overflow-wrap:anywhere]">
                        {visibleText(file.text)}
                      </pre>
                    </section>
                  )}
                </For>
                <Show when={preview().card.tier === "community"}>
                  <Checkbox
                    checked={(() => {
                      const value = state()

                      return value.type === "review" || value.type === "installing" ? value.accepted : false
                    })()}
                    disabled={state().type === "installing"}
                    onChange={(accepted) => send({ type: "consent", accepted })}
                  >
                    {t(props.updating ? "catalog.hub.updateConsent" : "catalog.hub.consent")}
                  </Checkbox>
                </Show>
              </section>
            )}
          </Show>
        </div>
      </Show>
    </ui.Dialog>
  )
}
