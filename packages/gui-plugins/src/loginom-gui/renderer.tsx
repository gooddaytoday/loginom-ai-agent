import { isModelServerID } from "@loginom-ai-agent/loginom-host/model-server-id"
import { dashboardLinkChannel } from "@loginom-ai-agent/product/dashboard-link"
import { bindPlugin, createKeyed, SettingsPage, type Plugin } from "@opencode/plugin/gui"
import {
  builtinContext,
  BuiltinProviderSetup,
  ComposerAddItem,
  Page,
  QuestionRenderer,
  ShellNavigation,
  subscribeBuiltinDeepLinks,
  type ComposerAddInput,
  type NavigationActivity,
  type NavigationSession,
  type ProviderSetupProps,
  type ShellNavigationInput,
} from "@opencode/plugin/gui/builtin"
import { Option, Schema } from "effect"
import { createMemo, createSignal, lazy, onCleanup, Show, Suspense, type Accessor, type Setter } from "solid-js"
import { unwrap } from "solid-js/store"
import { DashboardLink, PackagePicker, type PackageAction, type PackageInput, type PackageSelection } from "./contract"
import { transitionDashboard, type DashboardState, type DashboardStore } from "./dashboard-machine"
import { allocateManagedFolder, availableProjectName, conversationTitle, ManagedFolders } from "./folders"
import type definition from "./index"
import { remember } from "./package-model"
import { watchPackageSelection } from "./package-selection"
import { LoginomRepeatDock } from "./repeat-dock"
import { registerPackageWindows } from "./package-windows"
import { ConversationSidebar, folderActivity, type SidebarText } from "./sidebar"
import { registerStartScreen } from "./start-screen"
import setupSteps from "./step-renderer"
import { registerSystemProxy } from "./system-proxy"
import windowSetup from "./window-renderer"

const decodeLink = Schema.decodeUnknownOption(DashboardLink)

const activityLabels: Record<NavigationActivity, Parameters<SidebarText>[0]> = {
  input: "conversationWaiting",
  running: "conversationRunning",
  idle: "conversationNavigation",
}

function Navigation(props: {
  input: ShellNavigationInput
  text: SidebarText
  create(name: string, signal: AbortSignal): Promise<void>
}) {
  const loose = createMemo(() => props.input.sessions.filter((session) => session.hiddenProject))

  const projects = createMemo(() => {
    const sessions = new Map<string, NavigationSession[]>()

    for (const session of props.input.sessions) {
      if (session.hiddenProject) continue
      const conversation = sessions.get(session.directory)

      if (conversation) conversation.push(session)
      else sessions.set(session.directory, [session])
    }

    return props.input.projects.map((project) => ({
      ...project,
      conversations: sessions.get(project.directory) ?? [],
    }))
  })

  createKeyed(
    () => {
      const status = folderActivity([...loose(), ...projects().flatMap((project) => project.conversations)])

      return { status, label: props.text(activityLabels[status]) }
    },
    ({ status, label }) => props.input.announce(status, label),
    { equals: (previous, next) => previous.status === next.status && previous.label === next.label },
  )

  return (
    <ConversationSidebar
      projects={projects()}
      conversations={loose()}
      text={props.text}
      onCreate={props.create}
      onLoadProjectSessions={props.input.loadProjectSessions}
      onOpenProject={props.input.openProject}
      onOpenConversation={props.input.openSession}
    />
  )
}

function packageInput(selection: PackageSelection): PackageInput {
  return selection.kind === "loginom" ? { kind: "loginom", package: selection.package } : selection
}

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  setupSteps(ctx)
  registerStartScreen(ctx)
  windowSetup(ctx)
  registerPackageWindows(ctx)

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
          refreshSelection={() => setConnectionCheck((value) => value + 1)}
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

  const Instructions = lazy(() => import("./instructions"))

  ctx.add(SettingsPage, {
    id: "loginom",
    group: "work",
    order: 10,
    icon: "arrow-up-right",
    get title() {
      return ctx.t("title")
    },
    render: () => (
      <Suspense>
        <Settings />
      </Suspense>
    ),
  })

  if (ctx.desktop) {
    const folders = ctx.main(ManagedFolders)
    const ProjectPage = lazy(() => import("./project-page"))

    ctx.add(ShellNavigation, {
      get newSessionTitle() {
        return ctx.t("newConversation")
      },
      sidebarShortcut: "mod+b",
      projectPage: (input) => (
        <Suspense>
          <ProjectPage input={input} folders={folders} />
        </Suspense>
      ),
      render: (input) => (
        <Navigation
          input={input}
          text={(key) => ctx.t(key)}
          create={async (requested, attempt) => {
            const signal = AbortSignal.any([attempt, ctx.signal])
            const names = await input.projectNames(signal)
            signal.throwIfAborted()

            const name = availableProjectName(requested, names)

            await allocateManagedFolder(
              folders.project(name),
              (directory) => {
                signal.throwIfAborted()

                return input.createProject({ directory, name, signal })
              },
              input.forgetProject,
            )
          }}
        />
      ),
      async draft({ directory, draftID, hidden, register, forget, signal }) {
        if (directory && !hidden) return directory

        const active = AbortSignal.any([signal, ctx.signal])

        const draft = await allocateManagedFolder(
          folders.draftDirectory(draftID),
          async (directory) => {
            active.throwIfAborted()
            await register({ directory, hidden: true })
            active.throwIfAborted()
          },
          forget,
        )

        return draft.directory
      },
      async discardDraft(input) {
        const options = { signal: ctx.signal }

        if (await folders.isDraftDirectory(input.directory, options)) await input.forget()
      },
      prepare({ hidden, prompt, register, forget }) {
        if (!hidden) return

        return () =>
          allocateManagedFolder(
            folders.conversation(conversationTitle(prompt, ctx.t("newConversation"))),
            (directory) => register({ directory, hidden: true }),
            forget,
          )
      },
    })
  }

  ctx.add(SettingsPage, {
    id: "instructions",
    group: "work",
    order: 40,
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
    group: "work",
    order: 50,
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
