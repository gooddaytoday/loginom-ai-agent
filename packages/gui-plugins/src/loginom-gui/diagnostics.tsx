import { DiagnosticsRpc } from "@loginom-ai-agent/loginom-host/diagnostics-rpc"
import { createKeyed, createLatest, type Plugin } from "@opencode/plugin/gui"
import { BuiltinSlot, type ComposerSlotInput } from "@opencode/plugin/gui/builtin"
import { Icon } from "@opencode/ui/icon"
import { retry } from "@opencode/util/retry"
import { Schema } from "effect"
import { createMemo, createSignal, Show } from "solid-js"
import type definition from "./index"
import { reportName } from "./contract"
import { profileDirectory, profileNetwork, profileService } from "./profile-service"

type Context = Parameters<Plugin.Setup<typeof definition>>[0]
type Server = NonNullable<ReturnType<typeof profileService>>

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

export function registerDiagnostics(ctx: Context) {
  const { t, ui } = ctx
  const [revision, setRevision] = createSignal(0)
  const target = createMemo(
    () => {
      const server = profileService(ctx)
      return server?.connected ? { server, client: server.client, revision: revision() } : undefined
    },
    undefined,
    { equals: (left, right) => left?.server === right?.server && left?.client === right?.client && left?.revision === right?.revision },
  )
  const [selected, setSelected] = createSignal<Pick<ComposerSlotInput, "server" | "model">>()
  const [saving, setSaving] = createSignal(false)
  const reading = createLatest(target, async ({ server, client }, signal) => ({
    server,
    client,
    network: await readNetwork(server, AbortSignal.any([signal, ctx.signal])),
  }))
  const network = () => {
    const current = target()
    const result = reading.latest
    if (result?.server === current?.server && result?.client === current?.client) return result?.network
  }

  async function save() {
    const current = target()
    if (!current || saving()) return
    setSaving(true)
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(12_000)])
    try {
      const directory = await profileDirectory(current.server, signal)
      if (!directory) return
      const value = selected()
      const model = value?.server === current.server.id ? value?.model : undefined
      const content = await current.client.rpc(DiagnosticsRpc).report(model ? { model } : {}, {
        location: { directory },
        signal,
      })
      signal.throwIfAborted()
      if (current.client === target()?.client) await ctx.system.save({ name: reportName, content })
    } catch {
      if (!ctx.signal.aborted) ctx.toast.show({ variant: "error", title: t("diagnostics.saveFailed") })
    } finally {
      setSaving(false)
    }
  }

  const notice = "flex min-w-0 items-start gap-2 rounded-md border border-border-base bg-surface-raised-base px-3 py-2"
  const danger = "text-text-danger-base"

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
              <ui.Button size="small" disabled={saving()} onClick={() => void save()}>
                {t("diagnostics.save")}
              </ui.Button>
            </div>
          </div>
        )}
      </Show>
    ),
  })

  return { network, refresh: () => setRevision((value) => value + 1) }
}
