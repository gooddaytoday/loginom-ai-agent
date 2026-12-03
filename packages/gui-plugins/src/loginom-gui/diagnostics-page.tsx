import { DiagnosticsRpc, type DiagnosticsInput } from "@loginom-ai-agent/loginom-host/diagnostics-rpc"
import { createKeyed, usePlugin, type SettingsPage } from "@opencode/plugin/gui"
import { builtinContext } from "@opencode/plugin/gui/builtin"
import { Session } from "@opencode/schema/session"
import { Schema, type Types } from "effect"
import { createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js"
import { reportName, ReportSave } from "./contract"
import { initial, transition, view } from "./diagnostics-machine"
import type definition from "./index"
import type { registerDiagnostics } from "./diagnostics"
import { profileDirectory, profileService } from "./profile-service"

export default function DiagnosticsPage(
  props: Pick<Parameters<SettingsPage["render"]>[0], "workspace"> & {
    policyNotice: ReturnType<typeof registerDiagnostics>
  },
) {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const { router } = builtinContext(ctx)
  const nativeSave = ctx.use(ReportSave)
  const service = createMemo(() => profileService(ctx))

  const target = createMemo(() => {
    const server = service()
    const workspace = props.workspace

    if (!server) return undefined

    const origin = workspace?.server === server.id ? workspace : undefined
    const sessionID = Schema.is(Session.ID)(origin?.sessionID) ? origin.sessionID : undefined
    const model = origin?.model

    return { server, client: server.client, directory: sessionID || model ? origin?.directory : undefined, sessionID, model }
  })

  const saveAvailable = () => !ctx.desktop || nativeSave().status === "active"
  const [state, setState] = createSignal(initial)
  const page = createMemo(() => view(state(), saveAvailable()))
  const requests = new Map<number, AbortController>()

  function dispatch(event: Parameters<typeof transition>[1]) {
    const next = transition(untrack(state), event)
    setState(next.state)
    next.effects.forEach(run)
  }

  const reload = () => dispatch({ type: "target", available: !!target()?.client })
  createKeyed(target, reload, { otherwise: reload })
  onCleanup(() => dispatch({ type: "disposed" }))

  function run(effect: ReturnType<typeof transition>["effects"][number]) {
    if (effect.type === "cancel") {
      requests.forEach((request) => request.abort())
      requests.clear()

      return
    }

    const request = new AbortController()
    requests.set(effect.attempt, request)
    const signal = AbortSignal.any([ctx.signal, request.signal])
    const selected = untrack(target)
    const server = selected?.server
    const rpc = selected?.client.rpc(DiagnosticsRpc)
    const input: Types.Mutable<DiagnosticsInput> = {}

    if (selected?.sessionID) input.sessionID = selected.sessionID

    if (selected?.model) input.model = selected.model

    const headers = input.sessionID ? { "x-opencode-session": input.sessionID } : undefined
    const timeout = AbortSignal.any([
      signal,
      AbortSignal.timeout(effect.type === "status" && effect.check ? 245_000 : 12_000),
    ])

    if (effect.type === "status") {
      void Promise.try(async () => {
        const directory = selected?.directory ?? (await profileDirectory(server, timeout))

        return directory
          ? rpc?.status({ ...input, check: effect.check }, { location: { directory }, headers, signal: timeout })
          : undefined
      })
        .then(
          (status) => dispatch({ type: "status", attempt: effect.attempt, status }),
          () => dispatch({ type: "status", attempt: effect.attempt, status: undefined }),
        )
        .finally(() => requests.delete(effect.attempt))

      return
    }

    void Promise.try(async () => {
      const directory = selected?.directory ?? (await profileDirectory(server, timeout))
      const content = directory && (await rpc?.report(input, { location: { directory }, headers, signal: timeout }))
      signal.throwIfAborted()

      if (!content) throw new Error("REPORT_UNAVAILABLE")

      return save(content, signal)
    })
      .then(
        (path) =>
          dispatch({ type: "report", attempt: effect.attempt, report: path ? { type: "saved", path } : undefined }),
        () => dispatch({ type: "report", attempt: effect.attempt, report: { type: "failed" } }),
      )
      .finally(() => requests.delete(effect.attempt))
  }

  async function save(content: string, signal: AbortSignal) {
    if (ctx.desktop) {
      const native = nativeSave()

      if (native.status !== "active") throw new Error("SAVE_UNAVAILABLE")

      return native.value.write({ title: ctx.t("diagnostics.save"), content }, { signal })
    }

    const url = URL.createObjectURL(new Blob([content], { type: "application/json" }))
    const link = document.createElement("a")
    link.href = url
    link.download = reportName
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)

    return ctx.t("diagnostics.download", { name: reportName })
  }

  function detail(id: ReturnType<typeof page>["rows"][number]["id"]) {
    const item = page().status
    const network = props.policyNotice.network()

    switch (id) {
      case "loginom":
        if (item?.loginom === "starting") return

        return item?.address || ctx.t("diagnostics.loginomHint")
      case "model":
        if (!item?.model) return ctx.t("diagnostics.modelHint")

        return item.model.available
          ? item.model.id
          : ctx.t("diagnostics.modelUnavailable", { model: item.model.id })
      case "help":
        return ctx.t(item?.help ? "diagnostics.helpReady" : "diagnostics.helpHint")
      case "catalog":
        if (!item) return ctx.t("diagnostics.unknown")

        return `${ctx.t(item.catalog.bundled ? "diagnostics.catalogBundledReady" : "diagnostics.catalogBundledMissing")} ${ctx.t("diagnostics.catalogHint")}`
      case "policy": {
        const error = network?.policyError
        if (error) return ctx.t(`network.policy.${error.reason}`, { file: error.file })
        if (network?.policyFile) return ctx.t("diagnostics.policyValid", { file: network.policyFile })
        if (!item) return ctx.t("diagnostics.unknown")

        if (item.policy.state === "invalid") {
          return ctx.t("diagnostics.policyInvalid", {
            path: item.policyFile,
            reason: ctx.t(`diagnostics.policyIssue.${item.policy.issue}`),
          })
        }

        return ctx.t(item.policy.state === "present" ? "diagnostics.policyPresent" : "diagnostics.policyAbsent")
      }

      case "network": {
        const mode = item?.network ?? network?.mode
        return mode ? ctx.t(`network.mode.${mode}`) : ctx.t("diagnostics.unknown")
      }

      case "service":
        return ctx.t(item || network ? "diagnostics.serviceReady" : "diagnostics.serviceHint")
      case "journal":
        return ctx.t("diagnostics.journalHint")
    }
  }

  return (
    <ui.SettingsLayout title={ctx.t("diagnostics.title")} description={ctx.t("diagnostics.description")}>
      <ui.SettingsSection>
        <For each={page().rows}>
          {(row) => (
            <ui.SettingsRow
              title={ctx.t(`diagnostics.${row.id}`)}
              description={<span class="break-all">{detail(row.id)}</span>}
            >
              <div class="flex max-w-40 shrink-0 flex-col items-end gap-1 text-right">
                <Show
                  when={row.ok !== null}
                  fallback={
                    <span class="text-text-weak">
                      {ctx.t(row.id === "loginom" ? "diagnostics.serviceStarting" : "diagnostics.neutral")}
                    </span>
                  }
                >
                  <span class={row.ok ? "text-text-success-base" : "text-text-warning-base"}>
                    {ctx.t(row.ok ? "diagnostics.ok" : page().loading ? "loading" : "diagnostics.attention")}
                  </span>
                </Show>
                <Show when={!page().loading && row.ok === false && row.tab}>
                  {(tab) => (
                    <ui.Button
                      size="small"
                      variant="ghost"
                      onClick={() => (tab() === "catalog" ? router.openPage("catalog") : ctx.layout.settings(tab()))}
                    >
                      {ctx.t("diagnostics.open", { name: ctx.t(`diagnostics.go.${tab()}`) })}
                    </ui.Button>
                  )}
                </Show>
              </div>
            </ui.SettingsRow>
          )}
        </For>
      </ui.SettingsSection>
      <div class="flex flex-col gap-3">
        <Show when={page().problems}>
          {(problems) => (
            <p aria-live="polite">
              {problems().length
                ? ctx.t("diagnostics.summary", {
                    items: problems()
                      .map((row) => ctx.t(`diagnostics.${row.id}`))
                      .join(", "),
                  })
                : ctx.t("diagnostics.allGood")}
            </p>
          )}
        </Show>
        <div class="flex flex-wrap gap-2">
          <ui.Button
            variant="contrast"
            disabled={!page().canCheck}
            onClick={() => {
              props.policyNotice.refresh()
              dispatch({ type: "check" })
            }}
          >
            {ctx.t(page().checking ? "checking" : "diagnostics.check")}
          </ui.Button>
          <ui.Button disabled={!page().canSave} onClick={() => dispatch({ type: "save", available: saveAvailable() })}>
            {ctx.t(page().saving ? "saving" : "diagnostics.save")}
          </ui.Button>
        </div>
        <p class="text-text-weak">{ctx.t("diagnostics.privacy")}</p>
        <Show when={ctx.desktop && nativeSave().status === "inactive"}>
          <p role="status">{ctx.t("diagnostics.saveUnavailable")}</p>
        </Show>
        <Show when={page().report}>
          {(saved) => {
            const message = () => {
              const value = saved()

              return value.type === "saved"
                ? ctx.t("diagnostics.saved", { path: value.path })
                : ctx.t("diagnostics.saveFailed")
            }

            return (
              <p role="status" class="break-all">
                {message()}
              </p>
            )
          }}
        </Show>
      </div>
    </ui.SettingsLayout>
  )
}
