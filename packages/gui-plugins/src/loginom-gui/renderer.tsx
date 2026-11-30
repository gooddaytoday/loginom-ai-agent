import { Popover } from "@kobalte/core/popover"
import { connectionRequiredTool, type Status } from "@loginom-ai-agent/loginom-host/settings-rpc"
import { Product } from "@loginom-ai-agent/product"
import { isModelServerID } from "@loginom-ai-agent/loginom-host/model-server-id"
import { dashboardLinkChannel } from "@loginom-ai-agent/product/dashboard-link"
import { isConflictError } from "@opencode/client/promise"
import { bindPlugin, createKeyed, SettingsPage, type MountedSession, type Plugin } from "@opencode/plugin/gui"
import {
  builtinContext,
  BuiltinProviderSetup,
  BuiltinSlot,
  ComposerAddItem,
  Page,
  QuestionRenderer,
  ToolRenderer,
  subscribeBuiltinDeepLinks,
  type ComposerAddInput,
  type ProviderSetupProps,
} from "@opencode/plugin/gui/builtin"
import { Option, Schema } from "effect"
import { createSignal, lazy, onCleanup, onMount, Show, Suspense, type Accessor, type Setter } from "solid-js"
import { unwrap } from "solid-js/store"
import { DashboardLink, PackagePicker, type PackageAction, type PackageInput, type PackageSelection } from "./contract"
import { transitionDashboard, type DashboardState, type DashboardStore } from "./dashboard-machine"
import type definition from "./index"
import { remember } from "./package-model"
import { watchPackageSelection } from "./package-selection"
import { LoginomRepeatDock } from "./repeat-dock"
import { registerStartScreen } from "./start-screen"
import { profileService } from "./target"

import setupSteps from "./step-renderer"
import { registerSystemProxy } from "./system-proxy"
import windowSetup from "./window-renderer"

const decodeLink = Schema.decodeUnknownOption(DashboardLink)

const publicAddress = new URL(Product.connection.url).href

function packageInput(selection: PackageSelection): PackageInput {
  return selection.kind === "loginom" ? { kind: "loginom", package: selection.package } : selection
}

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  setupSteps(ctx)
  registerStartScreen(ctx)
  windowSetup(ctx)

  const ModelServer = lazy(() => import("./model-server"))

  ctx.add(BuiltinProviderSetup, {
    id: "loginom-own-model-server",
    get title() {
      return ctx.t("modelServerTitle")
    },
    matchesProvider: isModelServerID,
    async preferFirst(client, directory, signal, report, listen) {
      const { ModelServerRpc } = await import("@loginom-ai-agent/loginom-host/model-server-rpc")

      if (signal.aborted) return

      const isAvailability = Schema.is(ModelServerRpc.events.catalogAvailabilityChanged.schema)
      let revision = 0

      const refresh = async () => {
        const requested = ++revision

        const result = await client().rpc(ModelServerRpc).catalogAvailable(
          {},
          {
            location: directory ? { directory } : undefined,
            signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
          },
        )

        if (!signal.aborted && requested === revision && result.ok) report(!result.value)
      }

      const unsubscribe = listen((event) => {
        if (event.type === "server.connected") return void refresh().catch(() => undefined)

        if (event.type !== `rpc.${ModelServerRpc.id}.catalogAvailabilityChanged`) return

        if (!isAvailability(event.data)) return

        revision++
        report(!event.data.available)
      })

      signal.addEventListener("abort", unsubscribe, { once: true })

      await refresh()
    },
    removal: {
      get title() {
        return ctx.t("modelServerRemove")
      },
      async run(client, provider, directory, signal) {
        const confirmed = await ctx.dialogs.confirm({
          title: ctx.t("modelServerRemove"),
          description: ctx.t("modelServerRemoveConfirm", { server: provider.name }),
          confirm: ctx.t("modelServerRemove"),
          danger: true,
        })

        if (!confirmed || signal.aborted) return false

        try {
          const { ModelServerRpc } = await import("@loginom-ai-agent/loginom-host/model-server-rpc")

          while (!signal.aborted) {
            const result = await client
              .rpc(ModelServerRpc)
              .remove(
                { providerID: provider.id },
                {
                  location: directory ? { directory } : undefined,
                  signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
                },
              )

            if (result.ok) return true

            if (result.issue !== "modelServerRemoveProfileFailed") break

            if (signal.aborted) return false

            const retry = await ctx.dialogs.confirm({
              title: ctx.t("modelServerRemoveProfileFailed"),
              confirm: ctx.t("modelServerRemoveRetry"),
            })

            if (!retry) return false
          }
        } catch {}

        if (!signal.aborted) ctx.toast.show({ variant: "error", title: ctx.t("modelServerRemoveFailed") })

        return false
      },
    },
    render: bindPlugin((props: ProviderSetupProps) => (
      <Suspense>
        <ModelServer {...props} />
      </Suspense>
    )),
  })

  const Settings = lazy(() => import("./page"))
  const Catalog = lazy(() => import("./catalog-page"))
  const Picker = lazy(() => import("./package-picker"))
  const Packages = lazy(() => import("./packages-page"))
  const history = ctx.stores.recent
  const [connectionCheck, setConnectionCheck] = createSignal(0)
  const [selected, setSelected] = createSignal<PackageSelection>()
  const [actions, setActions] = createSignal<readonly PackageAction[]>([])
  const drafts = new WeakMap<object, [Accessor<PackageSelection | undefined>, Setter<PackageSelection | undefined>]>()

  const draftPackage = (draft: ComposerAddInput["draft"]) => {
    const existing = drafts.get(draft)

    if (existing) return existing
    const selection = createSignal<PackageSelection>()
    drafts.set(draft, selection)

    return selection
  }

  function open(options: {
    action?: PackageAction
    showPage?: () => void
    upload?: true
    file?: File
    select?: (input: PackageSelection) => void
  }) {
    ctx.dialogs.open((dialog) => (
      <Suspense>
        <Picker
          title={
            options.action
              ? ctx.t("packages.actionTitle", { action: options.action.title })
              : ctx.t(options.upload ? "packages.fromComputer" : "packages.fromLoginom")
          }
          upload={!!options.upload}
          initialFile={options.file}
          acceptsFile={options.action?.acceptsFile ?? !options.action}
          recent={(account) => history.value.accounts[account] ?? []}
          refreshSelection={() => {
            setConnectionCheck((value) => value + 1)

            if (!settingsOpen && !confirmingRecovery)
              dispatch({ type: "refresh", now: Date.now(), background: true })
          }}
          connectionVersion={connectionVersion()}
          connectionCard={() => (
            <ConnectionCard openOwn={() => openSettings({ source: "picker", reopen: () => open(options) }, dialog.close)} />
          )}
          close={dialog.close}
          showPage={options.showPage}
          select={(input) => {
            if (input.kind === "loginom") {
              history.update((draft) => {
                const usage = {
                  package: input.package,
                  usedAt: Date.now(),
                }

                const recent = options.action ? { ...usage, action: options.action.title } : usage
                const account = input.connection.key
                draft.accounts[account] = remember(draft.accounts[account] ?? [], recent)
              })
            }

            dialog.close()
            options.action?.run(packageInput(input))
            options.select?.(input)
          }}
        />
      </Suspense>
    ))
  }

  const upload = (file?: File) => open({ upload: true, file, select: setSelected })

  const pick = (select: (input: PackageInput) => void, showPage: () => void) =>
    open({ select: (selection) => select(packageInput(selection)), showPage })

  ctx.provide(PackagePicker, {
    open: (action) => open({ action }),
    pick,
    register(action) {
      setActions((list) => [...list.filter((item) => item.id !== action.id), action])

      return () => setActions((list) => list.filter((item) => item !== action))
    },
  })

  ctx.add(ComposerAddItem, {
    get title() {
      return ctx.t("packages.pickFromLoginom")
    },
    icon: "file-document",
    run({ draft, openPage }) {
      open({ select: draftPackage(draft)[1], showPage: () => openPage("packages") })
    },
    renderSelection({ draft, openPage }) {
      const [selection, setSelection] = draftPackage(draft)
      const guard = watchPackageSelection(ctx, selection, () => setSelection(undefined), connectionCheck)

      return (
        <Show when={guard.visible()}>
          {(item) => {
            const name = () => {
              const input = item()

              return input.kind === "loginom" ? input.package.name : input.file.name
            }

            return (
              <div class="flex min-w-0 items-center gap-2 rounded-lg border border-border-weak-base px-2 py-1">
                <ctx.ui.Icon name="file-document" />
                <span class="min-w-0 flex-1 truncate" title={name()}>{name()}</span>
                <ctx.ui.Button onClick={() => { setSelected(item()); openPage("packages") }}>
                  {ctx.t("packages.diagram")}
                </ctx.ui.Button>
                <ctx.ui.Button aria-label={ctx.t("packages.removeSelection")} onClick={() => setSelection(undefined)}>
                  <ctx.ui.Icon name="close" />
                </ctx.ui.Button>
              </div>
            )
          }}
        </Show>
      )
    },
  })
  ctx.add(Page, {
    id: "packages",
    get title() {
      return ctx.t("packages.title")
    },
    render: () => {
      const guard = watchPackageSelection(ctx, selected, () => setSelected(undefined), connectionCheck)

      return (
        <Suspense>
          <Packages
            selected={guard.visible()}
            actions={actions()}
            choose={() => open({ select: setSelected })}
            upload={upload}
            run={async (action, selection) => {
              if (!(await guard.verify(selection)) || selected() !== selection) return
              const { package: entry, connection } = selection
              history.update((draft) => {
                const items = draft.accounts[connection.key]

                if (items?.some((item) => item.package.path === entry.path))
                  draft.accounts[connection.key] = remember(items, { package: entry, usedAt: Date.now(), action: action.title })
              })

              action.run(packageInput(selection))
            }}
          />
        </Suspense>
      )
    },
  })

  ctx.add(Page, {
    id: "catalog",
    nav: {},
    get title() {
      return ctx.t("catalog.title")
    },
    render: () => (
      <Suspense>
        <Catalog />
      </Suspense>
    ),
  })
  // The picker checks its own active account. Only a completed setup should reload it from the connection form.
  const [connectionVersion, setConnectionVersion] = createSignal(0)
  const service = profileService(ctx, activated)
  const { server, client, page, dispatch } = service
  const current = ctx.sessions.current
  const matches = (session: MountedSession | undefined) => !!session && session.server.id === server()?.id

  const publicStand = () => {
    const status = page().status

    return (
      status &&
      status.url === publicAddress &&
      status.username === Product.connection.username &&
      !status.hasPassword
    )
  }

  const savedServer = () => {
    const status = page().status

    if (status && status.generation > 0 && !publicStand()) return status
  }

  let settingsOpen = false
  let confirmingRecovery = false
  let visibleChips = 0
  const [composerChips, setComposerChips] = createSignal(0)

  type Turn = { session: MountedSession; turnID: string }

  type SettingsOrigin = { source: "settings"; turn: Turn } | { source: "picker"; reopen: () => void }

  type Client = NonNullable<ReturnType<typeof client>>

  type Intent = { client: Client } & (
    | { source: "settings" | "card"; turn: Turn | undefined }
    | Extract<SettingsOrigin, { source: "picker" }>
    | { source: "pill" }
  )

  const [intent, setIntent] = createSignal<Intent>()

  function cancelContinuation() {
    setIntent((action) => action && "turn" in action ? { ...action, turn: undefined } : action)
  }

  const hasContinuation = (turn?: Turn) => {
    const action = intent()
    const pending = action && "turn" in action ? action.turn : undefined

    return turn && pending && pending.session.key === turn.session.key && pending.turnID === turn.turnID
  }

  const settingsOrigin = () => intent()?.source === "settings" || intent()?.source === "picker"

  const refresh = () => {
    if (confirmingRecovery || document.hidden || !client()) return

    const session = current()

    if (page().awaitingActivation || (!settingsOpen && !settingsOrigin() && (matches(session) || (!session && visibleChips > 0))))
      dispatch({ type: "refresh", now: Date.now(), background: true, preserveDraft: settingsOpen })
  }

  createKeyed(
    client,
    (target) => {
      if (intent()?.client !== target) setIntent(undefined)
      refresh()
      const timer = setInterval(refresh, 3000)
      document.addEventListener("visibilitychange", refresh)
      window.addEventListener("focus", refresh)
      onCleanup(() => {
        clearInterval(timer)
        document.removeEventListener("visibilitychange", refresh)
        window.removeEventListener("focus", refresh)
      })
    },
    { otherwise: () => setIntent(undefined) },
  )

  function openSettings(origin?: SettingsOrigin, close?: () => void) {
    if (page().busy || page().awaitingActivation) return
    const target = client()

    setIntent(origin && target ? { ...origin, client: target } : undefined)
    close?.()
    ctx.layout.settings("loginom")
  }

  function activated(status: Status) {
    setConnectionVersion((value) => value + 1)
    const action = intent()
    setIntent(undefined)

    if (!action || action.client !== client() || ctx.signal.aborted) return

    ctx.toast.show({ title: ctx.t("connectedTo", { url: status.url }) })

    if ((action.source === "settings" || action.source === "picker") && settingsOpen) {
      ctx.commands.run("common.goBack")

      if (action.source === "picker") action.reopen()
    }

    if ("turn" in action && action.turn) void resume(action.client, action.turn)
  }

  async function resume(target: Client, turn: Turn) {
    const sessionID = turn.session.id
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(12_000)])
    let cursor: string | undefined

    try {
      do {
        const messages = await target.message.list(cursor ? { sessionID, cursor } : { sessionID, order: "desc" }, { signal })
        const latest = messages.data.find((message) => message.type === "user" || message.type === "synthetic")

        if (latest) {
          if (latest.id === turn.turnID && target === client() && !signal.aborted)
            await target.session.synthetic(
              { sessionID, text: ctx.t("continueTask"), resume: true, ifLastInput: turn.turnID },
              { signal },
            )

          return
        }

        cursor = messages.cursor.next ?? undefined
      } while (cursor && !signal.aborted)
    } catch (error) {
      if (isConflictError(error) && error.resource === turn.turnID) return

      if (!ctx.signal.aborted) ctx.toast.show({ title: ctx.t("resumeFailed"), variant: "error" })
    }
  }

  function connect(turn?: Turn) {
    if ((!publicStand() && !savedServer()) || page().connected || page().busy || page().awaitingActivation || page().status?.recoveryPending) return
    const target = client()

    if (!target) return

    setIntent(turn ? { source: "card", client: target, turn } : { source: "pill", client: target })
    dispatch({ type: "reset" })
    dispatch({ type: "submit", submit: "save", now: Date.now() })
  }

  async function recover() {
    const target = client()
    const status = page().status

    if (confirmingRecovery || page().busy || !target || !status?.recoveryToken) return
    confirmingRecovery = true

    try {
      const confirmed = await ctx.dialogs.confirm({
        title: ctx.t("finishRecovery"),
        description: ctx.t("confirmRecovery"),
        confirm: ctx.t("finishRecovery"),
      })

      if (confirmed && !ctx.signal.aborted && target === client())
        dispatch({ type: "recover", input: { revision: status.revision, token: status.recoveryToken } })
    } finally {
      confirmingRecovery = false
    }
  }

  const Instructions = lazy(() => import("./instructions"))

  ctx.add(SettingsPage, {
    id: "loginom",
    icon: "arrow-up-right",
    get title() {
      return ctx.t("title")
    },
    render: () => (
      <Suspense>
        <Settings
          service={service}
          onRecover={recover}
          canCancelContinue={() => {
            const action = intent()

            return action?.source === "settings" && !!action.turn && (page().checking || page().awaitingActivation)
          }}
          onCancelContinue={cancelContinuation}
          onOpen={() => {
            settingsOpen = true

            if (page().awaitingActivation || page().checking) return

            const fromCard = settingsOrigin()
            dispatch({ type: "reset", blank: fromCard && !savedServer() })

            if (!fromCard && client()) dispatch({ type: "refresh", now: Date.now() })
          }}
          onClose={() => {
            settingsOpen = false

            if (page().awaitingActivation || page().checking) return

            if (settingsOrigin()) setIntent(undefined)

            dispatch({ type: "reset" })
          }}
        />
      </Suspense>
    ),
  })

  function ConnectionCard(props: { turn?: Turn; openOwn: () => void }) {
    return (
      <section
        class="grid min-w-0 gap-3 rounded-lg border border-border-base p-4"
        aria-label={ctx.t("connectTitle")}
      >
        <h3 class="text-14-medium text-text-strong">{ctx.t("connectTitle")}</h3>
        <Show
          when={!page().status?.recoveryPending}
          fallback={
            <div class="flex flex-wrap gap-2">
              <Show when={page().status?.recoveryToken}>
                <ctx.ui.Button variant="contrast" disabled={page().busy} onClick={() => void recover()}>
                  {ctx.t("finishRecovery")}
                </ctx.ui.Button>
              </Show>
              <ctx.ui.Button disabled={page().busy} onClick={() => dispatch({ type: "refresh", now: Date.now() })}>
                {ctx.t("checkStatus")}
              </ctx.ui.Button>
            </div>
          }
        >
          <Show when={publicStand()}>
            <p class="text-13-regular text-text-base">{ctx.t("publicStandDescription")}</p>
          </Show>
          <Show when={savedServer()}>
            {(status) => <p class="break-all text-13-regular text-text-base">{status().url}</p>}
          </Show>
          <div class="flex flex-wrap gap-2">
            <Show when={publicStand() || savedServer()}>
              <ctx.ui.Button
                variant="contrast"
                disabled={page().busy || page().awaitingActivation}
                onClick={() => connect(props.turn)}
              >
                {ctx.t(page().checking ? "checking" : page().saving ? "saving" : publicStand() ? "connectPublic" : "connect")}
              </ctx.ui.Button>
            </Show>
            <ctx.ui.Button
              disabled={page().busy || page().awaitingActivation || !page().status}
              onClick={props.openOwn}
            >
              {ctx.t(savedServer() ? "editConnection" : "ownServer")}
            </ctx.ui.Button>
          </div>
        </Show>
        <Show when={hasContinuation(props.turn) && (page().checking || page().awaitingActivation)}>
          <div>
            <ctx.ui.Button onClick={cancelContinuation}>{ctx.t("cancelContinue")}</ctx.ui.Button>
          </div>
        </Show>
        <Show
          when={
            page().issue ??
            page().fieldErrors.url ??
            page().fieldErrors.username ??
            page().fieldErrors.password ??
            (page().message !== "disconnected" && page().message)
          }
        >
          {(message) => (
            <p role="status" class="text-12-regular text-text-base">
              {ctx.t(message())}
            </p>
          )}
        </Show>
      </section>
    )
  }

  ctx.add(ToolRenderer, {
    tool: connectionRequiredTool,
    get title() {
      return ctx.t("connectTitle")
    },
    separate: true,
    render: (props) => (
      <Show when={props.metadata.connectionRequired === true && matches(current())}>
        <Show
          when={!page().connected}
          fallback={<p class="text-13-regular text-text-base">{ctx.t("connectedTrace")}</p>}
        >
          <Show when={props.latest && props.turnID ? current() : undefined}>
            {(session) => {
              const turn = () => {
                const turnID = props.turnID

                return turnID ? { session: session(), turnID } : undefined
              }

              return (
                <ConnectionCard
                  turn={turn()}
                  openOwn={() => {
                    const origin = turn()

                    if (origin) openSettings({ source: "settings", turn: origin })
                  }}
                />
              )
            }}
          </Show>
        </Show>
      </Show>
    ),
  })

  function ConnectionChip(props: { placement: "top-start" | "bottom-end" }) {
    const [open, setOpen] = createSignal(false)
    const direct = () => !page().connected && (publicStand() || savedServer())

    visibleChips += 1
    onMount(refresh)
    onCleanup(() => {
      visibleChips -= 1
    })

    return (
      <Popover
        open={open()}
        placement={props.placement}
        gutter={8}
        onOpenChange={(value) => {
          setOpen(value)

          if (value) refresh()
        }}
      >
        <Popover.Trigger
          type="button"
          aria-label={ctx.t("title")}
          aria-description={page().connected ? undefined : ctx.t("disconnected")}
          class="flex min-h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs text-text-base hover:bg-surface-raised-base-hover"
        >
          <span aria-hidden="true" class={page().connected ? "text-v2-state-fg-success" : "text-v2-state-fg-warning"}>
            <ctx.ui.Icon name="status-dot" />
          </span>
          <span class="flex flex-col items-start leading-3 sm:flex-row sm:items-center sm:gap-1">
            <span>{ctx.t("title")}</span>
            <Show when={!page().connected}><span>{ctx.t("disconnected")}</span></Show>
          </span>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            aria-label={ctx.t("title")}
            class="z-50 flex max-w-[calc(100vw-2rem)] flex-col items-start gap-2 rounded-lg border border-border-base bg-background-stronger p-3 text-sm shadow-lg"
          >
            <Show when={page().status?.url}>{(url) => <span class="max-w-full truncate">{url()}</span>}</Show>
            <Show when={page().status?.username}>{(name) => <span>{name()}</span>}</Show>
            <Show when={page().status?.folder}>{(folder) => <span class="max-w-full truncate">{folder()}</span>}</Show>
            <ctx.ui.Button
              disabled={page().busy || (!!direct() && page().awaitingActivation && !page().status?.recoveryPending)}
              onClick={() => {
                setOpen(false)

                if (page().status?.recoveryToken) void recover()
                else if (page().status?.recoveryPending) dispatch({ type: "refresh", now: Date.now() })
                else if (direct()) connect()
                else openSettings()
              }}
            >
              {ctx.t(page().status?.recoveryToken ? "finishRecovery" : page().status?.recoveryPending ? "checkStatus" : direct() ? "connect" : "connectionSettings")}
            </ctx.ui.Button>
          </Popover.Content>
        </Popover.Portal>
      </Popover>
    )
  }

  function ComposerConnectionChip() {
    setComposerChips((count) => count + 1)
    onCleanup(() => setComposerChips((count) => count - 1))

    return (
      <Show when={client() && (!current() || matches(current()))}>
        <ConnectionChip placement="top-start" />
      </Show>
    )
  }

  ctx.add(BuiltinSlot, {
    at: "composer.model.before",
    render: () => <ComposerConnectionChip />,
  })

  ctx.add(BuiltinSlot, {
    at: "window.header.end",
    render: () => (
      <Show when={client() && composerChips() === 0}>
        <ConnectionChip placement="bottom-end" />
      </Show>
    ),
  })

  ctx.add(SettingsPage, {
    id: "instructions",
    icon: "file-document",
    get title() {
      return ctx.t("instructionsTitle")
    },
    render: () => (
      <Suspense>
        <Instructions />
      </Suspense>
    ),
  })

  const Permissions = lazy(() => import("./permissions-page"))
  ctx.add(SettingsPage, {
    id: "permissions",
    icon: "lock",
    get title() {
      return ctx.t("permissionsTitle")
    },
    render: (input) => (
      <Suspense>
        <Permissions workspace={input.workspace} />
      </Suspense>
    ),
  })

  ctx.add(QuestionRenderer, {
    matches: (request) => request.metadata?.loginomRepeat === true,
    render: (props) => <LoginomRepeatDock {...props} />,
  })

  if (!ctx.desktop) return

  registerSystemProxy(ctx)

  const Dashboard = lazy(() => import("./dashboard"))
  const router = builtinContext(ctx).router

  const [store, setStore] = ctx.storage.memory<{ dashboard: DashboardState }>("dashboard", {
    initial: { dashboard: { nextAttempt: 1 } },
  })

  const dashboard: DashboardStore = {
    state: () => store.dashboard,
    dispatch(event) {
      const previous = unwrap(store.dashboard)
      const next = transitionDashboard(previous, event)

      if (next === previous) return

      setStore((draft) => {
        draft.dashboard = next
      })

      return next
    },
  }

  ctx.add(Page, {
    id: "dashboard",
    get title() {
      return ctx.t("dashboard")
    },
    render: () => (
      <Suspense>
        <Show
          when={dashboard.state().current?.link}
          keyed
          fallback={
            <p class="p-4" role="status">
              {ctx.t("dashboardOpenStudio")}
            </p>
          }
        >
          {(link) => <Dashboard link={link} dashboard={dashboard} />}
        </Show>
      </Suspense>
    ),
  })

  onCleanup(subscribeBuiltinDeepLinks(dashboardLinkChannel, (data) => {
    const decoded = decodeLink(data)

    if (Option.isNone(decoded)) return

    const link = decoded.value

    if ("code" in link) {
      const issue =
        link.code === "DASHBOARD_SNAPSHOT_UNAVAILABLE" || link.code === "DASHBOARD_SNAPSHOT_INVALID"
          ? "dashboardSnapshotGone"
          : link.code === "LOGINOM_CONFIG_REQUIRED"
            ? "dashboardConnect"
            : "dashboardOpenFailed"

      if (router.path().split("?")[0] === `/page/${ctx.id}/dashboard`) {
        if (dashboard.dispatch({ type: "link.failed", id: link.id, issue })) return
      }

      ctx.toast.show({ variant: "error", title: ctx.t(issue) })

      return
    }

    dashboard.dispatch({ type: "link.opened", link })
    router.openPage("dashboard")
  }))
}

export default setup
