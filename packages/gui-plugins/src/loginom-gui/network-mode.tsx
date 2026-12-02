import type { Mode, Network, SaveModeResult } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
import { usePlugin } from "@opencode/plugin/gui"
import { Icon } from "@opencode/ui/icon"
import { createSignal, onCleanup, Show } from "solid-js"
import { AdministratorLock } from "../administrator-lock"
import type definition from "./index"

export default function ModeSettings(props: {
  network: Network
  save: (mode: Mode, signal: AbortSignal) => Promise<SaveModeResult>
}) {
  const ctx = usePlugin<typeof definition>()
  const { ui, t } = ctx
  const [saved, setSaved] = createSignal<Mode>()
  const [saving, setSaving] = createSignal(false)
  const [failure, setFailure] = createSignal<"managed" | "unavailable">()
  const controller = new AbortController()
  onCleanup(() => controller.abort())

  const selection = () => saved() ?? props.network.preference ?? props.network.mode
  const label = (mode: Mode) => t(`network.mode.${mode}`)

  async function save(mode: Mode) {
    if (saving() || controller.signal.aborted || mode === selection()) return
    setSaving(true)
    setFailure(undefined)
    const signal = AbortSignal.any([controller.signal, ctx.signal, AbortSignal.timeout(35_000)])
    const result = await props.save(mode, signal).catch(() => "unavailable" as const)

    if (controller.signal.aborted || ctx.signal.aborted) return

    if (result === "saved") setSaved(mode)
    else setFailure(result)
    setSaving(false)
  }

  function enableClosed() {
    ctx.dialogs.open((dialog) => (
      <ui.Dialog
        title={t("network.mode.confirm")}
        description={t("network.mode.confirmDescription")}
        footer={
          <>
            <ui.Button onClick={dialog.close}>{t("network.mode.cancel")}</ui.Button>
            <ui.Button
              variant="contrast"
              onClick={() => {
                dialog.close()
                void save("intranet")
              }}
            >
              {t("network.mode.enable")}
            </ui.Button>
          </>
        }
      />
    ))
  }

  const card =
    "flex min-w-0 flex-col items-start gap-1 rounded-md border border-v2-border-border-muted px-3 py-2 text-left hover:bg-v2-background-bg-layer-02 aria-pressed:border-v2-text-text-strong aria-pressed:bg-v2-background-bg-layer-02 disabled:opacity-50"

  return (
    <ui.SettingsSection>
      <ui.SettingsRow
        id="network-mode"
        title={t("network.mode.current")}
        description={props.network.mode === "online" ? undefined : label(props.network.mode)}
      >
        <div class="flex min-w-0 flex-col gap-1">
          <span>{props.network.mode === "online" ? label("online") : t("network.mode.closed")}</span>
          <Show when={props.network.locked}>
            <AdministratorLock label={t("policy.administrator")} />
          </Show>
        </div>
      </ui.SettingsRow>
      <Show when={props.network.policyError}>
        {(error) => (
          <p role="alert" class="text-12-regular text-text-danger-base [overflow-wrap:anywhere]">
            {t(`network.policy.${error().reason}`, { file: error().file })}
          </p>
        )}
      </Show>
      <Show when={!props.network.locked}>
        <div class="grid grid-cols-1 gap-2 min-[560px]:grid-cols-2" role="group" aria-label={t("network.mode.choose")}>
          <button
            type="button"
            class={card}
            aria-pressed={selection() === "online"}
            disabled={saving()}
            onClick={() => void save("online")}
          >
            <Icon name="globe" aria-hidden="true" />
            <strong>{label("online")}</strong>
            <span>{t("network.mode.onlineDescription")}</span>
          </button>
          <button
            type="button"
            class={card}
            aria-pressed={selection() !== "online"}
            disabled={saving()}
            onClick={() => {
              if (selection() === "online") enableClosed()
            }}
          >
            <Icon name="shield" aria-hidden="true" />
            <strong>{t("network.mode.closed")}</strong>
            <span>{t("network.mode.closedDescription")}</span>
          </button>
        </div>
        <Show when={selection() !== "online"}>
          <ui.SettingsRow id="network-scope" title={t("network.mode.scope")}>
            <select
              class="max-w-full rounded-md border border-border-base bg-surface-raised-base px-2 py-1 text-text-strong"
              aria-label={t("network.mode.scope")}
              disabled={saving()}
              onChange={(event) => {
                const mode = event.currentTarget.value

                if (mode === "intranet" || mode === "device") void save(mode)
                event.currentTarget.value = selection()
              }}
            >
              <option value="intranet" selected={selection() === "intranet"}>
                {label("intranet")}
              </option>
              <option value="device" selected={selection() === "device"}>
                {label("device")}
              </option>
            </select>
          </ui.SettingsRow>
        </Show>
        <Show when={selection() !== props.network.mode}>
          <p role="status">{t("network.mode.pending", { mode: label(selection()) })}</p>
        </Show>
        <Show when={failure()}>{(result) => <p role="alert">{t(`network.mode.${result()}`)}</p>}</Show>
      </Show>
      <Show when={props.network.updates}>
        {(policy) => (
          <ui.SettingsRow id="network-updates" title={t("network.updates")} description={t("network.updates.policy")}>
            <div class="flex min-w-0 flex-col gap-1">
              <Show when={policy().updates}>{(value) => <span>{t(`network.updates.${value()}`)}</span>}</Show>
              <Show when={policy().channel}>{(value) => <span>{t(`network.updates.${value()}`)}</span>}</Show>
              <Show when={policy().customFeed}>
                <span>{t("network.updates.customFeed")}</span>
              </Show>
              <AdministratorLock label={t("policy.administrator")} />
            </div>
          </ui.SettingsRow>
        )}
      </Show>
    </ui.SettingsSection>
  )
}
