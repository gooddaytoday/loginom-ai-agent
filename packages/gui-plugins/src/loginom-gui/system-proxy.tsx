import { usePlugin } from "@opencode/plugin/gui"
import { showToast } from "@opencode/ui/toast"
import { createSignal } from "solid-js"
import { SystemProxy } from "./contract"
import type definition from "./index"

/** Desktop's own switch: its main process answers, so it works while the service does not. */
export function SystemProxyRow(props: { closed: boolean }) {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const proxy = ctx.use(SystemProxy)

  const client = () => {
    const live = proxy()

    return live.status === "active" ? live.value : undefined
  }

  const setting = () => client()?.state()

  const [saving, setSaving] = createSignal(false)

  const write = async (enabled: boolean) => {
    const active = client()

    if (!active || saving()) return
    setSaving(true)

    try {
      await active.set(enabled, { signal: ctx.signal })
    } catch {
      if (!ctx.signal.aborted) showToast({ variant: "error", title: ctx.t("proxy.writeFailed") })
    } finally {
      if (!ctx.signal.aborted) setSaving(false)
    }
  }

  const description = () => {
    if (props.closed) return ctx.t("network.proxy.closed")
    const current = setting()

    if (!current) return ctx.t("proxy.unavailable")

    const base = ctx.t("proxy.description")

    return current.status === "none" ? base : `${base} ${ctx.t(`proxy.${current.status}`)}`
  }

  return (
    <ui.SettingsRow id="settings-system-proxy" title={ctx.t("proxy.title")} description={description()}>
      <ui.Switch
        label={ctx.t("proxy.title")}
        hideLabel
        disabled={!setting() || saving() || props.closed}
        checked={setting()?.enabled ?? true}
        onChange={write}
      />
    </ui.SettingsRow>
  )
}
