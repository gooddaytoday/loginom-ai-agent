import type { Mode, Network, SaveModeResult } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
import { usePlugin } from "@opencode/plugin/gui"
import { RadioGroup, RadioItem } from "@opencode/ui/radio"
import { For, Show } from "solid-js"
import { AdministratorLock } from "../administrator-lock"
import type definition from "../index"
import type { LockState } from "./machine"

const modes = ["online", "closed"] as const

const isMode = (value: string): value is Mode => value === "online" || value === "closed"

export function NetworkModeSection(props: {
  network: Network
  busy: boolean
  failure?: Exclude<SaveModeResult, "saved">
  choose: (mode: Mode) => void
  /** Desktop can write the administrator's file. */
  lockable: boolean
  lock: LockState
  applyLock: () => void
}) {
  const ctx = usePlugin<typeof definition>()
  const { ui, t } = ctx
  const choosable = () => props.network.selectable && !props.network.managed
  const pinnable = () => props.lockable && props.network.selectable && !props.network.issue

  return (
    <ui.SettingsSection
      footer={
        <div class="flex flex-col gap-1 text-12-regular text-v2-text-text-muted">
          <Show when={props.network.issue}>
            {(issue) => (
              <p role="alert" class="text-v2-state-fg-danger [overflow-wrap:anywhere]">
                {t("network.policy.issue", {
                  reason: t(
                    issue().reason === "settings"
                      ? "network.policy.settings"
                      : `diagnostics.policyIssue.${issue().reason}`,
                  ),
                  file: issue().file,
                })}
              </p>
            )}
          </Show>
          <Show when={props.network.saved !== props.network.mode}>
            <p role="status">{t("network.mode.restart")}</p>
          </Show>
          <Show when={props.failure}>{(failure) => <p role="alert" class="text-v2-state-fg-danger">{t(`network.mode.failure.${failure()}`)}</p>}</Show>
          <Show when={props.lock === "failed"}>
            <p role="alert" class="text-v2-state-fg-danger">{t("network.lock.failed")}</p>
          </Show>
        </div>
      }
    >
      <ui.SettingsRow
        id="network-mode"
        title={t("network.mode")}
        description={choosable() || props.network.issue ? undefined : t(`network.mode.${props.network.mode}.description`)}
      >
        <Show
          when={choosable()}
          fallback={
            <div class="flex min-w-0 flex-col items-end gap-1">
              <span class="text-v2-text-text-base">{t(`network.mode.${props.network.mode}`)}</span>
              <Show when={props.network.managed}>
                <AdministratorLock label={t("network.policy.managed")} />
              </Show>
            </div>
          }
        >
          <RadioGroup
            class="max-w-96"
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
        </Show>
      </ui.SettingsRow>
      <Show when={props.network.mode === "closed" || choosable()}>
        <ui.SettingsRow
          id="network-addresses"
          title={t("network.mode.addresses")}
          description={t(props.network.managed ? "network.mode.addresses.managed" : "network.mode.addresses.source")}
        >
          <ul class="flex text-v2-text-text-base max-w-[min(24rem,100%)] flex-col items-end gap-1 text-right [overflow-wrap:anywhere]">
            <For each={props.network.allowed} fallback={<li class="first-letter:uppercase">{t("network.mode.addresses.none")}</li>}>
              {(address) => <li>{address}</li>}
            </For>
          </ul>
        </ui.SettingsRow>
        <ui.SettingsRow
          id="network-off"
          title={t(props.network.mode === "closed" ? "network.mode.off" : "network.mode.off.next")}
          description={t("network.mode.off.list")}
        />
      </Show>
      <Show when={pinnable()}>
        <ui.SettingsRow
          id="network-lock"
          title={t(props.network.managed ? "network.unlock.title" : "network.lock.title")}
          description={t(
            props.lock === "waiting"
              ? "network.lock.waiting"
              : props.network.managed
                ? "network.unlock.description"
                : "network.lock.description",
          )}
        >
          <ui.Button disabled={props.busy || props.lock === "waiting"} onClick={props.applyLock}>
            {t(props.network.managed ? "network.unlock" : "network.lock")}
          </ui.Button>
        </ui.SettingsRow>
      </Show>
    </ui.SettingsSection>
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
