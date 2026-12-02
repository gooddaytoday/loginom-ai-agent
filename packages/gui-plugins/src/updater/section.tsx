import { createMemo, Show } from "solid-js"
import { createLatest, usePlugin } from "@opencode/plugin/gui"
import { AdministratorLock } from "../administrator-lock"
import { profileNetwork, profileService } from "../loginom-gui/contract"
import type definition from "./index"
import type en from "./i18n/en"

/** The one update action the row offers: its label, and whether it runs now. */
export type UpdatesAction = { readonly label: keyof typeof en; readonly run?: string }

export default function UpdatesSection(props: {
  action: () => UpdatesAction
  run: () => void
  /** Web only: drop the saved copy of the app and load the server's build. */
  reset?: () => void
}) {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const releaseNotes = ctx.stores.releaseNotes

  const service = createMemo(() => {
    const server = profileService(ctx)

    return server?.connected ? server : undefined
  })

  const policy = createLatest(service, async (server, signal) => ({
    network: await profileNetwork(server, signal),
    server,
  }))

  const locked = () => {
    const current = policy.latest

    return current?.server === service() && current?.network?.updates !== undefined
  }

  return (
    <ui.SettingsSection title={ctx.t("section.title")}>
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

      <ui.SettingsRow id="settings-check-updates" title={ctx.t("check.title")} description={ctx.t("check.description")}>
        <div class="flex flex-col gap-1">
          <ui.Button disabled={!props.action().run} onClick={() => props.run()}>
            {ctx.t(props.action().label)}
          </ui.Button>
          <Show when={locked()}>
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
