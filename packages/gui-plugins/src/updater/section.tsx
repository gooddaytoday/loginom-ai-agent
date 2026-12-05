import { Show } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import { AdministratorLock } from "../administrator-lock"
import type definition from "./index"
import type en from "./i18n/en"
import type { UpdaterState } from "@opencode/plugin/gui/updater"
import { updateStatus } from "./action"

/** The one update action the row offers: its label, and whether it runs now. */
export type UpdatesAction = { readonly label: keyof typeof en; readonly run?: string }

export default function UpdatesSection(props: {
  action: () => UpdatesAction
  run: () => void
  state?: () => UpdaterState | undefined
  /** Web only: drop the saved copy of the app and load the server's build. */
  reset?: () => void
}) {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const releaseNotes = ctx.stores.releaseNotes

  const description = () => {
    const status = updateStatus(props.state?.())

    return ctx.t(status.key, status.version === undefined ? undefined : { version: status.version })
  }

  return (
    <ui.SettingsSection title={ctx.t("section.title")}>
      <Show when={ctx.desktop && ctx.app.version}>
        <ui.SettingsRow id="settings-current-version" title={ctx.t("version.title")}>
          {ctx.app.version}
        </ui.SettingsRow>
      </Show>

      <ui.SettingsRow
        id="settings-release-notes"
        title={ctx.t("releaseNotes.title")}
        description={ctx.t("releaseNotes.description")}
      >
        <ui.Switch
          label={ctx.t("releaseNotes.title")}
          hideLabel
          checked={releaseNotes.value.enabled}
          onChange={(checked) =>
            releaseNotes.update((draft) => {
              draft.enabled = checked
            })
          }
        />
      </ui.SettingsRow>

      <ui.SettingsRow id="settings-check-updates" title={ctx.t("check.title")} description={description()}>
        <div class="flex flex-col gap-1">
          <ui.Button disabled={!props.action().run} onClick={() => props.run()}>
            {ctx.t(props.action().label)}
          </ui.Button>
          <Show when={props.state?.()?.managed}>
            <AdministratorLock label={ctx.t("policy.administrator")} />
          </Show>
        </div>
      </ui.SettingsRow>

      <Show when={props.reset}>
        {(reset) => (
          <ui.SettingsRow
            id="settings-reload-from-server"
            title={ctx.t("web.reset.title")}
            description={ctx.t("web.reset.description")}
          >
            <ui.Button onClick={() => reset()()}>{ctx.t("web.reset.action")}</ui.Button>
          </ui.SettingsRow>
        )}
      </Show>
    </ui.SettingsSection>
  )
}
