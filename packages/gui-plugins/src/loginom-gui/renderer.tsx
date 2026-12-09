import type { ConversationSkillDraft } from "@loginom-ai-agent/loginom-agent/conversation-skill"
import { checkToolName, improveCheckMarker, type CheckReport } from "@loginom-ai-agent/loginom-host/package-check-rpc"
import { isModelServerID } from "@loginom-ai-agent/loginom-host/model-server-id"
import { dashboardLinkChannel } from "@loginom-ai-agent/product/dashboard-link"
import { bindPlugin, createKeyed, SettingsPage, type Plugin } from "@opencode/plugin/gui"
import {
  builtinContext,
  BuiltinProviderSetup,
  BuiltinSlot,
  Page,
  PermissionDock,
  QuestionRenderer,
  ShellNavigation,
  TimelineInstructionSource,
  ToolRenderer,
  subscribeBuiltinDeepLinks,
  type NavigationActivity,
  type NavigationSession,
  type ProviderSetupProps,
  type ShellNavigationInput,
} from "@opencode/plugin/gui/builtin"
import { SessionMessage } from "@opencode/schema/session-message"
import { Button } from "@opencode/ui/button"
import { Card, CardTitle } from "@opencode/ui/card"
import { uuid } from "@opencode/util/uuid"
import { Option, Schema } from "effect"
import { batch, createMemo, createSignal, lazy, onCleanup, Show, Suspense, type ComponentProps } from "solid-js"
import { unwrap } from "solid-js/store"
import setupAppVerified from "./app-verified"
import closeConversation from "./close-conversation"
import { checkAction, documentAction, isReady, stageDEntriesEnabled } from "./catalog"
import { registerComposer } from "./composer"
import {
  DashboardLink,
  PackagePicker,
  type PackageAction,
  type PackageInput,
  type PackageSelection,
  type RemotePackageSelection,
} from "./contract"
import { registerConversationSkill } from "./conversation-skill"
import { transitionDashboard, type DashboardState, type DashboardStore } from "./dashboard-machine"
import { transitionImproveRequests, type ImproveRequest } from "./machine"
import type { ChatAction } from "./documentation-run"
import { allocateManagedFolder, availableProjectName, conversationTitle, ManagedFolders } from "./folders"
import { registerFilesAndSteps } from "./files-and-steps"
import type definition from "./index"
import { restoreLocalPackage, savedLocalPackagePath, saveLocalPackagePath } from "./local-package"
import { transitionUploadWarning, type UploadWarningEvent, type UploadWarnings } from "./machine"
import { modelServerSetupID } from "./model-server-setup"
import { createNavigationActions } from "./navigation-actions"
import setupPackageSchema from "./package-schema/renderer"
import type { SidebarActions } from "./sidebar-actions"
import { registerNodeContext } from "./node-context-renderer"
import type { CheckConversation } from "./package-check"
import { PackageCheckResult, readCheckReport } from "./package-check-result"
import { remember } from "./package-model"
import { watchPackageSelection, watchPackageVariables } from "./package-selection"
import PermissionPrompt from "./permission-dock"
import { permissionDescription } from "./permission-model"
import { LoginomRepeatDock } from "./repeat-dock"
import { registerPackageWindows } from "./package-windows"
import { profileDirectory, profileService } from "./profile-service"
import { ConversationSidebar, folderActivity, type SidebarText } from "./sidebar"
import { registerStartScreen } from "./start-screen"
import setupPackageChanges from "./package-changes-renderer"
import { createReplacementRequests } from "./package-changes-replacements"
import { registerStepFailure } from "./step-failure/register"
import { createStepProtection } from "./step-busy"
import { registerSteps } from "./step-renderer"
import { registerTurnInterruption } from "./turn-interruption"
import { registerSystemProxy } from "./system-proxy"
import setupTurnPresentation from "./turn-presentation"
import windowSetup from "./window-renderer"
import { createConnection } from "./connection"

const decodeLink = Schema.decodeUnknownOption(DashboardLink)

const activityLabels: Record<NavigationActivity, Parameters<SidebarText>[0]> = {
  input: "conversationWaiting",
  running: "conversationRunning",
  idle: "conversationNavigation",
}

function Navigation(props: {
  input: ShellNavigationInput
  text: SidebarText
  actions: SidebarActions
  create(name: string, signal: AbortSignal): Promise<void>
  renderAttention: ComponentProps<typeof ConversationSidebar>["renderAttention"]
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
      actions={props.actions}
      onCreate={props.create}
      onLoadProjectSessions={props.input.loadProjectSessions}
      onOpenProject={props.input.openProject}
      onOpenConversation={props.input.openSession}
      renderAttention={props.renderAttention}
    />
  )
}

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  setupAppVerified(ctx)
  ctx.add(TimelineInstructionSource, "api/loginom-profile")

  const failure = registerStepFailure(ctx)
  registerTurnInterruption(ctx, failure)
  const protection = createStepProtection(() => ctx.sessions.current())
  const replacements = createReplacementRequests()
  const operationActive = () => protection.active() !== undefined
  // The package schema needs the connection, and the package windows need the schema. Connection
  // polling reads the windows through this holder, so a refresh during setup cannot hit a TDZ binding.
  const packageWindows = { open: () => false }
  const connection = createConnection(ctx, () => packageWindows.open() || operationActive())
  const packageSchema = setupPackageSchema(ctx, replacements, connection.packageViewConnection, connection.watchDiagramConnection)
  registerSteps(ctx, protection, failure.confirmed, packageSchema)
  registerFilesAndSteps(ctx)
  setupPackageChanges(ctx, packageSchema, replacements, connection.packageViewConnection, connection.packageViewConnectionPending)
  closeConversation(ctx)
  registerNodeContext(ctx)
  setupTurnPresentation(ctx, failure.confirmed)
  windowSetup(ctx)
  packageWindows.open = registerPackageWindows(ctx, operationActive, packageSchema.openNode)

  const Documentation = lazy(() => import("./documentation"))
  const Check = lazy(() => import("./package-check"))

  const [chatAction, setChatAction] = createSignal<
    ChatAction | { kind: "draft-prompt"; server: string; sessionID: string; prompt: string }
  >()

  const [opened, setOpened] = createSignal<{ server: string; sessionID: string; selection: RemotePackageSelection }>()
  const [checked, setChecked] = createSignal<{ source: PackageInput; conversation?: CheckConversation }>()
  const router = builtinContext(ctx).router
  const checkTarget = () => new URLSearchParams(router.path().split("?", 2)[1]).has("source") ? undefined : checked()

  const [improveRequests, setImproveRequests] = createSignal<readonly ImproveRequest[]>([])

  function beginImproveRequest(request: ImproveRequest) {
    const pending = improveRequests()
    const next = transitionImproveRequests(pending, { type: "started", request })

    if (pending === next) return
    setImproveRequests(next)

    return () => {
      if (!ctx.signal.aborted) {
        setImproveRequests((current) => transitionImproveRequests(current, { type: "finished", request }))
      }
    }
  }

  const improve = async (conversation: CheckConversation, report: CheckReport) => {
    const { id, server } = conversation

    const edits = report.findings.flatMap((finding) => finding.edit ? [finding.edit] : [])

    if (!edits.length) return

    if (report.source !== "loginom") {
      const lines = edits.map((edit) => {
        if (edit.mode === "rename_only") return ctx.t("check.rename", { before: edit.before, after: edit.label })

        if (edit.mode === "branch") return ctx.t("check.branch", { title: edit.title })

        return edit.description + "\n" + JSON.stringify(edit.parameters)
      })

      setChatAction({
        kind: "draft-prompt",
        sessionID: id,
        server: server.id,
        prompt: [ctx.t("check.improvePrompt", { name: report.name }), ...lines].join("\n"),
      })
      ctx.tabs.open({ server: server.id, id }, { focus: true })

      return
    }

    if (!report.sourcePath || !report.sourceVerified || !report.planID) {
      ctx.toast.show({ variant: "error", title: ctx.t("check.improveRecheck") })

      return
    }

    const finish = beginImproveRequest({ kind: "send", server: server.id, sessionID: id })

    if (!finish) return

    try {
      await server.client.session.prompt(
        {
          id: SessionMessage.ID.create(),
          sessionID: id,
          text: ctx.t("check.improveServerPrompt", { path: JSON.stringify(report.sourcePath) }),
          delivery: "queue",
          metadata: { [improveCheckMarker]: report.planID },
        },
        { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(15_000)]) },
      )

      if (!ctx.signal.aborted) ctx.tabs.open({ server: server.id, id }, { focus: true })
    } catch {
      if (!ctx.signal.aborted) ctx.toast.show({ variant: "error", title: ctx.t("failed") })
    } finally {
      finish()
    }
  }

  const openPackageChat = async (selection: RemotePackageSelection) => {
    const server = ctx.servers.get(selection.connection.server)

    if (!server) return
    const finish = beginImproveRequest({ kind: "open" })

    if (!finish) return

    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(15_000)])
    const path = router.path()

    try {
      const directory = await profileDirectory(server, signal)

      if (ctx.signal.aborted || router.path() !== path) return

      if (!directory) throw Error("Loginom conversation directory unavailable")

      const session = await server.client.session.create(
        { title: `${ctx.t("packages.openChat")} · ${selection.package.name}`, agent: "build", location: { directory } },
        { signal },
      )

      if (ctx.signal.aborted || router.path() !== path) return
      setOpened({ server: server.id, sessionID: session.id, selection })
      setChatAction({
        kind: "draft-prompt",
        server: server.id,
        sessionID: session.id,
        prompt: ctx.t("packages.chatContext", { path: JSON.stringify(selection.package.path) }),
      })
      builtinContext(ctx).tabs.open({ server: server.id, id: session.id }, {
        focus: true,
        onUnavailable: () => {
          if (opened()?.sessionID === session.id) setOpened(undefined)

          if (chatAction()?.sessionID === session.id) setChatAction(undefined)
        },
      })
    } catch {
      if (!ctx.signal.aborted) ctx.toast.show({ variant: "error", title: ctx.t("failed") })
    } finally {
      finish()
    }
  }

  // The package that «What to do with the package» handed to the wizard; the wizard opens with it.
  const [documented, setDocumented] = createSignal<PackageInput>()

  createKeyed(ctx.use(PackagePicker), (picker) => {
    if (stageDEntriesEnabled()) {
      onCleanup(picker.register({
        id: checkAction.id,
        get title() {
          return ctx.t("check.title")
        },
        get description() {
          return ctx.t("catalog.item.package-linter.description")
        },
        acceptsFile: true,
        run(input) {
          setChecked({ source: input })
          router.openPage("check-package")
        },
      }))

    }

    if (!isReady(documentAction)) return

    onCleanup(
      picker.register({
        id: "document-package",
        get title() {
          return ctx.t("docs.action")
        },
        get description() {
          return ctx.t("docs.actionDescription")
        },
        acceptsFile: true,
        run(input) {
          setDocumented(input)
          builtinContext(ctx).router.openPage("document-package")
        },
      }),
    )
  })

  createKeyed(
    () => {
      const action = chatAction()

      if (!action) return

      const session = ctx.sessions.current()

      if (session?.id !== action.sessionID || session.server.id !== action.server) return

      const screen = ctx.screen.current()

      if (screen) return { action, session, screen }
    },
    ({ action, session, screen }) => {
      setChatAction(undefined)

      if (action.kind === "preview") ctx.links.open({ href: action.file, exact: true, session })

      if (action.kind === "draft-prompt") {
        screen.composer.insert(action.prompt)
        screen.composer.focus()
      }

      if (action.kind === "discuss") {
        for (const path of action.files) screen.composer.attach({ type: "file", path })
      }
    },
  )
  ctx.add(Page, {
    id: "document-package",
    get title() {
      return ctx.t("docs.title")
    },
    render: () => (
      <Suspense>
        <Documentation source={documented()} onChatAction={setChatAction} />
      </Suspense>
    ),
  })

  ctx.add(Page, {
    id: "check-package",
    get title() {
      return ctx.t("check.title")
    },
    render: () => (
      <Suspense>
        <Check
          source={checkTarget()?.source}
          candidate={checkTarget()?.conversation}
          show={packageSchema.openChecked}
          improve={improve}
        />
      </Suspense>
    ),
  })
  ctx.add(ToolRenderer, {
    tool: "loginom_dock_prepare",
    get title() {
      return ctx.t("permissionDeniedBySettings")
    },
    separate: true,
    matches: (status, metadata) => status === "error" && metadata.permissionRefusal === "denied",
    handlesFailure: (metadata) => metadata.permissionRefusal === "denied",
    render: () => (
      <Card variant="error" class="flex flex-col items-start gap-2">
        <CardTitle variant="error">{ctx.t("permissionDeniedBySettings")}</CardTitle>
        <Button size="small" variant="outline" onClick={() => ctx.layout.settings("permissions")}>
          {ctx.t("permissionsOpen")}
        </Button>
      </Card>
    ),
  })
  ctx.add(ToolRenderer, {
    tool: checkToolName,
    get title() {
      return ctx.t("check.title")
    },
    separate: true,
    matches: (status, metadata) => status === "completed" && Option.isSome(readCheckReport(metadata.packageCheck)),
    render: (props) => {
      const session = () => {
        const current = ctx.sessions.current()

        if (current?.key === props.sessionKey) return current
      }

      return (
        <Show when={Option.getOrUndefined(readCheckReport(props.metadata.packageCheck))}>
          {(report) => (
            <PackageCheckResult
              report={report()}
              t={ctx.t}
              show={(finding) => {
                const current = session()

                if (current) packageSchema.openChecked(current, finding)
              }}
              improve={() => {
                const current = session()

                if (current) void improve(current, report())
              }}
            />
          )}
        </Show>
      )
    },
  })

  const ModelServer = lazy(() => import("./model-server"))

  ctx.add(BuiltinProviderSetup, {
    id: modelServerSetupID,
    get title() {
      return ctx.t("modelServerTitle")
    },
    matchesProvider: isModelServerID,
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
  const NewSkill = lazy(() => import("./new-skill-page"))
  const [conversationDraft, setConversationDraft] = createSignal<{ id: string; draft: ConversationSkillDraft }>()

  registerConversationSkill(ctx, (draft) => {
    const id = uuid()
    setConversationDraft({ id, draft })
    builtinContext(ctx).router.openPage("new-skill", new URLSearchParams({ draft: id }))
  })

  const Picker = lazy(() => import("./package-picker"))
  const Packages = lazy(() => import("./packages-page"))

  const [uploadWarnings, setUploadWarnings] = createSignal<UploadWarnings>(new Map())

  const packagesPath = `/page/${ctx.id}/packages`

  const activePackages = createMemo(() => {
    const [path, search] = ctx.router.path().split("?", 2)

    if (path !== packagesPath) return

    return { ownerPath: new URLSearchParams(search).get("from") ?? undefined }
  })

  function updateUploadWarning(event: UploadWarningEvent) {
    setUploadWarnings((current) => transitionUploadWarning(current, event))
  }

  const history = ctx.stores.recent
  const [connectionCheck, setConnectionCheck] = createSignal(0)
  const [selected, setSelected] = createSignal<PackageSelection>()
  const desktop = builtinContext(ctx).desktop
  const [savedPath, setSavedPath] = createSignal(desktop ? savedLocalPackagePath() : undefined)
  const [actions, setActions] = createSignal<readonly PackageAction[]>([])

  function selectPackage(entry?: PackageSelection, localPath?: string) {
    const path = desktop && entry?.kind === "file" ? localPath ?? desktop.pathForFile?.(entry.file) : undefined

    if (desktop) saveLocalPackagePath(path)
    batch(() => {
      setSelected(entry)
      setSavedPath(path)
    })
  }

  function open(options: {
    action?: PackageAction
    showPage?: () => void
    upload?: { ownerPath: string | undefined; file?: File }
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
          initialFile={options.upload?.file}
          acceptsFile={options.action?.acceptsFile ?? !options.action}
          chooseLocal={options.action?.chooseLocal}
          recent={(account) => history.value.accounts[account] ?? []}
          refreshSelection={() => {
            setConnectionCheck((value) => value + 1)

            connection.refreshFromPicker()
          }}
          connectionVersion={connection.version()}
          connectionCard={() => connection.pickerCard(() => open(options), dialog.close)}
          close={dialog.close}
          onUploadInterrupted={() => {
            if (ctx.signal.aborted || !options.upload) return

            // Browser Back can leave the upload dialog open after Packages unmounts.
            const { ownerPath } = options.upload
            const page = activePackages()

            updateUploadWarning({
              type: "interrupted",
              ownerPath,
              surface: page && page.ownerPath === ownerPath ? "packages" : "conversation",
            })
          }}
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
            options.action?.run(input)
            options.select?.(input)
          }}
        />
      </Suspense>
    ))
  }

  const pick = (select: (input: PackageInput) => void, showPage: () => void) =>
    open({ select, showPage })

  ctx.provide(PackagePicker, {
    open: (action) => open({ action }),
    pick,
    register(action) {
      setActions((list) => [...list.filter((item) => item.id !== action.id), action])

      return () => setActions((list) => list.filter((item) => item !== action))
    },
  })

  const run = (action: PackageAction, selection: RemotePackageSelection, conversation?: CheckConversation) => {
    const { package: entry, connection } = selection
    history.update((draft) => {
      const items = draft.accounts[connection.key]

      if (items?.some((item) => item.package.path === entry.path))
        draft.accounts[connection.key] = remember(items, { package: entry, usedAt: Date.now(), action: action.title })
    })

    if (action.id === checkAction.id && conversation) {
      setChecked({ source: selection, conversation })
      router.openPage("check-package")
    } else action.run(selection)
  }

  registerComposer(ctx, {
    actions,
    refresh: connectionCheck,
    choose: (select, showPage) => open({ select, showPage }),
    selected,
    showDiagram: selectPackage,
    opened,
    clearOpened: () => setOpened(undefined),
    run,
  })
  registerStartScreen(ctx)

  ctx.add(BuiltinSlot, {
    at: "composer.above",
    render: (input) => (
      <Show when={uploadWarnings().get(ctx.router.path()) === "conversation"}>
        <div class="pointer-events-none absolute inset-x-0 z-10 -mt-2 flex -translate-y-full items-center gap-2 rounded-lg border border-border-weak-base bg-surface-base px-3 py-2 text-13-regular text-v2-state-fg-danger">
          <p role="alert" class="flex-1">{ctx.t("packages.uploadUncertain")}</p>
          <ctx.ui.IconButton
            icon="close"
            label={ctx.t("packages.dismissUploadWarning")}
            class="pointer-events-auto shrink-0"
            onClick={() => {
              updateUploadWarning({ type: "cleared", ownerPath: ctx.router.path() })
              input.focusEditor()
            }}
          />
        </div>
      </Show>
    ),
  })

  ctx.add(Page, {
    id: "packages",
    get title() {
      return ctx.t("packages.title")
    },
    render: () => {
      const restored = restoreLocalPackage(() => {
        const path = selected() ? undefined : savedPath()

        if (!path) return
        const server = ctx.servers.list().map((id) => ctx.servers.get(id)).find((candidate) => candidate?.local)

        return { client: server?.client, path }
      })

      const current = () => selected() ?? restored().selection

      const guard = watchPackageSelection(ctx, current, () => selectPackage(undefined), connectionCheck)
      const variables = watchPackageVariables(ctx, guard)

      return (
        <Suspense>
          <Packages
            selected={guard.visible()}
            emptyHint={ctx.t(restored().emptyHint)}
            uploadInterrupted={uploadWarnings().has(activePackages()?.ownerPath)}
            actions={actions()}
            openChat={async (entry) => {
              if ((await guard.verify(entry)) && guard.visible() === entry) await openPackageChat(entry)
            }}
            choose={() => open({ select: selectPackage })}
            upload={(file) => {
              const ownerPath = activePackages()?.ownerPath

              updateUploadWarning({ type: "cleared", ownerPath })
              open({ upload: { ownerPath, file }, select: selectPackage })
            }}
            variables={variables}
            run={async (action, selection) => {
              if ((await guard.verify(selection)) && selected() === selection) run(action, selection)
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

  ctx.add(Page, {
    id: "new-skill",
    get title() {
      return ctx.t("catalog.own.new")
    },
    render() {
      const currentDraft = () => {
        const draft = conversationDraft()
        const id = new URLSearchParams(ctx.router.path().split("?")[1]).get("draft")

        return draft?.id === id ? draft.draft : undefined
      }

      return (
        <Suspense>
          <Show when={currentDraft()} keyed fallback={<NewSkill />}>
            {(draft) => <NewSkill fromConversation={draft} />}
          </Show>
        </Suspense>
      )
    },
  })

  ctx.add(PermissionDock, {
    id: "loginom",
    matches: (request) => permissionDescription(request) !== undefined,
    get waiting() {
      return ctx.t("permissionWaiting")
    },
    render: (input) => <PermissionPrompt {...input} />,
  })

  const Diagnostics = lazy(() => import("./diagnostics-page"))
  const Instructions = lazy(() => import("./instructions"))

  ctx.add(SettingsPage, {
    id: "loginom",
    group: "work",
    order: 10,
    icon: "arrow-up-right",
    get title() {
      return ctx.t("title")
    },
    render: connection.renderSettings,
  })
  ctx.add(SettingsPage, {
    id: "diagnostics",
    group: "application",
    order: 40,
    icon: "checklist",
    get title() {
      return ctx.t("diagnostics.title")
    },
    render: (input) => (
      <Suspense>
        <Diagnostics workspace={input.workspace} />
      </Suspense>
    ),
  })

  if (ctx.desktop) {
    const folders = ctx.main(ManagedFolders)
    const ProjectPage = lazy(() => import("./project-page"))
    const server = createMemo(() => profileService(ctx))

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
      render: (input) => {
        const create = async (requested: string, attempt: AbortSignal, open: boolean) => {
          const signal = AbortSignal.any([attempt, ctx.signal])
          const names = await input.projectNames(signal)
          signal.throwIfAborted()

          const name = availableProjectName(requested, names)

          const project = await allocateManagedFolder(
            folders.project(name),
            (directory) => {
              signal.throwIfAborted()

              return input.createProject({ directory, name, signal, open })
            },
            input.forgetProject,
          )

          return { directory: project.directory, title: name }
        }

        const actions = createNavigationActions(ctx, input, folders, create)

        return (
          <Navigation
            input={input}
            text={(key) => ctx.t(key)}
            actions={actions}
            renderAttention={(session) => (
              <failure.Attention server={server()?.id} sessionID={session().id} busy={session().activity !== "idle"} />
            )}
            create={async (name, signal) => {
              await create(name, signal, true)
            }}
          />
        )
      },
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

  const Network = lazy(() => import("./network"))

  ctx.add(SettingsPage, {
    id: "network",
    group: "work",
    order: 60,
    icon: "globe",
    get title() {
      return ctx.t("network.title")
    },
    get entries() {
      return [
        { id: "network-proxy", title: ctx.t("network.proxy") },
        { id: "network-port", title: ctx.t("network.port") },
        ...(ctx.desktop ? [{ id: "network-updates", title: ctx.t("network.updates") }] : []),
      ]
    },
    render: () => (
      <Suspense>
        <Network />
      </Suspense>
    ),
  })

  if (!ctx.desktop) return

  registerSystemProxy(ctx)

  const Dashboard = lazy(() => import("./dashboard"))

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
