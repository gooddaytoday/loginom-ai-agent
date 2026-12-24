import { ModelServerRpc } from "@loginom-ai-agent/loginom-host/model-server-rpc"
import type { NetworkConnections } from "@loginom-ai-agent/loginom-host/network-connections-rpc"
import { cloudModels } from "@loginom-ai-agent/product/cloud-models"
import { usePlugin } from "@opencode/plugin/gui"
import type { ProviderSetupProps } from "@opencode/plugin/gui/builtin"
import { Button } from "@opencode/ui/button"
import { Dialog, DialogBody, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { Icon } from "@opencode/ui/icon"
import { Menu } from "@opencode/ui/menu"
import { TextField } from "@opencode/ui/text-field"
import { createMemo, createSignal, createUniqueId, For, type JSX, onCleanup, onMount, Show, untrack } from "solid-js"
import { NetworkLock, type NetworkLockInput, type NetworkLockResult } from "../contract"
import { copyText } from "../copy"
import type definition from "../index"
import {
  type Action,
  type CloudID,
  cloudIDs,
  type Event,
  type Fault,
  initial,
  preview,
  problems,
  request,
  type State,
  transition,
} from "./administrator-machine"
import { ManualLock } from "./mode"

export type AdministratorWindowProps = Pick<ProviderSetupProps, "client" | "location"> & {
  connections: NetworkConnections
  /** The setting is in force: employees cannot change it, and a new address is not asked before the password. */
  managed: boolean
  close: () => void
  /** The administrator's setting has changed. */
  changed: () => void
}

// Where the copy goes, by hand or by the company's own tools. The paths of `MachinePolicy.filePath`.
const places = [
  ["Windows", "C:\\ProgramData\\Loginom AI Agent\\policy.json"],
  ["macOS", "/Library/Application Support/Loginom AI Agent/policy.json"],
  ["Linux", "/etc/loginom-ai-agent/policy.json"],
] as const

/** «Настройка для всех на этом компьютере»: what the app connects to by itself, behind one administrator's password. */
export function AdministratorWindow(props: AdministratorWindowProps) {
  const ctx = usePlugin<typeof definition>()
  const { t } = ctx
  const [state, setState] = createSignal<State>(untrack(() => initial(props.connections)))
  const dispatch = (event: Event) => setState((current) => transition(current, event))
  const native = ctx.use(NetworkLock)
  const lifetime = new AbortController()
  const modelTitle = createUniqueId()
  let form: HTMLFormElement | undefined
  onCleanup(() => lifetime.abort())

  const editing = () => {
    const { phase } = state()

    return phase.type === "editing" ? phase : undefined
  }

  const question = () => {
    const { phase } = state()

    return phase.type === "incomplete" ? phase : undefined
  }

  const manual = () => {
    const { phase } = state()

    return phase.type === "manual" ? phase : undefined
  }

  const writing = () => {
    const { phase } = state()

    return phase.type === "writing" ? phase.action : undefined
  }

  const busy = () => writing() !== undefined
  const faults = createMemo((): Readonly<Record<string, Fault>> => (editing()?.checked ? problems(state()) : {}))
  const allowed = createMemo(() => preview(state()))
  const known = new Set(untrack(() => props.connections.administrator?.models ?? []).map((model) => model.address))

  const addressField = (field: string | number) => ({
    validationState: faults()[field] === "address" ? ("invalid" as const) : undefined,
    error: t("network.admin.issue.address"),
    disabled: busy(),
    inputMode: "url" as const,
    autocomplete: "off",
    spellcheck: false,
  })

  /** The row the menu has just added. It takes the focus once the menu is gone: the Enter that chose it would send the form. */
  let added: "model" | "extra" | undefined

  const add = (kind: "model" | "extra") => {
    dispatch({ type: "added", kind })
    added = kind
  }

  // The service already knows the models of a server the employee connected.
  onMount(() => {
    const servers = props.connections.administrator ? [] : props.connections.models.filter((model) => model.address)

    if (!servers.length) return
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(12_000)])
    void props.client.model.list({ location: props.location }, { signal }).then(
      ({ data }) =>
        servers.forEach((server) => {
          const ids = data.filter((model) => model.providerID === server.providerID).map((model) => model.modelID)

          if (server.address && ids.length) dispatch({ type: "catalog", address: server.address, ids })
        }),
      () => undefined,
    )
  })

  async function find(key: number, address: string) {
    const attempt = Symbol()
    dispatch({ type: "searching", key, attempt })

    try {
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(15_000)])
      const result = await props.client.rpc(ModelServerRpc).discover({ address }, { signal, location: props.location })

      dispatch(
        result.ok
          ? { type: "found", key, attempt, ids: result.value }
          : { type: "unfound", key, attempt, issue: result.issue },
      )
    } catch {
      dispatch({ type: "unfound", key, attempt, issue: "modelServerDiscoveryFailed" })
    }
  }

  async function submit(action: Action) {
    if (busy()) return
    dispatch({ type: "submitted", action })

    if (Object.keys(faults()).length)
      return queueMicrotask(() => form?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus())

    if (!busy()) return
    const setting = request(state())
    const writer = native()

    const input: NetworkLockInput | undefined =
      action === "release" ? { unlock: true } : setting && { ...setting, ...(action === "export" && { export: true }) }

    const result: NetworkLockResult =
      input && writer.status === "active"
        ? await writer.value.apply(input).catch(() => ({ status: "failed" }) as const)
        : { status: "failed" }

    if (ctx.signal.aborted) return

    // The window may be gone by now, the setting is not.
    if (result.status === "done" && action !== "export") props.changed()

    if (lifetime.signal.aborted) return
    dispatch({ type: "settled", result })

    if (state().phase.type !== "closed") return
    ctx.toast.show({ title: t(action === "release" ? "network.admin.released" : "network.admin.applied") })
    props.close()
  }

  const Remove = (remove: { label: string; run: () => void }) => (
    <Button
      type="button"
      variant="ghost-muted"
      disabled={busy()}
      aria-label={t("network.admin.removeFor", { name: remove.label })}
      onClick={remove.run}
    >
      {t("network.admin.remove")}
    </Button>
  )

  const Notice = (notice: { children: JSX.Element }) => (
    <div
      role="alert"
      class="flex flex-col gap-3 rounded-lg bg-v2-state-bg-warning p-4 text-13-regular text-v2-text-text-base"
    >
      {notice.children}
    </div>
  )

  return (
    <Show
      when={manual()}
      fallback={
        <Dialog
          fit
          preventBackdropDismiss
          preventEscapeDismiss={busy()}
          containerClass="!w-[620px] !max-w-[calc(100vw-32px)] !max-h-[calc(100dvh-32px)]"
        >
          <DialogHeader hideClose={busy()}>
            <DialogTitleGroup title={t("network.admin.title")} description={t("network.admin.description")} />
          </DialogHeader>
          <DialogBody class="min-h-0">
            <form
              ref={form}
              class="flex min-h-0 flex-1 flex-col"
              onSubmit={(event) => {
                event.preventDefault()
                void submit("apply")
              }}
            >
              <div data-scrollable class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4 pt-1">
                <TextField
                  {...addressField("loginom")}
                  autofocus
                  label={t("network.admin.loginom")}
                  placeholder="https://loginom.example/app/"
                  value={state().loginom}
                  onChange={(value) => dispatch({ type: "loginom", value })}
                />
                {/* Keys, not items: a typed letter must not rebuild the row under the cursor. */}
                <For each={state().models.map((model) => model.key)}>
                  {(key) => {
                    const model = createMemo(() => state().models.find((item) => item.key === key))
                    const address = () => model()?.address ?? ""
                    const search = () => model()?.search

                    const issue = () => {
                      const current = search()

                      return current && "issue" in current ? current.issue : undefined
                    }

                    const count = () => {
                      const current = search()

                      return current && "count" in current ? current.count : undefined
                    }

                    const searching = () => "attempt" in (search() ?? {})

                    return (
                      <fieldset class="flex min-w-0 flex-col gap-3" aria-label={t("network.admin.modelGroup")}>
                        <div class="flex min-w-0 items-end gap-2 [&>[data-component=input]]:min-w-0 [&>[data-component=input]]:flex-1">
                          <TextField
                            {...addressField(key)}
                            data-row="model"
                            label={t("network.admin.model")}
                            placeholder="http://model.example:8000/v1"
                            value={address()}
                            onChange={(value) => dispatch({ type: "edited", field: "address", key, value })}
                          />
                          <Show when={state().models.length > 1 || state().clouds.length > 0}>
                            <Remove
                              label={address() || t("network.admin.modelGroup")}
                              run={() => dispatch({ type: "removed", key })}
                            />
                          </Show>
                        </div>
                        <TextField
                          label={t("network.admin.names")}
                          description={t("network.admin.names.hint")}
                          error={t("network.admin.issue.names")}
                          validationState={faults()[key] === "names" ? "invalid" : undefined}
                          disabled={busy()}
                          autocomplete="off"
                          spellcheck={false}
                          value={model()?.names ?? ""}
                          onChange={(value) => dispatch({ type: "edited", field: "names", key, value })}
                        />
                        <Show
                          when={!props.managed}
                          fallback={
                            <Show when={address().trim() && !known.has(address())}>
                              <p class="text-12-regular text-v2-text-text-muted">{t("network.admin.unchecked")}</p>
                            </Show>
                          }
                        >
                          <div class="flex flex-wrap items-center gap-3">
                            <Button
                              type="button"
                              variant="neutral"
                              disabled={busy() || searching() || !address().trim()}
                              onClick={() => void find(key, address())}
                            >
                              {t(searching() ? "modelServerFinding" : "modelServerFind")}
                            </Button>
                            <span role="status" class="min-w-0 flex-1 text-12-regular text-v2-text-text-muted">
                              <Show when={count()}>
                                {(found) => t("network.admin.found", { count: found() })}
                              </Show>
                              <Show when={issue()}>
                                {(found) => <span class="text-v2-state-fg-danger">{t(found())}</span>}
                              </Show>
                            </span>
                          </div>
                        </Show>
                      </fieldset>
                    )
                  }}
                </For>
                <Show when={state().clouds.length > 0}>
                  <div class="flex flex-col gap-2">
                    <h3 id={modelTitle} class="text-12-medium text-v2-text-text-muted">
                      {t("network.admin.clouds")}
                    </h3>
                    <ul aria-labelledby={modelTitle} class="flex flex-col rounded-lg border border-v2-border-border-base">
                      <For each={state().clouds}>
                        {(cloud) => (
                          <li class="flex items-center gap-3 px-4 py-2 not-first:border-t not-first:border-v2-border-border-base">
                            <div class="flex min-w-0 flex-1 flex-col">
                              <span class="text-13-medium text-v2-text-text-base">{cloudModels[cloud].name}</span>
                              <span class="text-12-regular text-v2-text-text-muted">{t("network.admin.cloud")}</span>
                            </div>
                            <Remove
                              label={cloudModels[cloud].name}
                              run={() => dispatch({ type: "cloudRemoved", cloud })}
                            />
                          </li>
                        )}
                      </For>
                    </ul>
                  </div>
                </Show>
                <For each={state().extras.map((extra) => extra.key)}>
                  {(key) => {
                    const address = () => state().extras.find((extra) => extra.key === key)?.address ?? ""

                    return (
                      <div class="flex min-w-0 items-end gap-2 [&>[data-component=input]]:min-w-0 [&>[data-component=input]]:flex-1">
                        <TextField
                          {...addressField(key)}
                          data-row="extra"
                          label={t("network.admin.extra")}
                          placeholder="https://docs.example"
                          value={address()}
                          onChange={(value) => dispatch({ type: "extra", key, value })}
                        />
                        <Remove
                          label={address() || t("network.admin.extra")}
                          run={() => dispatch({ type: "removed", key })}
                        />
                      </div>
                    )
                  }}
                </For>
                <Menu appearance="standard" gutter={4} placement="bottom-start">
                  <Menu.Trigger as={Button} type="button" variant="ghost-muted" class="self-start" disabled={busy()}>
                    <Icon name="plus" />
                    {t("network.admin.add")}
                  </Menu.Trigger>
                  <Menu.Portal>
                    <Menu.Content
                      class="max-w-[calc(100vw-32px)]"
                      onCloseAutoFocus={(event) => {
                        const rows = added && form?.querySelectorAll<HTMLElement>(`[data-row=${added}]`)
                        added = undefined

                        if (!rows?.length) return
                        event.preventDefault()
                        // The menu still holds the focus here and lets go of it after this event.
                        setTimeout(() => rows[rows.length - 1]?.focus())
                      }}
                    >
                      <Menu.Item onSelect={() => add("model")}>{t("network.admin.add.model")}</Menu.Item>
                      <Menu.Item onSelect={() => add("extra")}>{t("network.admin.add.address")}</Menu.Item>
                      <Show when={cloudIDs.some((cloud) => !state().clouds.includes(cloud))}>
                        <Menu.Separator />
                        <Menu.Group>
                          <Menu.GroupLabel>{t("network.admin.clouds")}</Menu.GroupLabel>
                          <For each={cloudIDs.filter((cloud) => !state().clouds.includes(cloud))}>
                            {(cloud: CloudID) => (
                              <Menu.Item onSelect={() => dispatch({ type: "cloudAdded", cloud })}>
                                {cloudModels[cloud].name}
                              </Menu.Item>
                            )}
                          </For>
                        </Menu.Group>
                      </Show>
                    </Menu.Content>
                  </Menu.Portal>
                </Menu>
                <section class="flex flex-col gap-2 rounded-lg bg-v2-background-bg-layer-02 p-4 text-13-regular text-v2-text-text-base">
                  <h3 class="text-13-medium">{t("network.admin.preview")}</h3>
                  <ul class="flex list-disc flex-col gap-1 pl-5 [overflow-wrap:anywhere]">
                    <For each={allowed().servers}>{(address) => <li>{address}</li>}</For>
                    <For each={allowed().clouds}>
                      {(cloud) => (
                        <li>
                          {t(
                            cloudModels[cloud].signIn.length
                              ? "network.admin.preview.cloudSignIn"
                              : "network.admin.preview.cloud",
                            { name: cloudModels[cloud].name },
                          )}
                        </li>
                      )}
                    </For>
                    <li>{t("network.admin.preview.local")}</li>
                  </ul>
                </section>
                <p class="text-12-regular text-v2-text-text-muted">{t("network.admin.secrets")}</p>
              </div>
              <div class="flex shrink-0 flex-col gap-3 border-t border-v2-border-border-base p-4">
                <Show when={question()}>
                  {(asked) => (
                    <Notice>
                      <p>
                        {t(
                          asked().missing.length > 1
                            ? "network.admin.missing.both"
                            : `network.admin.missing.${asked().missing[0] ?? "model"}`,
                        )}
                      </p>
                      <div class="flex flex-wrap gap-2">
                        <Button type="button" variant="contrast" autofocus onClick={() => dispatch({ type: "returned" })}>
                          {t("network.admin.return")}
                        </Button>
                        <Button type="button" variant="neutral" onClick={() => void submit(asked().action)}>
                          {t(asked().action === "export" ? "network.admin.exportAnyway" : "network.admin.applyAnyway")}
                        </Button>
                      </div>
                    </Notice>
                  )}
                </Show>
                <Show when={editing()?.failed}>
                  {(action) => (
                    <p role="alert" class="text-12-regular text-v2-state-fg-danger">
                      {t(action() === "export" ? "network.admin.exportFailed" : "network.admin.failed")}
                    </p>
                  )}
                </Show>
                <Show when={editing()?.exported}>
                  <div role="status" class="flex flex-col gap-1 text-12-regular text-v2-text-text-base">
                    <p>{t("network.admin.exported")}</p>
                    <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
                      <For each={places}>
                        {([system, file]) => (
                          <>
                            <dt class="text-v2-text-text-muted">{system}</dt>
                            <dd class="select-text [overflow-wrap:anywhere]">{file}</dd>
                          </>
                        )}
                      </For>
                    </dl>
                  </div>
                </Show>
                <Show when={!question()}>
                  <div class="flex flex-wrap items-center gap-2">
                    <Button type="submit" variant="contrast" disabled={busy()}>
                      {t("network.admin.apply")}
                    </Button>
                    <Button type="button" variant="neutral" disabled={busy()} onClick={() => props.close()}>
                      {t("network.admin.cancel")}
                    </Button>
                    <Button type="button" variant="neutral" disabled={busy()} onClick={() => void submit("export")}>
                      {t("network.admin.export")}
                    </Button>
                    <Show when={props.managed}>
                      <Button type="button" variant="ghost-muted" disabled={busy()} onClick={() => void submit("release")}>
                        {t("network.admin.release")}
                      </Button>
                    </Show>
                  </div>
                </Show>
                <p role="status" class="text-12-regular text-v2-text-text-muted">
                  {t(
                    busy() && writing() !== "export"
                      ? "network.lock.waiting"
                      : "network.admin.password",
                  )}
                </p>
              </div>
            </form>
          </DialogBody>
        </Dialog>
      }
    >
      {(byHand) => (
        <ManualLock
          file={byHand().file}
          text={byHand().text}
          close={() => dispatch({ type: "returned" })}
          copy={(text) => void copyText(ctx, text)}
        />
      )}
    </Show>
  )
}
