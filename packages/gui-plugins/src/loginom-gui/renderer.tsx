import { connectionRequiredTool, type Status } from "@loginom-ai-agent/loginom-host/settings-rpc"
import { Product } from "@loginom-ai-agent/product"
import { isModelServerID } from "@loginom-ai-agent/loginom-host/model-server-id"
import { dashboardLinkChannel } from "@loginom-ai-agent/product/dashboard-link"
import { bindPlugin, ComposerPill, createKeyed, SettingsPage, type MountedSession, type Plugin } from "@opencode/plugin/gui"
import {
  builtinContext,
  BuiltinProviderSetup,
  Page as PluginPage,
  QuestionRenderer,
  ToolRenderer,
  subscribeBuiltinDeepLinks,
  type ProviderSetupProps,
} from "@opencode/plugin/gui/builtin"
import { Option, Schema } from "effect"
import { createSignal, lazy, onCleanup, onMount, Show, Suspense } from "solid-js"
import { unwrap } from "solid-js/store"
import { DashboardLink } from "./contract"
import { transitionDashboard, type DashboardState, type DashboardStore } from "./dashboard-machine"
import type definition from "./index"
import { LoginomRepeatDock } from "./repeat-dock"
import { registerStartScreen } from "./start-screen"
import { profileService } from "./target"

import { registerSystemProxy } from "./system-proxy"
import windowSetup from "./window-renderer"

const decodeLink = Schema.decodeUnknownOption(DashboardLink)

const publicAddress = new URL(Product.connection.url).href

const setup: Plugin.Setup<typeof definition> = (ctx) => {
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

  const Catalog = lazy(() => import("./catalog-page"))
  ctx.add(PluginPage, {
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
  const Page = lazy(() => import("./page"))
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

  type Intent =
    | { source: "settings" | "card"; session: MountedSession; client: NonNullable<ReturnType<typeof client>> }
    | { source: "pill"; client: NonNullable<ReturnType<typeof client>> }

  const [intent, setIntent] = createSignal<Intent>()

  const hasContinuation = (session?: MountedSession) => {
    const action = intent()

    return !!action && action.source !== "pill" &&
      (!session || (action.session.id === session.id && action.session.server.id === session.server.id))
  }

  const refresh = () => {
    if (confirmingRecovery || document.hidden || !client()) return

    if (page().awaitingActivation || (!settingsOpen && intent()?.source !== "settings" && matches(current())))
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

  function openSettings(session?: MountedSession) {
    if (page().busy || page().awaitingActivation) return
    const target = client()

    setIntent(session && target ? { source: "settings", client: target, session } : undefined)
    ctx.layout.settings("loginom")
  }

  function activated(status: Status) {
    const action = intent()
    setIntent(undefined)

    if (!action || action.client !== client() || ctx.signal.aborted) return

    ctx.toast.show({ title: ctx.t("connectedTo", { url: status.url }) })

    if (action.source === "settings" && settingsOpen) ctx.commands.run("common.goBack")

    if (action.source === "pill") return
    const session = action.session

    void action.client.session
      .synthetic({ sessionID: session.id, text: ctx.t("continueTask"), resume: true }, { signal: ctx.signal })
      .catch(() => {
        if (!ctx.signal.aborted) ctx.toast.show({ title: ctx.t("resumeFailed"), variant: "error" })
      })
  }

  function connect(session?: MountedSession) {
    if ((!publicStand() && !savedServer()) || page().connected || page().busy || page().awaitingActivation || page().status?.recoveryPending) return
    const target = client()

    if (!target) return

    setIntent(session ? { source: "card", client: target, session } : { source: "pill", client: target })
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

  ctx.add(SettingsPage, {
    id: "loginom",
    icon: "arrow-up-right",
    get title() {
      return ctx.t("title")
    },
    render: () => (
      <Suspense>
        <Page
          service={service}
          onRecover={recover}
          canCancelContinue={() => intent()?.source === "settings" && (page().checking || page().awaitingActivation)}
          onCancelContinue={() => setIntent(undefined)}
          onOpen={() => {
            settingsOpen = true

            if (page().awaitingActivation || page().checking) return

            const fromCard = intent()?.source === "settings"
            dispatch({ type: "reset", blank: fromCard && !savedServer() })

            if (!fromCard && client()) dispatch({ type: "refresh", now: Date.now() })
          }}
          onClose={() => {
            settingsOpen = false

            if (page().awaitingActivation || page().checking) return

            if (intent()?.source === "settings") setIntent(undefined)

            dispatch({ type: "reset" })
          }}
        />
      </Suspense>
    ),
  })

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
          <Show when={props.latest}>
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
                      onClick={() => {
                        const session = current()

                        if (props.latest && session && matches(session)) connect(session)
                      }}
                    >
                      {ctx.t(page().checking ? "checking" : page().saving ? "saving" : publicStand() ? "connectPublic" : "connect")}
                    </ctx.ui.Button>
                  </Show>
                  <ctx.ui.Button
                    disabled={page().busy || page().awaitingActivation || !page().status}
                    onClick={() => {
                      const session = current()

                      if (props.latest && session && matches(session)) openSettings(session)
                    }}
                  >
                    {ctx.t(savedServer() ? "editConnection" : "ownServer")}
                  </ctx.ui.Button>
                </div>
              </Show>
              <Show when={current() && hasContinuation(current()) && (page().checking || page().awaitingActivation)}>
                <div>
                  <ctx.ui.Button onClick={() => setIntent(undefined)}>{ctx.t("cancelContinue")}</ctx.ui.Button>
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
          </Show>
        </Show>
      </Show>
    ),
  })

  ctx.add(ComposerPill, {
    id: "loginom",
    show: ({ session }) => {
      if (!matches(session)) return

      return {
        label: ctx.t("title"),
        title: ctx.t("title"),
        tone: page().connected ? "success" : "warning",
      }
    },
    menu: (input) => {
      onMount(refresh)
      const direct = () => !page().connected && (publicStand() || savedServer())

      return (
        <div class="flex flex-col items-start gap-2 p-2">
          <Show when={page().status?.url}>{(url) => <span class="max-w-full truncate">{url()}</span>}</Show>
          <Show when={page().status?.username}>{(name) => <span>{name()}</span>}</Show>
          <Show when={!page().connected}><span>{ctx.t("disconnected")}</span></Show>
          <ctx.ui.Button
            disabled={page().busy || (!!direct() && page().awaitingActivation && !page().status?.recoveryPending)}
            onClick={() => {
              input.close()

              if (page().status?.recoveryToken) void recover()
              else if (page().status?.recoveryPending) dispatch({ type: "refresh", now: Date.now() })
              else if (direct()) connect()
              else openSettings()
            }}
          >
            {ctx.t(page().status?.recoveryToken ? "finishRecovery" : page().status?.recoveryPending ? "checkStatus" : direct() ? "connect" : "connectionSettings")}
          </ctx.ui.Button>
        </div>
      )
    },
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

  ctx.add(PluginPage, {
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
