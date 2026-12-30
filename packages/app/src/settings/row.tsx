import { Show, type Component, type JSX } from "solid-js"
import { useSettings } from "./model"
import "@/settings/settings.css"

export interface SettingsRowProps {
  /** The row's target in the settings search. The product hides some rows by it. */
  id?: string
  title: string | JSX.Element
  description: string | JSX.Element
  children: JSX.Element
  align?: "start"
}

export const SettingsRow: Component<SettingsRowProps> = (props) => {
  const settings = useSettings()

  return (
    <Show when={!props.id || settings.offers(props.id)}>
      <div data-component="settings-row" data-align={props.align}>
        <div data-slot="settings-row-copy">
          <div data-slot="settings-row-title">{props.title}</div>
          <div data-slot="settings-row-description">{props.description}</div>
        </div>
        <div data-slot="settings-row-control">{props.children}</div>
      </div>
    </Show>
  )
}
