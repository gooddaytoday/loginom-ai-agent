import type { HubCard, HubScenarioPreview } from "@loginom-ai-agent/loginom-agent/hub-catalog"
import { usePlugin, type ServerRef } from "@opencode/plugin/gui"
import { Checkbox } from "@opencode/ui/checkbox"
import { Schema } from "effect"
import { createSignal, onCleanup, onMount, Show } from "solid-js"
import type { RemotePackageSelection } from "./contract"
import type definition from "./index"
import { packageConnection, type Connection } from "./package-rpc"

const errorCode = Schema.decodeUnknownOption(Schema.Struct({ type: Schema.String }))

export function HubScenario(props: {
  item: HubCard
  server: () => ServerRef | undefined
  close: () => void
  openPackage: (selection: RemotePackageSelection) => void
}) {
  const { t, ui, toast } = usePlugin<typeof definition>()
  const lifetime = new AbortController()
  const [review, setReview] = createSignal<{ preview: HubScenarioPreview; connection: Connection }>()
  const [confirmed, setConfirmed] = createSignal(false)
  const [loading, setLoading] = createSignal(false)
  const [opening, setOpening] = createSignal(false)
  const [failure, setFailure] = createSignal<
    "preview" | "connection" | "changed" | "withdrawn" | "nameTaken" | "uncertain" | "sessionLimit" | "upload"
  >()
  const mayOpen = () => confirmed() && review()?.preview.compatibility?.supported !== false &&
    !failure() && !opening() && !!props.server()
  const item = () => review()?.preview.card ?? props.item

  onCleanup(() => {
    if (opening()) toast.show({ variant: "error", title: t("packages.uploadUncertain") })
    lifetime.abort()
  })

  async function load() {
    const server = props.server()
    if (!server || loading()) return
    setLoading(true)
    setFailure(undefined)
    setConfirmed(false)
    setReview(undefined)
    try {
      const connection = await packageConnection(server, lifetime.signal)
      if (!connection) return setFailure("connection")
      const preview = await connection.previewScenario(item(), lifetime.signal)
      if (!lifetime.signal.aborted) setReview({ preview, connection })
    } catch {
      if (!lifetime.signal.aborted) setFailure("preview")
    } finally {
      setLoading(false)
    }
  }

  async function open() {
    const current = review()
    const server = props.server()
    if (!current || !server || !mayOpen()) return
    setOpening(true)
    let selection: RemotePackageSelection | undefined
    try {
      if (!(await current.connection.verify(lifetime.signal)) || props.server() !== server)
        return setFailure("changed")
      const entry = await current.connection.openScenario(current.preview.ticket, lifetime.signal)
      if (props.server() === server && !lifetime.signal.aborted)
        selection = { kind: "loginom", package: entry, connection: current.connection.identity }
      else if (!lifetime.signal.aborted) setFailure("changed")
    } catch (error) {
      if (lifetime.signal.aborted) return
      const code = errorCode(error)
      switch (code._tag === "Some" ? code.value.type : undefined) {
        case "revoked": setFailure("withdrawn"); break
        case "connection_changed": setFailure("changed"); break
        case "name_taken": setFailure("nameTaken"); break
        case "session_limit": setFailure("sessionLimit"); break
        case "preview":
        case "invalid":
        case "blocked": setFailure("preview"); break
        case "unavailable": setFailure("upload"); break
        default: setFailure("uncertain")
      }
    } finally {
      setOpening(false)
    }
    if (selection) props.openPackage(selection)
  }

  onMount(() => void load())

  const errorMessage = () => {
    switch (failure()) {
      case "preview": return t("catalog.scenario.previewFailed")
      case "connection": return t("packages.statusFailed")
      case "changed": return t("catalog.scenario.connectionChanged")
      case "withdrawn": return t("catalog.scenario.withdrawn")
      case "nameTaken": return t("catalog.scenario.nameTaken")
      case "uncertain": return t("packages.uploadUncertain")
      case "sessionLimit": return t("packages.sessionLimit")
      case "upload": return t("packages.uploadFailed")
    }
  }

  return (
    <ui.Dialog
      title={item().title}
      description={item().summary}
      footer={
        <>
          <ui.Button disabled={opening()} onClick={props.close}>{t("packages.cancel")}</ui.Button>
          <Show when={failure() && props.server()}>
            <ui.Button onClick={() => void load()}>{t("catalog.hub.retry")}</ui.Button>
          </Show>
          <ui.Button variant="contrast" disabled={!review() || !mayOpen()} onClick={() => void open()}>
            {t(opening() ? "packages.copying" : "packages.copy")}
          </ui.Button>
        </>
      }
    >
      <div class="flex max-h-[calc(100dvh-14rem)] flex-col gap-4 overflow-y-auto break-words text-sm leading-5">
        <p>{t(`catalog.tier.${item().tier}`)} · {item().publisher}</p>
        <Show when={review()}>
          {(value) => (
            <section>
              <h3 class="font-semibold">README.md</h3>
              <p class="whitespace-pre-wrap">{value().preview.readme}</p>
            </section>
          )}
        </Show>
        <section>
          <h3 class="font-semibold">{t("catalog.compatibility")}</h3>
          <p>Loginom AI Agent {item().requires.agent}</p>
          <Show when={item().requires.loginom}>
            {(range) => <p>Loginom {range()}</p>}
          </Show>
          <Show when={review()} keyed>
            {(value) => (
              <Show when={value.preview.compatibility} fallback={<p>{t("catalog.scenario.versionUnknown")}</p>}>
                {(compatibility) => (
                  <p>{t(compatibility().supported ? "catalog.scenario.compatible" : "catalog.scenario.incompatible", {
                    version: compatibility().version,
                  })}</p>
                )}
              </Show>
            )}
          </Show>
        </section>
        <Show when={loading()}><p role="status">{t("catalog.scenario.checking")}</p></Show>
        <Show when={errorMessage()}>
          {(message) => <p role="alert">{message()}</p>}
        </Show>
        <Show when={review() && review()?.preview.compatibility?.supported !== false && !failure()}>
          <Checkbox appearance="compact" checked={confirmed()} onChange={setConfirmed} disabled={opening()}>
            {t("catalog.scenario.confirm", { name: review()?.preview.name ?? "" })}
          </Checkbox>
        </Show>
      </div>
    </ui.Dialog>
  )
}
