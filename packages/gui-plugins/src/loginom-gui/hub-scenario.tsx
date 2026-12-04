import type { HubCard } from "@loginom-ai-agent/loginom-agent/hub-catalog"
import { usePlugin, type ServerRef } from "@opencode/plugin/gui"
import { builtinContext } from "@opencode/plugin/gui/builtin"
import { Checkbox } from "@opencode/ui/checkbox"
import { uuid } from "@opencode/util/uuid"
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js"
import type { RemotePackageSelection } from "./contract"
import { scenarioOpenFailure, scenarioView, transitionScenario, type ScenarioState } from "./hub-scenario-machine"
import type definition from "./index"
import { packageConnection, type Connection } from "./package-rpc"

const messages = {
  preview: "catalog.scenario.previewFailed",
  agentIncompatible: "catalog.scenario.agentIncompatible",
  connection: "packages.statusFailed",
  changed: "catalog.scenario.connectionChanged",
  withdrawn: "catalog.scenario.withdrawn",
  nameTaken: "catalog.scenario.nameTaken",
  sessionLimit: "packages.sessionLimit",
  uncertain: "packages.uploadUncertain",
  checkFailed: "catalog.scenario.checkFailed",
  occupied: "catalog.scenario.occupied",
  loading: "catalog.scenario.checking",
  checking: "failure.checking",
  absent: "catalog.scenario.absent",
} as const

function destination(connection: Connection, name: string) {
  return JSON.stringify([connection.identity.server, connection.identity.key, name])
}

export function HubScenario(props: {
  item: HubCard
  server: () => ServerRef | undefined
  close: () => void
  openPackage: (selection: RemotePackageSelection) => void
}) {
  const ctx = usePlugin<typeof definition>()
  const { t, ui, toast, stores } = ctx
  const lifetime = new AbortController()
  const [state, setState] = createSignal<ScenarioState>({ type: "idle" })
  const view = createMemo(() => scenarioView(state()))
  const item = () => view().review?.preview.card ?? props.item
  const send = (event: Parameters<typeof transitionScenario>[1]) => setState((current) => transitionScenario(current, event))

  function forgetCopy(key: string, pending: string | undefined) {
    if (stores.scenarioCopies.value.pending[key] !== pending) return false
    stores.scenarioCopies.update((draft) => {
      delete draft.pending[key]
    })

    return true
  }

  onCleanup(() => {
    if (view().busy) toast.show({ variant: "error", title: t("packages.uploadUncertain") })
    send({ type: "dispose" })
    lifetime.abort()
  })

  async function load() {
    const attempt = Symbol()
    const next = send({ type: "load", attempt })

    if (next.type !== "loading" || next.attempt !== attempt) return

    const server = props.server()

    if (!server) return send({ type: "failed", attempt, reason: "connection" })

    try {
      const connection = await packageConnection(server, lifetime.signal)

      if (!connection) return send({ type: "failed", attempt, reason: "connection" })
      const preview = await connection.previewScenario(props.item, lifetime.signal)

      if (props.server() !== server) return send({ type: "failed", attempt, reason: "changed" })
      send({
        type: "loaded",
        attempt,
        review: { preview, connection },
        pending: !!stores.scenarioCopies.value.pending[destination(connection, preview.name)],
      })
    } catch {
      send({ type: "failed", attempt, reason: "preview" })
    }
  }

  async function open() {
    const attempt = Symbol()
    const next = send({ type: "open", attempt })

    if (next.type !== "opening" || next.attempt !== attempt) return

    const { preview, connection } = next.review
    const server = props.server()
    const verification = AbortSignal.any([lifetime.signal, AbortSignal.timeout(12_000)])

    if (!server || !(await connection.verify(verification).catch(() => false)) || props.server() !== server)
      return send({ type: "failed", attempt, reason: "changed" })

    if (lifetime.signal.aborted) return

    const key = destination(connection, preview.name)

    if (stores.scenarioCopies.value.pending[key]) return send({ type: "failed", attempt, reason: "uncertain" })

    // Keep the destination available for a read-only check after closing or reloading the dialog.
    const pending = uuid()
    stores.scenarioCopies.update((draft) => {
      draft.pending[key] = pending
    })
    let entry

    try {
      entry = await connection.openScenario(preview.ticket, lifetime.signal)
    } catch (error) {
      if (lifetime.signal.aborted) return
      const reason = scenarioOpenFailure(error)

      if (reason !== "uncertain") forgetCopy(key, pending)

      return send({ type: "failed", attempt, reason })
    }

    forgetCopy(key, pending)

    if (props.server() !== server) return send({ type: "failed", attempt, reason: "changed" })

    const result = send({
      type: "opened",
      attempt,
      selection: { kind: "loginom", package: entry, connection: connection.identity },
    })

    if (result.type === "opened") props.openPackage(result.selection)
  }

  async function check() {
    const attempt = Symbol()
    const next = send({ type: "check", attempt })

    if (next.type !== "checking" || next.attempt !== attempt) return

    const server = props.server()

    if (!server) return send({ type: "checkFailed", attempt })
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(45_000)])
    const name = next.review.preview.name
    const key = destination(next.review.connection, name)
    const pending = stores.scenarioCopies.value.pending[key]

    try {
      const connection = await packageConnection(server, signal)

      if (!connection || destination(connection, name) !== key) return send({ type: "checkFailed", attempt })
      const folder = await connection.list("/user", signal)

      if (!(await connection.verify(signal)) || props.server() !== server) return send({ type: "checkFailed", attempt })
      signal.throwIfAborted()
      const occupied = folder.packages.some((entry) => entry.path === "/user/" + name)

      if (!occupied && !forgetCopy(key, pending)) return send({ type: "checkFailed", attempt })
      send({ type: "checked", attempt, occupied })
    } catch {
      send({ type: "checkFailed", attempt })
    }
  }

  onMount(() => void load())

  return (
    <ui.Dialog
      title={item().title}
      description={item().summary}
      footer={
        <>
          <ui.Button disabled={view().busy} onClick={props.close}>{t("packages.cancel")}</ui.Button>
          <Show when={view().canCheck}>
            <ui.Button variant="contrast" disabled={!props.server()} onClick={() => void check()}>
              {t("failure.check")}
            </ui.Button>
          </Show>
          <Show when={view().error === "occupied"}>
            <ui.Button variant="contrast" onClick={() => {
              props.close()
              builtinContext(ctx).router.openPage("packages")
            }}>
              {t("packages.openPage")}
            </ui.Button>
          </Show>
          <Show when={view().canRetry}>
            <ui.Button onClick={() => void load()} disabled={!props.server()}>{t("catalog.hub.retry")}</ui.Button>
          </Show>
          <Show when={view().confirmation !== undefined}>
            <ui.Button variant="contrast" disabled={!view().canOpen || !props.server()} onClick={() => void open()}>
              {t(view().busy ? "packages.copying" : "packages.copy")}
            </ui.Button>
          </Show>
        </>
      }
    >
      <div class="flex max-h-[calc(100dvh-14rem)] flex-col gap-4 overflow-y-auto break-words text-sm leading-5">
        <p>{t(`catalog.tier.${item().tier}`)} · {item().publisher}</p>
        <Show when={view().review}>
          {(value) => (
            <section>
              <h3 class="font-semibold">README.md</h3>
              <p class="whitespace-pre-wrap">{value().preview.readme}</p>
            </section>
          )}
        </Show>
        <section>
          <h3 class="font-semibold">{t("catalog.hub.evidence")}</h3>
          <p>{t("catalog.hub.evidenceNone")}</p>
        </section>
        <dl class="grid grid-cols-2 gap-3">
          <div>
            <dt class="font-semibold">{t("catalog.hub.version")}</dt>
            <dd>{item().version}</dd>
          </div>
          <div>
            <dt class="font-semibold">{t("catalog.hub.size")}</dt>
            <dd>{t("catalog.hub.bytes", { size: item().size })}</dd>
          </div>
          <div>
            <dt class="font-semibold">{t("catalog.compatibility")}</dt>
            <dd>Loginom AI Agent {item().requires.agent}</dd>
            <Show when={item().requires.loginom}>{(range) => <dd>Loginom {range()}</dd>}</Show>
            <Show when={view().review}>
              {(value) => (
                <Show when={value().preview.compatibility} fallback={<dd>{t("catalog.scenario.versionUnknown")}</dd>}>
                  {(compatibility) => (
                    <dd>{t(compatibility().supported ? "catalog.scenario.compatible" : "catalog.scenario.incompatible", {
                      version: compatibility().version,
                    })}</dd>
                  )}
                </Show>
              )}
            </Show>
          </div>
          <div>
            <dt class="font-semibold">{t("catalog.hub.network")}</dt>
            <dd>{t(item().needs.internet ? "catalog.hub.internetNeeded" : "catalog.hub.offline")}</dd>
          </div>
        </dl>
        <Show when={view().status}>{(status) => <p role="status">{t(messages[status()])}</p>}</Show>
        <Show when={view().error}>{(error) => <p role="alert">{t(messages[error()])}</p>}</Show>
        <Show when={view().confirmation !== undefined && view().review}>
          {(review) => (
            <Checkbox
              appearance="compact"
              checked={view().confirmation === true}
              onChange={(confirmed) => send({ type: "confirmed", confirmed })}
              disabled={view().busy}
            >
              {t("catalog.scenario.confirm", { name: review().preview.name })}
            </Checkbox>
          )}
        </Show>
      </div>
    </ui.Dialog>
  )
}
