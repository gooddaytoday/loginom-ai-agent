import {
  Definition as ConnectionsRpc,
  type NetworkConnections,
} from "@loginom-ai-agent/loginom-host/network-connections-rpc"
import { Definition, type Mode } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
import { createKeyed, usePlugin } from "@opencode/plugin/gui"
import { Collapsible } from "@opencode/ui/collapsible"
import { TextField } from "@opencode/ui/text-field"
import { retry } from "@opencode/util/retry"
import { Schema } from "effect"
import { createMemo, createSignal, onCleanup, Show, untrack } from "solid-js"
import type definition from "./index"
import { AppRestart, NetworkLock } from "./contract"
import { openModelServer } from "./model-server-dialog"
import { AdministratorWindow } from "./network/administrator"
import { closing, shownModels, type Live, type Model } from "./network/connections"
import { initial, transition, type Command, type State } from "./network/machine"
import { AllowedSection, ClosingWindow, ModeSection, type ConnectionActions } from "./network/mode"
import { profileDirectory, profileService } from "./profile-service"
import { SystemProxyRow } from "./system-proxy"
import { DesktopUpdateStatus } from "../updater/contract"

const isUnavailable = Schema.is(Schema.Struct({ type: Schema.Literal("rpc.unavailable") }))

/** The service refuses its methods while the folder of a window without conversations still loads. */
const readLoaded = <T,>(read: () => Promise<T>, signal: AbortSignal) =>
  retry(read, {
    attempts: 20,
    delay: 100,
    maxDelay: 1_000,
    retryIf: (error) => !signal.aborted && isUnavailable(error),
  }).catch(() => undefined)

const details: readonly (string | undefined)[] = [
  "network-proxy",
  "network-port",
  "network-updates",
  "settings-system-proxy",
]

export default function NetworkPage(props: {
  /** The live connection of the form «Loginom»; `watch` keeps it fresh while the page is open. */
  connection: { readonly live: () => Live; readonly watch: () => void }
  /** The row settings search reveals. */
  target?: string
}) {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const [connections, setConnections] = createSignal<NetworkConnections>()
  const [connectionsRead, setConnectionsRead] = createSignal(false)
  const [expanded, setExpanded] = createSignal(false)
  props.connection.watch()
  createKeyed(
    () => (details.includes(props.target) ? props.target : undefined),
    () => setExpanded(true),
  )
  const [state, setState] = createSignal<State>(initial)
  const updater = ctx.use(DesktopUpdateStatus)

  const updateDescription = () => {
    const status = updater()
    const update = status.status === "active" ? status.value() : undefined

    if (!update || update.status === "disabled")
      return ctx.t(`network.updates.blocked.${update?.reason ?? "unavailable"}`)

    return ctx.t(`network.updates.${update.managed ? "managed" : "online"}.${update.delivery ?? "manual"}`)
  }

  const target = createMemo(() => {
    const server = profileService(ctx)

    return server?.connected ? { server, client: server.client } : undefined
  })

  const form = () => {
    const value = state()

    return "status" in value ? value : undefined
  }

  const port = () => form()?.status.port

  // A port the service could not take is news, not a detail.
  createKeyed(
    () => port()?.fallback,
    () => setExpanded(true),
  )

  const portDescription = () => {
    const current = port()?.current

    return current === undefined ? ctx.t("network.port.unavailable") : ctx.t("network.port.current", { port: current })
  }

  // The contour connects to its own addresses directly, whatever proxy the computer names.
  const proxy = () => (network()?.mode === "closed" ? { source: "closed" as const, hosts: [] } : form()?.status.proxy)

  const issue = () => {
    const value = state()

    return value.type === "ready" ? value.issue : undefined
  }

  const reconciling = () => state().type === "reconciling"
  const busy = () => form()?.type !== "ready"
  const network = () => form()?.status.network

  const nativeLock = ctx.use(NetworkLock)
  const appRestart = ctx.use(AppRestart)
  let controller: AbortController | undefined

  function dispatch(event: Parameters<typeof transition>[1]) {
    const next = transition(untrack(state), event)
    setState(next.state)

    if (next.command) void run(next.command)
  }

  async function connect(signal: AbortSignal) {
    const selected = untrack(target)
    const directory = await profileDirectory(selected?.server, signal)

    return {
      selected,
      rpc: selected?.client.rpc(Definition),
      options: directory ? { location: { directory }, signal } : undefined,
    }
  }

  async function readConnections(signal: AbortSignal) {
    const { selected, options } = await connect(signal)
    const rpc = selected?.client.rpc(ConnectionsRpc)
    const answer = options && rpc && (await readLoaded(() => rpc.status({}, options), signal))
    const found = answer && { ...answer, models: shownModels(answer.models) }

    // A read that ran out of time is an answer, too: the page says that it does not know.
    if (ctx.signal.aborted || untrack(target) !== selected) return
    setConnectionsRead(true)

    // An equal answer keeps the rows, and with them the focus.
    if (found && JSON.stringify(found) !== JSON.stringify(untrack(connections))) setConnections(found)

    return found
  }

  async function run(command: Command) {
    controller?.abort()

    if (command.type === "cancel") return
    controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, ctx.signal, AbortSignal.timeout(12_000)])
    const { rpc, options } = await connect(signal)

    switch (command.type) {
      case "status": {
        const status = options && rpc && (await readLoaded(() => rpc.status({}, options), signal))
        dispatch({ type: "loaded", attempt: command.attempt, status })

        if (status) void readConnections(signal)
        break
      }

      case "save-mode": {
        if (options) await rpc?.saveMode({ mode: command.mode }, options).catch(() => undefined)
        dispatch({ type: "mode-saved", attempt: command.attempt })
        break
      }

      case "save": {
        const result = options && (await rpc?.savePort({ port: command.port }, options).catch(() => undefined))
        dispatch({ type: "saved", attempt: command.attempt, result })
        break
      }
    }
  }

  /** A running agent loses the requests the contour forbids, so the person decides. Unknown counts as running. */
  async function agreesToClose() {
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(5_000)])

    const [active, found] = await Promise.all([
      target()
        ?.client.session.active({ signal })
        .catch(() => undefined),
      readConnections(signal),
    ])

    const running = !active || Object.keys(active).length > 0
    const known = found ?? connections()

    if (known && !closing(known).works) {
      const answer = await new Promise<"connect" | "close" | "cancel">((resolve) => {
        const dialog = ctx.dialogs.open(() => (
          <ClosingWindow
            connections={known}
            running={running}
            answer={(value) => {
              resolve(value)
              dialog.close()
            }}
          />
        ))
      })

      if (answer === "connect") {
        if (closing(known).loginom) actions.loginom()
        else actions.server()
      }

      return answer === "close"
    }

    return (
      !running ||
      ctx.dialogs.confirm({
        title: ctx.t("network.mode.confirm"),
        description: ctx.t("network.mode.confirm.description"),
        confirm: ctx.t("network.mode.confirm.action"),
      })
    )
  }

  let asking = false

  async function choose(mode: Mode) {
    if (asking) return
    asking = true

    try {
      if (mode === "closed" && !(await agreesToClose())) return
      dispatch({ type: "choose", mode })
    } finally {
      asking = false
    }
  }

  const actions: ConnectionActions = {
    loginom: () => ctx.layout.settings("loginom"),
    server: (model) => void openServer(model),
  }

  const location = () => {
    const directory = target()?.server.data.location.default().directory

    return directory ? { directory } : undefined
  }

  async function openServer(model?: Model) {
    const selected = target()

    if (!selected) return

    const saved = await openModelServer(ctx, {
      client: selected.client,
      directory: location()?.directory,
      provider: model?.providerID,
      keyOnly: model?.administrator,
    })

    if (saved && !ctx.signal.aborted) void readConnections(AbortSignal.any([ctx.signal, AbortSignal.timeout(5_000)]))
  }

  function openAdministrator() {
    const selected = target()
    const found = connections()

    if (!selected || !found) return

    ctx.dialogs.open((dialog) => (
      <AdministratorWindow
        connections={found}
        managed={!!network()?.managed}
        client={selected.client}
        location={location()}
        close={dialog.close}
        changed={() => dispatch({ type: "refresh" })}
      />
    ))
  }

  /** The administrator's file and other pages change the network under this one. The form reloads only for a change. */
  async function follow() {
    const before = untrack(state)

    if (before.type !== "ready" || document.hidden) return
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(2_500)])
    const { rpc, options } = await connect(signal)

    const [status] = await Promise.all([
      options && rpc?.status({}, options).catch(() => undefined),
      readConnections(signal),
    ])

    if (status && untrack(state) === before && JSON.stringify(status.network) !== JSON.stringify(before.status.network))
      dispatch({ type: "refresh" })
  }

  const following = setInterval(() => void follow(), 3_000)
  onCleanup(() => clearInterval(following))

  const restart = () => {
    const native = appRestart()

    // The app asks about unsaved packages itself; a refusal leaves everything as it is.
    if (ctx.desktop && native.status === "active") return () => void native.value.restart().catch(() => undefined)
  }

  const reload = () => {
    setConnections(undefined)
    setConnectionsRead(false)
    dispatch({ type: "target", available: !!target() })
  }

  createKeyed(target, reload, { otherwise: reload })
  onCleanup(() => dispatch({ type: "dispose" }))

  return (
    <ui.SettingsLayout title={ctx.t("network.title")} description={ctx.t("network.description")}>
      <Show
        when={form()}
        fallback={
          <div class="flex items-center gap-3" role="status">
            {ctx.t(state().type === "loading" ? "network.loading" : "network.unavailable")}
            <Show when={state().type === "unavailable" && target()}>
              <ui.Button onClick={reload}>{ctx.t("network.retry")}</ui.Button>
            </Show>
          </div>
        }
      >
        <Show when={network()}>
          {(value) => (
            <>
              <ModeSection
                network={value()}
                busy={busy()}
                failure={form()?.modeIssue}
                choose={(mode) => void choose(mode)}
                restart={restart()}
              />
              <Show when={value().mode === "closed" && !value().issue}>
                <AllowedSection
                  connections={connections()}
                  loading={!connectionsRead()}
                  network={value()}
                  live={props.connection.live()}
                  actions={actions}
                />
              </Show>
              <Show when={ctx.desktop && nativeLock().status === "active"}>
                <ui.SettingsSection>
                  <ui.SettingsRow
                    id="network-administrator"
                    title={ctx.t(value().managed ? "network.administrator" : "network.admin.title")}
                    description={ctx.t(
                      value().managed ? "network.administrator.managed" : "network.administrator.description",
                    )}
                  >
                    <ui.Button disabled={!connections()} onClick={openAdministrator}>
                      {ctx.t(value().managed ? "network.administrator.edit" : "network.administrator.open")}
                    </ui.Button>
                  </ui.SettingsRow>
                </ui.SettingsSection>
              </Show>
            </>
          )}
        </Show>
      </Show>
      <Collapsible open={expanded()} onOpenChange={setExpanded}>
        <Collapsible.Trigger class="group w-fit gap-1.5 text-13-regular text-v2-text-text-muted hover:text-v2-text-text-base">
          <ui.Icon
            name="chevron-right"
            size="small"
            class="transition-transform group-data-[expanded]:rotate-90 motion-reduce:transition-none"
          />
          {ctx.t(ctx.desktop ? "network.details.desktop" : "network.details")}
        </Collapsible.Trigger>
        <Collapsible.Content class="flex flex-col gap-4 pt-3">
          <Show when={form()}>
            <ui.SettingsSection>
              <ui.SettingsRow
                id="network-proxy"
                title={ctx.t("network.proxy")}
                description={ctx.t(`network.proxy.${proxy()?.source ?? "unavailable"}`)}
              >
                <Show when={proxy()?.hosts.length}>
                  <span class="max-w-[min(20rem,100%)] [overflow-wrap:anywhere]">{proxy()?.hosts.join(", ")}</span>
                </Show>
              </ui.SettingsRow>
              <ui.SettingsRow id="network-port" title={ctx.t("network.port")} description={portDescription()}>
                <Show when={port()?.editable}>
                  <form
                    class="flex flex-wrap items-center gap-2"
                    onSubmit={(event) => {
                      event.preventDefault()
                      dispatch({ type: "save" })
                    }}
                  >
                    <div class="w-24">
                      <TextField
                        type="text"
                        inputmode="numeric"
                        label={ctx.t("network.port.next")}
                        hideLabel
                        validationState={issue() && issue() !== "unconfirmed" ? "invalid" : "valid"}
                        aria-describedby="loginom-network-port-message"
                        value={form()?.draft ?? ""}
                        disabled={busy()}
                        onChange={(draft) => dispatch({ type: "edit", draft })}
                      />
                    </div>
                    <ui.Button
                      type="submit"
                      variant="contrast"
                      disabled={busy() || form()?.draft === String(port()?.saved)}
                    >
                      {ctx.t("save")}
                    </ui.Button>
                  </form>
                </Show>
              </ui.SettingsRow>
            </ui.SettingsSection>
            <Show when={port()?.editable && port()}>
              {(status) => (
                <div id="loginom-network-port-message" class="text-12-regular text-v2-text-text-muted">
                  <p role="status">
                    {ctx.t(
                      reconciling()
                        ? "network.port.reconciling"
                        : status().fallback === status().saved
                          ? "network.port.fallback"
                          : status().saved === status().current
                            ? "network.port.restart"
                            : "network.port.pending",
                      {
                        port: status().saved,
                        current: status().current,
                      },
                    )}
                  </p>
                  <Show when={issue()}>
                    {(error) => <p role="alert">{ctx.t(`network.port.error.${error()}`, { maximum: status().maximum })}</p>}
                  </Show>
                </div>
              )}
            </Show>
          </Show>
          <Show when={ctx.desktop}>
            <ui.SettingsSection>
              <SystemProxyRow closed={network()?.mode === "closed"} />
              <ui.SettingsRow
                id="network-updates"
                title={ctx.t("network.updates")}
                description={updateDescription()}
              />
            </ui.SettingsSection>
          </Show>
        </Collapsible.Content>
      </Collapsible>
    </ui.SettingsLayout>
  )
}
