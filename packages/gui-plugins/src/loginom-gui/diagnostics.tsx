import { ConnectionSettingsRpc } from "@loginom-ai-agent/loginom-host/settings-rpc"
import { createKeyed, createLatest, SettingsPage, type Plugin } from "@opencode/plugin/gui"
import { BuiltinSlot, type ComposerSlotInput } from "@opencode/plugin/gui/builtin"
import { Icon } from "@opencode/ui/icon"
import { retry } from "@opencode/util/retry"
import { Schema } from "effect"
import { createMemo, createSignal, onCleanup, Show } from "solid-js"
import { diagnosticsView, transition, type Check, type Reading, type State } from "./diagnostics-machine"
import type definition from "./index"
import { profileDirectory, profileNetwork, profileService } from "./profile-service"

type Context = Parameters<Plugin.Setup<typeof definition>>[0]
type Server = NonNullable<ReturnType<typeof profileService>>
type Action = { kind: "check"; visit: symbol } | { kind: "save" }

const isUnavailable = Schema.is(Schema.Struct({ type: Schema.Literal("rpc.unavailable") }))

function readStatus<T>(signal: AbortSignal, read: (request: AbortSignal) => Promise<T>) {
  const request = AbortSignal.any([signal, AbortSignal.timeout(12_000)])

  return retry(
    () => {
      request.throwIfAborted()
      return read(request)
    },
    {
      attempts: 16,
      delay: 100,
      maxDelay: 1000,
      retryIf: (error) => !request.aborted && isUnavailable(error),
    },
  ).catch(() => undefined)
}

function readNetwork(server: Server, signal: AbortSignal) {
  return readStatus(signal, (request) => profileNetwork(server, request))
}

function readLoginom(server: Server, signal: AbortSignal) {
  return readStatus(signal, async (request) => {
    const directory = await profileDirectory(server, request)
    if (!directory) return

    const result = await server.client.rpc(ConnectionSettingsRpc).status({}, { location: { directory }, signal: request })
    if (!result.ok || !("value" in result)) return

    const address = URL.parse(result.value.url)
    // Export only the origin. A configured address can have private data in the path or its parameters.
    return {
      address: address && (address.protocol === "https:" || address.protocol === "http:") ? address.origin : null,
      state: result.value.state,
    }
  })
}

function report({ network, loginom }: Reading, model: ComposerSlotInput["model"]) {
  const error = network?.policyError

  return {
    service: network ? ("running" as const) : ("unavailable" as const),
    network: network?.mode ?? null,
    policy: error
      ? { state: "invalid" as const, file: error.file, reason: error.reason }
      : network?.policyFile
        ? { state: "valid" as const, file: network.policyFile }
        : { state: network ? ("absent" as const) : ("unknown" as const) },
    loginom: loginom ?? { address: null, state: null },
    model: model ? { provider: model.providerID, model: model.modelID } : null,
  }
}

export function registerDiagnostics(ctx: Context) {
  const { t, ui } = ctx
  const target = createMemo(
    () => {
      const server = profileService(ctx)
      return server?.connected ? { server, client: server.client, key: Symbol() } : undefined
    },
    undefined,
    { equals: (left, right) => left?.server === right?.server && left?.client === right?.client },
  )
  const [selected, setSelected] = createSignal<Pick<ComposerSlotInput, "server" | "model">>()
  const [operation, setOperation] = createSignal<State>({ kind: "idle" })
  const actions = createMemo(() => diagnosticsView(operation()))
  const reading = createLatest(target, async ({ server, key }, signal) => ({
    key,
    network: await readNetwork(server, AbortSignal.any([signal, ctx.signal])),
  }))
  const network = () => {
    const key = target()?.key
    const checked = actions().last
    if (checked && checked.key === key && checked.reading.network) return checked.reading.network
    const initial = reading.latest
    if (initial && initial.key === key) return initial.network
  }

  const model = () => {
    const value = selected()
    return value?.server === target()?.server.id ? value?.model : undefined
  }

  async function run(action: Action, owner = ctx.signal) {
    const attempt = Symbol()
    const previous = operation()
    const next = transition(previous, { type: "start", action: action.kind, attempt })
    if (next === previous) return
    setOperation(next)

    const current = target()
    const signal = AbortSignal.any([owner, ctx.signal])
    let checked: Check | undefined
    try {
      const [network, loginom] = current
        ? await Promise.all([readNetwork(current.server, signal), readLoginom(current.server, signal)])
        : []
      if (signal.aborted || current !== target()) return

      if (action.kind === "check") {
        checked = { visit: action.visit, key: current?.key, reading: { network, loginom } }
      } else {
        const content = JSON.stringify(report({ network, loginom }, model()), null, 2) + "\n"
        await ctx.system.save({ name: "loginom-diagnostics.json", content })
      }
    } catch {
      if (!signal.aborted && action.kind === "save") ctx.toast.show({ variant: "error", title: t("diagnostics.saveFailed") })
    } finally {
      setOperation((state) => transition(state, { type: "finish", attempt, checked }))
    }
  }

  const notice = "flex min-w-0 items-start gap-2 rounded-md border border-border-base bg-surface-raised-base px-3 py-2"
  const danger = "text-text-danger-base"
  const mode = (value: Reading["network"]) =>
    value ? t(`network.mode.${value.mode}`) : t("diagnostics.unknown")

  ctx.add(BuiltinSlot, {
    at: "composer.above",
    render: (input) => {
      createKeyed(
        () => (input.server === target()?.server.id ? { server: input.server, model: input.model } : undefined),
        (selection) => setSelected(selection),
      )

      return (
        <Show when={input.server === target()?.server.id && network()?.policyError}>
          <div class={notice}>
            <Icon name="warning" class={danger} aria-hidden="true" />
            <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span role="status">{t("diagnostics.composer")}</span>
              <ui.Button variant="ghost" size="small" onClick={() => ctx.layout.settings("models")}>
                {t("diagnostics.whatToDo")}
              </ui.Button>
            </div>
          </div>
        </Show>
      )
    },
  })

  ctx.add(BuiltinSlot, {
    at: "settings.banner",
    render: () => (
      <Show when={network()?.policyError}>
        {(error) => (
          <div class={notice + " mx-1 mt-2 shrink-0"}>
            <Icon name="warning" class={danger} aria-hidden="true" />
            <div class="flex min-w-0 flex-col items-start gap-1">
              <div role="alert" class="[overflow-wrap:anywhere] select-text">
                <strong class={danger}>{t("diagnostics.policyError")}</strong>
                <p>{t("diagnostics.recovery")}</p>
                <p>{t(`network.policy.${error().reason}`, { file: error().file })}</p>
              </div>
              <ui.Button size="small" disabled={actions().busy} onClick={() => void run({ kind: "save" })}>
                {t("diagnostics.save")}
              </ui.Button>
            </div>
          </div>
        )}
      </Show>
    ),
  })

  function DiagnosticsPage() {
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const visit = Symbol()
    const connection = createLatest(target, async ({ server, key }, signal) => ({
      key,
      loginom: await readLoginom(server, AbortSignal.any([signal, controller.signal, ctx.signal])),
    }))
    const checked = () => {
      const value = actions().last
      return value?.visit === visit && value.key === target()?.key ? value.reading : undefined
    }
    const current = () => {
      const result = connection.latest
      return checked() ?? { network: network(), loginom: result?.key === target()?.key ? result?.loginom : undefined }
    }
    const snapshot = createMemo(() => report(current(), model()))
    const policy = () => {
      const value = snapshot().policy

      if (value.state === "invalid") return t(`network.policy.${value.reason}`, { file: value.file })
      if (value.state === "valid") return t("diagnostics.policyValid", { file: value.file })
      if (value.state === "absent") return t("diagnostics.policyAbsent")

      return t("diagnostics.unknown")
    }
    const selectedModel = () => snapshot().model
    const problems = () =>
      [
        ...(snapshot().service === "running" ? [] : [t("diagnostics.service")]),
        ...(snapshot().policy.state === "invalid" ? [t("diagnostics.policy")] : []),
        ...(snapshot().loginom.state === "ready" ? [] : [t("title")]),
        ...(selectedModel() ? [] : [t("diagnostics.model")]),
      ].join(", ")

    return (
      <ui.SettingsLayout title={t("diagnostics.title")} description={t("diagnostics.description")}>
        <ui.SettingsSection>
          <ui.SettingsRow
            id="diagnostics-loginom"
            title="Loginom"
            description={snapshot().loginom.address ?? t("diagnostics.noAddress")}
          >
            <span>
              {snapshot().loginom.state === "ready" ? t("diagnostics.configured") : t("diagnostics.checkLoginom")}
            </span>
          </ui.SettingsRow>
          <ui.SettingsRow id="diagnostics-model" title={t("diagnostics.model")}>
            <span class="[overflow-wrap:anywhere]">
              <Show when={selectedModel()} fallback={t("diagnostics.noModel")}>
                {(value) => value().provider + " / " + value().model}
              </Show>
            </span>
          </ui.SettingsRow>
          <ui.SettingsRow id="diagnostics-help" title={t("diagnostics.help")} description={t("diagnostics.bundled")} />
          <ui.SettingsRow
            id="diagnostics-catalog"
            title={t("catalog.title")}
            description={
              snapshot().network === "device" ? t("diagnostics.catalogFile") : t("diagnostics.catalogConfigured")
            }
          />
          <ui.SettingsRow
            id="diagnostics-policy"
            title={t("diagnostics.policy")}
            description={<span class="[overflow-wrap:anywhere] select-text">{policy()}</span>}
          />
          <ui.SettingsRow id="diagnostics-network" title={t("network.title")} description={mode(current().network)} />
          <ui.SettingsRow
            id="diagnostics-service"
            title={t("diagnostics.service")}
            description={t(snapshot().service === "running" ? "diagnostics.running" : "diagnostics.unknown")}
          />
          <ui.SettingsRow
            id="diagnostics-journal"
            title={t("diagnostics.journal")}
            description={t("diagnostics.separate")}
          />
        </ui.SettingsSection>
        <Show when={checked() && !actions().checking}>
          <div class={notice} role="status">
            <span>{problems() ? t("diagnostics.attention", { problems: problems() }) : t("diagnostics.ok")}</span>
            <Show when={snapshot().policy.state === "invalid"}>
              <ui.Button size="small" onClick={() => ctx.layout.settings("network")}>
                {t("network.title")}
              </ui.Button>
            </Show>
            <Show when={snapshot().loginom.state !== "ready"}>
              <ui.Button size="small" onClick={() => ctx.layout.settings("loginom")}>
                {t("title")}
              </ui.Button>
            </Show>
            <Show when={!selectedModel()}>
              <ui.Button size="small" onClick={() => ctx.layout.settings("models")}>
                {t("diagnostics.models")}
              </ui.Button>
            </Show>
          </div>
        </Show>
        <div class="flex flex-wrap gap-2">
          <ui.Button
            variant="contrast"
            disabled={actions().busy || reading.loading || connection.loading}
            onClick={() => void run({ kind: "check", visit }, controller.signal)}
          >
            {t("diagnostics.check")}
          </ui.Button>
          <ui.Button disabled={actions().busy} onClick={() => void run({ kind: "save" }, controller.signal)}>
            {t("diagnostics.save")}
          </ui.Button>
        </div>
        <p class="text-12-regular text-v2-text-text-muted">{t("diagnostics.contents")}</p>
      </ui.SettingsLayout>
    )
  }

  ctx.add(SettingsPage, {
    id: "diagnostics",
    group: "application",
    order: 90,
    icon: "info",
    get title() {
      return t("diagnostics.title")
    },
    render: () => <DiagnosticsPage />,
  })
}
