import { usePlugin } from "@opencode/plugin/gui"
import { createSignal, onCleanup, Show } from "solid-js"
import type definition from "./index"

export function HubConfirm(props: {
  title: string
  description: string
  action: string
  run: (signal: AbortSignal) => Promise<void>
  close: () => void
}) {
  const { t, ui } = usePlugin<typeof definition>()
  const [state, setState] = createSignal<"idle" | "pending" | "failed">("idle")
  const lifetime = new AbortController()
  onCleanup(() => lifetime.abort())

  async function confirm() {
    if (state() === "pending") return
    setState("pending")
    try {
      await props.run(lifetime.signal)
      if (!lifetime.signal.aborted) props.close()
    } catch {
      if (!lifetime.signal.aborted) setState("failed")
    }
  }

  return (
    <ui.Dialog
      title={props.title}
      description={props.description}
      footer={
        <>
          <ui.Button onClick={props.close}>{t("catalog.hub.cancel")}</ui.Button>
          <ui.Button variant="contrast" disabled={state() === "pending"} onClick={() => void confirm()}>
            {props.action}
          </ui.Button>
        </>
      }
    >
      <Show when={state() === "failed"}>
        <p role="alert">{t("catalog.hub.operationFailed")}</p>
      </Show>
    </ui.Dialog>
  )
}
