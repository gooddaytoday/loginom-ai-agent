import { usePlugin } from "@opencode/plugin/gui"
import { createSignal, onCleanup, Show } from "solid-js"
import { hubConfirmationView, transitionHubConfirmation, type HubConfirmation } from "./hub-confirm-machine"
import type definition from "./index"

export function HubConfirm(props: {
  title: string
  description: string
  action: string
  run: (signal: AbortSignal) => Promise<void>
  close: () => void
}) {
  const { t, ui } = usePlugin<typeof definition>()
  const [state, setState] = createSignal<HubConfirmation>({ type: "idle" })
  const view = () => hubConfirmationView(state())

  const send = (event: Parameters<typeof transitionHubConfirmation>[1]) =>
    setState((current) => transitionHubConfirmation(current, event))

  const lifetime = new AbortController()

  onCleanup(() => {
    send({ type: "dispose" })
    lifetime.abort()
  })

  async function confirm() {
    const attempt = Symbol()
    const next = send({ type: "confirm", attempt })

    if (next.type !== "pending" || next.attempt !== attempt) return

    try {
      await props.run(lifetime.signal)

      if (send({ type: "done", attempt }).type === "done") props.close()
    } catch {
      send({ type: "failed", attempt })
    }
  }

  return (
    <ui.Dialog
      title={props.title}
      description={props.description}
      footer={
        <>
          <ui.Button onClick={props.close}>{t("catalog.hub.cancel")}</ui.Button>
          <ui.Button variant="contrast" disabled={!view().canConfirm} onClick={() => void confirm()}>
            {props.action}
          </ui.Button>
        </>
      }
    >
      <Show when={view().failed}>
        <p role="alert">{t("catalog.hub.operationFailed")}</p>
      </Show>
    </ui.Dialog>
  )
}
