import { Show, type Component } from "solid-js"
import { Select } from "@opencode/ui/select"
import { Switch } from "@opencode/ui/switch"
import { useLanguage } from "@/runtime/i18n/language"
import { useSettings } from "@/settings/model"
import { SettingsList } from "@/settings/list"
import { SettingsRow } from "@/settings/row"
import {
  createSoundSettingsController,
  soundOptions,
  type SoundSettingsController,
} from "@/settings/general/controllers"
import "@/settings/settings.css"

const soundSettings = {
  agent: {
    action: "settings-sounds-agent",
    title: "settings.general.sounds.agent.title",
    description: "settings.general.sounds.agent.description",
  },
  permissions: {
    action: "settings-sounds-permissions",
    title: "settings.general.sounds.permissions.title",
    description: "settings.general.sounds.permissions.description",
  },
  questions: {
    action: "settings-sounds-questions",
    title: "settings.general.sounds.questions.title",
    description: "settings.general.sounds.questions.description",
  },
  errors: {
    action: "settings-sounds-errors",
    title: "settings.general.sounds.errors.title",
    description: "settings.general.sounds.errors.description",
  },
} as const

const SoundSetting: Component<{
  kind: "agent" | "permissions" | "questions" | "errors"
  channel: SoundSettingsController["agent"]
}> = (props) => {
  const language = useLanguage()
  const config = () => soundSettings[props.kind]

  return (
    <SettingsRow title={language.t(config().title)} description={language.t(config().description)}>
      <Select
        data-action={config().action}
        options={soundOptions}
        current={props.channel.current()}
        value={(option) => option.id}
        label={(option) => language.t(option.label)}
        onHighlight={props.channel.highlight}
        onSelect={props.channel.select}
        placement="bottom-end"
        gutter={6}
      />
    </SettingsRow>
  )
}

/** The product's page: how a turn ends, when the agent waits for the person, and the sound of both. */
const ProductNotifications: Component = () => {
  const language = useLanguage()
  const settings = useSettings()

  return (
    <div class="settings-tab-body">
      <div class="settings-section">
        <SettingsList>
          <SettingsRow
            title={language.t("settings.notifications.finished.title")}
            description={language.t("settings.notifications.finished.description")}
          >
            <div data-action="settings-notifications-finished">
              <Switch
                hideLabel
                checked={settings.notifications.turnFinished()}
                onChange={settings.notifications.setTurnFinished}
              >
                {language.t("settings.notifications.finished.title")}
              </Switch>
            </div>
          </SettingsRow>
          <SettingsRow
            title={language.t("settings.general.notifications.decision.title")}
            description={language.t("settings.general.notifications.decision.description")}
          >
            <div data-action="settings-notifications-decisions">
              <Switch
                hideLabel
                checked={settings.notifications.decision()}
                onChange={settings.notifications.setDecision}
              >
                {language.t("settings.general.notifications.decision.title")}
              </Switch>
            </div>
          </SettingsRow>
          <SettingsRow
            title={language.t("settings.notifications.sound.title")}
            description={language.t("settings.notifications.sound.description")}
          >
            <div data-action="settings-notifications-sound">
              <Switch hideLabel checked={settings.sounds.enabled()} onChange={settings.sounds.setEnabled}>
                {language.t("settings.notifications.sound.title")}
              </Switch>
            </div>
          </SettingsRow>
        </SettingsList>
      </div>
    </div>
  )
}

export const SettingsNotifications: Component = () => {
  const language = useLanguage()
  const settings = useSettings()
  const sounds = createSoundSettingsController()

  return (
    <>
      <div class="settings-tab-header">
        <div class="settings-tab-header-row">
          <div class="flex flex-col gap-1">
            <h2 class="settings-tab-title">{language.t("settings.tab.notifications")}</h2>
            <span class="text-11-regular text-v2-text-text-muted">
              {language.t("settings.notifications.description")}
            </span>
          </div>
        </div>
      </div>

      <Show when={!settings.product()} fallback={<ProductNotifications />}>
        <div class="settings-tab-body settings-tab-body--sectioned">
          <div class="settings-section">
            <h3 class="settings-section-title">{language.t("settings.general.section.notifications")}</h3>
            <SettingsList>
              <SettingsRow
                title={language.t("settings.general.notifications.errors.title")}
                description={language.t("settings.general.notifications.errors.description")}
              >
                <div data-action="settings-notifications-errors">
                  <Switch
                    checked={settings.notifications.errors()}
                    onChange={(checked) => settings.notifications.setErrors(checked)}
                  />
                </div>
              </SettingsRow>
            </SettingsList>
          </div>

          <div class="settings-section">
            <h3 class="settings-section-title">{language.t("settings.general.section.sounds")}</h3>
            <SettingsList>
              <SoundSetting kind="agent" channel={sounds.agent} />
              <SoundSetting kind="permissions" channel={sounds.permissions} />
              <SoundSetting kind="questions" channel={sounds.questions} />
              <SoundSetting kind="errors" channel={sounds.errors} />
              <SettingsRow
                title={language.t("settings.general.sounds.interface.title")}
                description={language.t("settings.general.sounds.interface.description")}
              >
                <div data-action="settings-sounds-interface">
                  <Switch
                    checked={settings.sounds.interfaceEnabled()}
                    onChange={(checked) => settings.sounds.setInterfaceEnabled(checked)}
                  />
                </div>
              </SettingsRow>
            </SettingsList>
          </div>
        </div>
      </Show>
    </>
  )
}
