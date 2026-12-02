import { Definition, type Network } from "@loginom-ai-agent/loginom-host/network-settings-rpc"
import { ConnectionSettingsRpc } from "@loginom-ai-agent/loginom-host/settings-rpc"
import { createKeyed, SettingsPage, type Plugin } from "@opencode/plugin/gui"
import { BuiltinSlot, type ComposerSlotInput } from "@opencode/plugin/gui/builtin"
import { Icon } from "@opencode/ui/icon"
import { createMemo, createResource, createSignal, onCleanup, Show } from "solid-js"
import type definition from "./index"
import { profileDirectory, profileNetwork, profileService } from "./profile-service"

type Context = Parameters<Plugin.Setup<typeof definition>>[0]

async function collect(
  server: ReturnType<typeof profileService>,
  model: ComposerSlotInput["model"],
  signal: AbortSignal,
) {
  const request = AbortSignal.any([signal, AbortSignal.timeout(12_000)])
  const directory = await profileDirectory(server, request)
  const options = directory ? { location: { directory }, signal: request } : undefined
  const [status, connection] =
    server && options
      ? await Promise.all([
          server.client
            .rpc(Definition)
            .status({}, options)
            .catch(() => undefined),
          server.client
            .rpc(ConnectionSettingsRpc)
            .status({}, options)
            .catch(() => undefined),
        ])
      : []

  const network = status?.network
  const loginom = connection?.ok && "value" in connection ? connection.value : undefined
  const address = URL.parse(loginom?.url ?? "")
  // Export only the origin. A configured address can have private data in the path or its parameters.
  const origin = address && (address.protocol === "https:" || address.protocol === "http:") ? address.origin : undefined
  const error = network?.policyError

  return {
    service: status ? ("running" as const) : ("unavailable" as const),
    network: network?.mode ?? null,
    policy: error
      ? { state: "invalid" as const, file: error.file, reason: error.reason }
      : network?.policyFile
        ? { state: "valid" as const, file: network.policyFile }
        : { state: network ? ("absent" as const) : ("unknown" as const) },
    loginom: { address: origin ?? null, state: loginom?.state ?? null },
    model: model ? { provider: model.providerID, model: model.modelID } : null,
  }
}

export function registerDiagnostics(ctx: Context) {
  const { t, ui } = ctx
  const server = createMemo(() => profileService(ctx))
  const [selected, setSelected] = createSignal<Pick<ComposerSlotInput, "server" | "model">>()
  const [network, setNetwork] = createSignal<Network>()
  const [saving, setSaving] = createSignal(false)

  createKeyed(
    () => {
      const current = server()

      return current?.connected ? { current, client: current.client } : undefined
    },
    ({ current }) => {
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      const signal = AbortSignal.any([controller.signal, ctx.signal, AbortSignal.timeout(12_000)])
      setNetwork(undefined)
      void profileNetwork(current, signal)
        .then((status) => {
          if (!signal.aborted) setNetwork(status)
        })
        .catch(() => undefined)
    },
    { otherwise: () => setNetwork(undefined) },
  )

  const read = (signal: AbortSignal) => {
    const current = server()
    const selection = selected()
    const model = selection?.server === current?.id ? selection?.model : undefined

    return collect(current, model, AbortSignal.any([signal, ctx.signal]))
  }

  async function save(signal = ctx.signal) {
    if (saving()) return

    setSaving(true)
    try {
      const report = await read(signal)
      if (!signal.aborted)
        await ctx.system.save({ name: "loginom-diagnostics.json", content: JSON.stringify(report, null, 2) + "\n" })
    } catch {
      ctx.toast.show({ variant: "error", title: t("diagnostics.saveFailed") })
    } finally {
      setSaving(false)
    }
  }

  const notice = "flex min-w-0 items-start gap-2 rounded-md border border-border-base bg-surface-raised-base px-3 py-2"
  const danger = "text-text-danger-base"
  const mode = (value: Network["mode"] | null | undefined) =>
    value ? t(`network.mode.${value}`) : t("diagnostics.unknown")

  ctx.add(BuiltinSlot, {
    at: "composer.above",
    render: (input) => {
      createKeyed(
        () => (input.server === server()?.id ? { server: input.server, model: input.model } : undefined),
        (selection) => setSelected(selection),
      )

      return (
        <Show when={input.server === server()?.id && network()?.policyError}>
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
              <ui.Button size="small" disabled={saving()} onClick={() => void save()}>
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
    const [report, { refetch }] = createResource(
      () => server() && { client: server()?.client },
      () => read(controller.signal),
    )
    const [checked, setChecked] = createSignal(false)
    const snapshot = () => report.latest
    const policy = () => {
      const value = snapshot()?.policy

      if (value?.state === "invalid") return t(`network.policy.${value.reason}`, { file: value.file })
      if (value?.state === "valid") return t("diagnostics.policyValid", { file: value.file })
      if (value?.state === "absent") return t("diagnostics.policyAbsent")

      return t("diagnostics.unknown")
    }
    const model = () => snapshot()?.model
    const problems = () =>
      [
        ...(snapshot()?.service === "running" ? [] : [t("diagnostics.service")]),
        ...(snapshot()?.policy.state === "invalid" ? [t("diagnostics.policy")] : []),
        ...(snapshot()?.loginom.state === "ready" ? [] : [t("title")]),
        ...(model() ? [] : [t("diagnostics.model")]),
      ].join(", ")

    return (
      <ui.SettingsLayout title={t("diagnostics.title")} description={t("diagnostics.description")}>
        <ui.SettingsSection>
          <ui.SettingsRow
            id="diagnostics-loginom"
            title="Loginom"
            description={snapshot()?.loginom.address ?? t("diagnostics.noAddress")}
          >
            <span>
              {snapshot()?.loginom.state === "ready" ? t("diagnostics.configured") : t("diagnostics.checkLoginom")}
            </span>
          </ui.SettingsRow>
          <ui.SettingsRow id="diagnostics-model" title={t("diagnostics.model")}>
            <span class="[overflow-wrap:anywhere]">
              <Show when={model()} fallback={t("diagnostics.noModel")}>
                {(value) => value().provider + " / " + value().model}
              </Show>
            </span>
          </ui.SettingsRow>
          <ui.SettingsRow id="diagnostics-help" title={t("diagnostics.help")} description={t("diagnostics.bundled")} />
          <ui.SettingsRow
            id="diagnostics-catalog"
            title={t("catalog.title")}
            description={
              snapshot()?.network === "device" ? t("diagnostics.catalogFile") : t("diagnostics.catalogConfigured")
            }
          />
          <ui.SettingsRow
            id="diagnostics-policy"
            title={t("diagnostics.policy")}
            description={<span class="[overflow-wrap:anywhere] select-text">{policy()}</span>}
          />
          <ui.SettingsRow id="diagnostics-network" title={t("network.title")} description={mode(snapshot()?.network)} />
          <ui.SettingsRow
            id="diagnostics-service"
            title={t("diagnostics.service")}
            description={t(snapshot()?.service === "running" ? "diagnostics.running" : "diagnostics.unknown")}
          />
          <ui.SettingsRow
            id="diagnostics-journal"
            title={t("diagnostics.journal")}
            description={t("diagnostics.separate")}
          />
        </ui.SettingsSection>
        <Show when={checked() && !report.loading}>
          <div class={notice} role="status">
            <span>{problems() ? t("diagnostics.attention", { problems: problems() }) : t("diagnostics.ok")}</span>
            <Show when={snapshot()?.policy.state === "invalid"}>
              <ui.Button size="small" onClick={() => ctx.layout.settings("network")}>
                {t("network.title")}
              </ui.Button>
            </Show>
            <Show when={snapshot()?.loginom.state !== "ready"}>
              <ui.Button size="small" onClick={() => ctx.layout.settings("loginom")}>
                {t("title")}
              </ui.Button>
            </Show>
            <Show when={!model()}>
              <ui.Button size="small" onClick={() => ctx.layout.settings("models")}>
                {t("diagnostics.models")}
              </ui.Button>
            </Show>
          </div>
        </Show>
        <div class="flex flex-wrap gap-2">
          <ui.Button
            variant="contrast"
            disabled={report.loading}
            onClick={() => {
              setChecked(true)
              void refetch()
            }}
          >
            {t("diagnostics.check")}
          </ui.Button>
          <ui.Button disabled={saving()} onClick={() => void save(controller.signal)}>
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
