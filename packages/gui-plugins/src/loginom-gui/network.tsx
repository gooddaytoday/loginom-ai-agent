import { Definition, type Mode, type Status } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
import { createKeyed, usePlugin } from "@opencode/plugin/gui"
import { TextField } from "@opencode/ui/text-field"
import { retry } from "@opencode/util/retry"
import { Schema } from "effect"
import { createMemo, createSignal, onCleanup, Show, untrack } from "solid-js"
import type definition from "./index"
import { NetworkLock, type NetworkLockResult } from "./contract"
import { copyText } from "./copy"
import { initial, transition, type Command, type LockState, type State } from "./network/machine"
import { ManualLock, NetworkModeSection } from "./network/mode"
import { profileDirectory, profileService } from "./profile-service"
import { DesktopUpdateStatus } from "../updater/contract"

const isUnavailable = Schema.is(Schema.Struct({ type: Schema.Literal("rpc.unavailable") }))

/** The service refuses its methods while the folder of a window without conversations still loads. */
const readStatus = (read: () => Promise<Status>, signal: AbortSignal) =>
  retry(read, {
    attempts: 20,
    delay: 100,
    maxDelay: 1_000,
    retryIf: (error) => !signal.aborted && isUnavailable(error),
  }).catch(() => undefined)

export default function NetworkPage() {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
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

  // «Интернет» without the choice and without an administrator is what the app always was; there is nothing to show.
  const visibleNetwork = () => {
    const value = network()

    return value && (value.selectable || value.managed || value.issue || value.mode === "closed") ? value : undefined
  }

  const nativeLock = ctx.use(NetworkLock)
  const [lock, setLock] = createSignal<LockState>("idle")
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
      rpc: selected?.client.rpc(Definition),
      options: directory ? { location: { directory }, signal } : undefined,
    }
  }

  async function run(command: Command) {
    controller?.abort()

    if (command.type === "cancel") return
    controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, ctx.signal, AbortSignal.timeout(12_000)])
    const { rpc, options } = await connect(signal)

    switch (command.type) {
      case "status": {
        const status = options && rpc && (await readStatus(() => rpc.status({}, options), signal))
        dispatch({ type: "loaded", attempt: command.attempt, status })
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
  async function choose(mode: Mode) {
    if (mode === "closed") {
      const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(5_000)])

      const active = await target()
        ?.client.session.active({ signal })
        .catch(() => undefined)

      if (!active || Object.keys(active).length > 0) {
        const confirmed = await ctx.dialogs.confirm({
          title: ctx.t("network.mode.confirm"),
          description: ctx.t("network.mode.confirm.description"),
          confirm: ctx.t("network.mode.confirm.action"),
        })

        if (!confirmed) return
      }
    }

    dispatch({ type: "choose", mode })
  }

  async function applyLock() {
    const current = network()
    const native = nativeLock()

    if (!current || native.status !== "active" || lock() === "waiting") return
    setLock("waiting")

    const result = await native.value
      .apply(
        current.managed
          ? { unlock: true }
          : { mode: current.saved, allowed: current.saved === "closed" ? current.allowed : [] },
      )
      .catch((): NetworkLockResult => ({ status: "failed" }))

    if (ctx.signal.aborted) return
    setLock(result.status === "failed" ? "failed" : "idle")

    if (result.status === "manual")
      ctx.dialogs.open((dialog) => (
        <ManualLock
          file={result.file}
          text={result.text}
          close={dialog.close}
          copy={(text) => void copyText(ctx, text)}
        />
      ))
    dispatch({ type: "refresh" })
  }

  /** The administrator's file counts whatever page is open. The form reloads only when the network has changed. */
  async function follow() {
    const before = untrack(state)

    if (before.type !== "ready" || document.hidden) return
    const { rpc, options } = await connect(AbortSignal.any([ctx.signal, AbortSignal.timeout(2_500)]))
    const status = options && (await rpc?.status({}, options).catch(() => undefined))

    if (status && untrack(state) === before && JSON.stringify(status.network) !== JSON.stringify(before.status.network))
      dispatch({ type: "refresh" })
  }

  const following = setInterval(() => void follow(), 3_000)
  onCleanup(() => clearInterval(following))

  const reload = () => dispatch({ type: "target", available: !!target() })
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
        <Show when={visibleNetwork()}>
          {(value) => (
            <NetworkModeSection
              network={value()}
              busy={busy()}
              failure={form()?.modeIssue}
              choose={(mode) => void choose(mode)}
              lockable={!!ctx.desktop && nativeLock().status === "active"}
              lock={lock()}
              applyLock={() => void applyLock()}
            />
          )}
        </Show>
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
          <ui.SettingsRow
            id="network-updates"
            title={ctx.t("network.updates")}
            description={updateDescription()}
          />
        </ui.SettingsSection>
      </Show>
    </ui.SettingsLayout>
  )
}
