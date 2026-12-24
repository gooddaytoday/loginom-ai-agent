import type { Mode, Network, SaveModeResult } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
import { isModelServerID } from "@loginom-ai-agent/loginom-host/model-server-id"
import type { NetworkConnections } from "@loginom-ai-agent/loginom-host/network-connections-rpc"
import { usePlugin } from "@opencode/plugin/gui"
import { RadioGroup, RadioItem } from "@opencode/ui/radio"
import { For, onCleanup, Show, type JSX } from "solid-js"
import type definition from "../index"
import { closing, loginomState, modelState, type Contour, type Live, type Model } from "./connections"

const modes = ["online", "closed"] as const

const isMode = (value: string): value is Mode => value === "online" || value === "closed"

export function ModeSection(props: {
  network: Network
  busy: boolean
  failure?: Exclude<SaveModeResult, "saved">
  choose: (mode: Mode) => void
  /** Desktop can start the app again by itself. */
  restart?: () => void
}) {
  const ctx = usePlugin<typeof definition>()
  const { ui, t } = ctx

  return (
    <div class="flex min-w-0 flex-col gap-4">
      <Show when={props.network.issue}>
        {(issue) => (
          <p
            role="alert"
            class="rounded-md border border-v2-state-border-danger bg-v2-state-bg-danger px-4 py-3 text-13-regular text-v2-state-fg-danger [overflow-wrap:anywhere]"
          >
            {t("network.policy.issue", {
              reason: t(
                issue().reason === "settings" ? "network.policy.settings" : `diagnostics.policyIssue.${issue().reason}`,
              ),
              file: issue().file,
            })}
          </p>
        )}
      </Show>
      <Show
        when={!props.network.managed}
        fallback={
          <Show when={!props.network.issue}>
            <Notice icon="lock">
              <strong class="font-medium">{t(`network.managed.${props.network.mode}`)}</strong>{" "}
              {t("network.managed.fixed")}
            </Notice>
          </Show>
        }
      >
        <ui.SettingsSection
          title={t("network.mode.title")}
          footer={
            <Show when={props.failure}>
              {(failure) => (
                <p role="alert" class="text-12-regular text-v2-state-fg-danger">
                  {t(`network.mode.failure.${failure()}`)}
                </p>
              )}
            </Show>
          }
        >
          <div data-action="network-mode" class="py-4">
            <RadioGroup
              class="gap-4"
              aria-label={t("network.mode")}
              value={props.network.saved}
              disabled={props.busy}
              onChange={(value) => isMode(value) && value !== props.network.saved && props.choose(value)}
            >
              <For each={modes}>
                {(mode) => (
                  <RadioItem
                    value={mode}
                    label={t(`network.mode.${mode}`)}
                    description={t(`network.mode.${mode}.description`)}
                  />
                )}
              </For>
            </RadioGroup>
          </div>
        </ui.SettingsSection>
      </Show>
      <Show when={props.network.saved !== props.network.mode}>
        <Notice
          icon="reset"
          action={
            <Show when={props.restart}>
              {(restart) => (
                <ui.Button variant="contrast" onClick={() => restart()()}>
                  {t("network.restart")}
                </ui.Button>
              )}
            </Show>
          }
        >
          <strong class="font-medium">{t("network.restart.title")}</strong> {t("network.restart.description")}
        </Notice>
      </Show>
    </div>
  )
}

function Notice(props: { icon: "lock" | "reset"; children: JSX.Element; action?: JSX.Element }) {
  const { ui } = usePlugin<typeof definition>()

  return (
    <div
      role="status"
      class="flex flex-wrap items-center gap-3 rounded-md border border-v2-state-border-warning bg-v2-state-bg-warning px-4 py-3 text-13-regular text-v2-text-text-base"
    >
      <ui.Icon name={props.icon} size="small" />
      <p class="min-w-0 flex-1 basis-56">{props.children}</p>
      {props.action}
    </div>
  )
}

const tones = {
  works: "text-v2-state-fg-success",
  connected: "text-v2-state-fg-success",
  checking: "text-v2-text-text-muted",
  signIn: "text-v2-text-text-muted",
  disconnected: "text-[color:var(--v2-yellow-600)]",
  absent: "text-[color:var(--v2-yellow-600)]",
  leaves: "text-[color:var(--v2-yellow-600)]",
  cut: "text-[color:var(--v2-yellow-600)]",
} as const

function State(props: { state: keyof typeof tones; label: string }) {
  const { ui } = usePlugin<typeof definition>()

  return (
    <span class="flex items-center gap-1 text-13-regular text-v2-text-text-base">
      <span aria-hidden="true" class={tones[props.state]}>
        <ui.Icon name="status-dot" />
      </span>
      {props.label}
    </span>
  )
}

export type ConnectionActions = {
  /** Opens the form «Loginom». */
  loginom: () => void
  /** Opens «Свой сервер»: for `model`, or for one more. */
  server: (model?: Model) => void
  /** Opens «Провайдеры», where a cloud connection lives. */
  providers: () => void
}

export function ConnectionsSection(props: {
  connections?: NetworkConnections
  /** The first answer has not come; without it an absent list is a failure. */
  loading: boolean
  network: Network
  live: Live
  actions: ConnectionActions
}) {
  const { ui, t } = usePlugin<typeof definition>()
  const contour = (): Contour => (props.network.mode === "closed" ? "now" : props.network.managed ? "never" : "possible")
  const locked = () => props.network.managed && props.network.mode === "closed"

  // The contour hides the address of a server it cut off.
  const place = (model: Model) =>
    model.local
      ? t("network.model.local")
      : (model.address ?? t(isModelServerID(model.providerID) ? "network.model.server" : "network.model.cloud"))

  const extra = () => props.connections?.administrator?.allowed ?? []

  return (
    <ui.SettingsSection
      title={t("network.connections")}
      footer={
        <Show when={contour() === "now"}>
          <div class="flex flex-col gap-1 text-12-regular text-v2-text-text-muted">
            <Show when={extra().length}>
              <p class="[overflow-wrap:anywhere]">
                {t("network.connections.extra", { addresses: extra().join(", ") })}
              </p>
            </Show>
            <p>{t("network.connections.off")}</p>
            <Show when={locked()}>
              <p>{t(props.network.issue ? "network.connections.broken" : "network.connections.ask")}</p>
            </Show>
          </div>
        </Show>
      }
    >
      <Show
        when={props.connections}
        fallback={
          <p role="status" class="py-4 text-13-regular text-v2-text-text-muted">
            {t(props.loading ? "network.loading" : "network.connections.unavailable")}
          </p>
        }
      >
        {(connections) => {
          const loginom = () => loginomState(connections().loginom, contour(), props.live)

          return (
            <>
              <ui.SettingsRow
                id="network-connections"
                title="Loginom"
                description={
                  <span class="[overflow-wrap:anywhere]">
                    {connections().loginom?.stand
                      ? t("network.loginom.stand", { address: new URL(connections().loginom?.address ?? "").host })
                      : (connections().loginom?.address ?? t("network.loginom.absent"))}
                  </span>
                }
              >
                <Controls>
                  <State state={loginom()} label={t(`network.state.${loginom()}`)} />
                  <ui.Button
                    variant={loginom() === "signIn" ? "contrast" : "neutral"}
                    onClick={props.actions.loginom}
                  >
                    {t(
                      loginom() === "signIn"
                        ? "network.signIn"
                        : loginom() === "absent"
                          ? "network.connect"
                          : connections().loginom?.administrator
                            ? "network.open"
                            : "network.edit",
                    )}
                  </ui.Button>
                </Controls>
              </ui.SettingsRow>
              <For each={connections().models}>
                {(model) => (
                  <ui.SettingsRow
                    title={model.name}
                    description={
                      <span class="[overflow-wrap:anywhere]">
                        {place(model)}
                      </span>
                    }
                  >
                    <Controls>
                      <State
                        state={modelState(model, contour())}
                        label={t(`network.state.${modelState(model, contour())}`)}
                      />
                      <ui.Button
                        onClick={() => (model.address ? props.actions.server(model) : props.actions.providers())}
                      >
                        {t(
                          !model.administrator
                            ? "network.edit"
                            : model.withoutKey
                              ? "network.key.enter"
                              : "network.key.change",
                        )}
                      </ui.Button>
                    </Controls>
                  </ui.SettingsRow>
                )}
              </For>
              <Show when={!connections().models.length}>
                <ui.SettingsRow title={t("network.model")} description={t("network.model.absent")}>
                  <State state="absent" label={t("network.state.absent")} />
                </ui.SettingsRow>
              </Show>
              <Show when={!locked()}>
                <div class="py-3">
                  <ui.Button class="-ms-3" variant="ghost" icon="plus" onClick={() => props.actions.server()}>
                    {t(connections().models.length ? "network.model.more" : "network.model.connect")}
                  </ui.Button>
                </div>
              </Show>
            </>
          )
        }}
      </Show>
    </ui.SettingsSection>
  )
}

function Controls(props: { children: JSX.Element }) {
  return <div class="flex flex-wrap items-center justify-end gap-x-4 gap-y-2">{props.children}</div>
}

/** What the agent loses when the network closes, before it closes. */
export function ClosingWindow(props: {
  connections: NetworkConnections
  /** A conversation is running now and loses its requests. */
  running: boolean
  answer: (answer: "connect" | "close" | "cancel") => void
}) {
  const { ui, t } = usePlugin<typeof definition>()
  const lost = () => closing(props.connections)
  onCleanup(() => props.answer("cancel"))

  const rows = () => [
    ...(lost().loginom
      ? [{ title: "Loginom", text: props.connections.loginom?.address, state: lost().loginom === "absent" ? "absent" as const : "leaves" as const }]
      : []),
    ...lost().models.map((model) => ({ title: model.name, text: model.address ?? t(isModelServerID(model.providerID) ? "network.model.server" : "network.model.cloud"), state: "leaves" as const })),
    ...(props.connections.models.length ? [] : [{ title: t("network.model"), text: undefined, state: "absent" as const }]),
  ]

  const leaves = () => rows().some((row) => row.state === "leaves")

  return (
    <ui.Dialog
      title={t("network.closing")}
      description={t(leaves() ? "network.closing.leaves" : "network.closing.absent")}
      footer={
        <>
          <ui.Button onClick={() => props.answer("cancel")}>{t("network.closing.cancel")}</ui.Button>
          <ui.Button onClick={() => props.answer("close")}>{t("network.closing.anyway")}</ui.Button>
          <ui.Button variant="contrast" autofocus onClick={() => props.answer("connect")}>
            {t("network.closing.connect")}
          </ui.Button>
        </>
      }
    >
      <div class="flex min-w-0 flex-col gap-3 text-13-regular text-v2-text-text-base">
        <ul class="flex flex-col divide-y divide-v2-border-border-muted rounded-md border border-v2-border-border-base px-4">
          <For each={rows()}>
            {(row) => (
              <li class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3">
                <span class="flex min-w-0 flex-col">
                  <span class="text-13-medium">{row.title}</span>
                  <Show when={row.text}>
                    <span class="text-v2-text-text-muted [overflow-wrap:anywhere]">{row.text}</span>
                  </Show>
                </span>
                <State state={row.state} label={t(`network.closing.state.${row.state}`)} />
              </li>
            )}
          </For>
        </ul>
        <p>
          {t("network.closing.advice")} <Show when={leaves()}>{t("network.closing.administrator")}</Show>
        </p>
        <Show when={props.running}>
          <p>{t("network.mode.confirm.description")}</p>
        </Show>
        <p class="text-v2-text-text-muted">{t("network.closing.return")}</p>
      </div>
    </ui.Dialog>
  )
}

/** Shown where the system has no window for the administrator's password: the file is saved by hand. */
export function ManualLock(props: { file: string; text: string; close: () => void; copy: (text: string) => void }) {
  const { ui, t } = usePlugin<typeof definition>()

  return (
    <ui.Dialog
      title={t("network.lock.manual")}
      description={t("network.lock.manual.description")}
      footer={
        <>
          <ui.Button onClick={props.close}>{t("network.lock.manual.close")}</ui.Button>
          <ui.Button variant="contrast" onClick={() => props.copy(props.text)}>
            {t("network.lock.manual.copy")}
          </ui.Button>
        </>
      }
    >
      <div class="flex min-w-0 flex-col gap-3">
        <code class="select-text [overflow-wrap:anywhere]">{props.file}</code>
        <pre class="select-text overflow-x-auto whitespace-pre-wrap rounded-md border border-v2-border-border-base p-3 text-12-regular [overflow-wrap:anywhere]">
          {props.text}
        </pre>
      </div>
    </ui.Dialog>
  )
}
