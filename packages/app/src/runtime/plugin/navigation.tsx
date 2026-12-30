import { createEffect, createMemo, createSignal, onCleanup, Show, type JSX } from "solid-js"
import type { SessionInfo } from "@opencode/client/promise"
import { useQuery } from "@tanstack/solid-query"
import { displayName } from "@opencode/ui/project-avatar"
import { uuid } from "@opencode/util/uuid"
import { ShellNavigation, type NavigationProjectActions, type NavigationSession } from "@opencode/plugin/gui/builtin"
import { homeSessionsQuery } from "../../home/sessions/queries"
import type { ComposerState } from "@/composer/persistence"
import type { Prompt } from "@/composer/state"
import { useLanguage } from "@/runtime/i18n/language"
import { ServerConnection } from "@/runtime/server/registry"
import { useGlobal, type ServerCtx } from "@/runtime/server/runtime"
import { useServer } from "@/runtime/server/current"
import { sessionLabel } from "@/session/title"
import { sessionStatus, type SessionSidebarStatus } from "@/shell/layout/project-avatar-state"
import { setSidebarConversationActivity } from "@/shell/sidebar-peek"
import { useLayout } from "@/shell/state/layout"
import { createProjectSessionActions } from "@/shell/tabs/project-sessions"
import { useTabs, type DraftTab, type Tab } from "@/shell/tabs/tabs"
import { showToast } from "@/shell/notifications/toast"
import { notifySessionTabsRemoved } from "@/shell/titlebar/session-events"
import { mergeSidebarSessions } from "@/shell/titlebar/sidebar-sessions"
import { projectSettingsKey, useSettings } from "@/settings/model"
import { isHomeFolder } from "@/workspaces/home-folder"
import { pathKey } from "@/workspaces/path-key"
import { forgetWorkspace } from "./forget-workspace"
import { usePluginHost } from "./host"
import { Contribution } from "./render"

export function useShellNavigation() {
  const host = usePluginHost()

  return () => host.items(ShellNavigation)[0]
}

export function useManagedNavigationConnection() {
  const navigation = useShellNavigation()
  const global = useGlobal()
  const layout = useLayout()
  const tabs = useTabs()

  return createMemo(() => {
    if (!navigation()) return

    const route = layout.route()
    let server = layout.home.selection().server

    if (route.type === "session") server = route.server

    if (route.type === "draft") {
      const draft = tabs.store.find((tab) => tab.type === "draft" && tab.draftID === route.draftID)

      if (!draft) return
      server = draft.server
    }

    const connections = global.servers.list()
    const conn = server ? connections.find((item) => ServerConnection.key(item) === server) : connections[0]

    return conn?.type === "sidecar" ? conn : undefined
  })
}

export function hiddenWorkspace(ctx: ServerCtx | undefined, directory: string | undefined) {
  if (!ctx || !directory) return
  if (isHomeFolder(directory, ctx.sync.data.path.home)) return true

  const id = ctx.data.location.info({ directory })?.project.id
  const key = pathKey(directory)

  const project =
    (id ? ctx.data.project.get(id) : undefined) ??
    ctx.data.project.list({ includeHidden: true }).find((item) => pathKey(item.canonical) === key)

  return project ? project.experimental?.hidden === true : undefined
}

/** A turn that ended well while the person was elsewhere; opening the conversation reads it. */
export function finishedUnseen(
  ctx: ServerCtx,
  session: SessionInfo,
  input: { status: SessionSidebarStatus; active: boolean },
) {
  return !input.active && input.status === "unread" && (ctx.data.session.get(session.id) ?? session).outcome !== "failed"
}

/** A conversation listed by itself: its folder is the app's own, or it is the home folder. */
export function hiddenConversation(ctx: ServerCtx, session: Pick<SessionInfo, "projectID" | "location">) {
  const project = ctx.data.project.get(session.projectID)

  return (
    !!project?.experimental?.hidden ||
    isHomeFolder(project?.canonical ?? session.location.directory, ctx.sync.data.path.home)
  )
}

export async function forgetNavigationWorkspace(ctx: ServerCtx, directory: string, hiddenOnly = true) {
  if (!(await forgetWorkspace(ctx.sdk.api.experimental.project, directory, hiddenOnly))) return false

  const key = pathKey(directory)
  const cached = ctx.data.project.list({ includeHidden: true }).find((project) => pathKey(project.canonical) === key)

  if (cached) ctx.data.project.forget(cached.id)

  return true
}

export async function registerNavigationWorkspace(ctx: ServerCtx, input: { directory: string; hidden: boolean }) {
  const project = await ctx.sdk.api.experimental.project.register({
    directory: input.directory,
    experimental: { hidden: input.hidden },
  })

  ctx.data.project.remember(project)
}

export function useDiscardNavigationDraft() {
  const navigation = useShellNavigation()
  const global = useGlobal()

  return (tab: DraftTab) => {
    const policy = navigation()?.value
    const ctx = global.serverCtx(tab.server)

    if (!policy || !ctx || tab.server !== ServerConnection.Key.make("sidecar")) return
    // Read now: a draft moving to another folder is still the same store object when the cleanup runs.
    const directory = tab.directory

    void policy
      .discardDraft({
        directory,
        forget: () => forgetNavigationWorkspace(ctx, directory),
      })
      .catch(() => undefined)
  }
}

// Prepares the folder the built-in navigation gives a draft and hands it to `use`. False when that navigation does not
// serve this server.
function useNavigationDraftFolder() {
  const navigation = useShellNavigation()
  const global = useGlobal()
  const language = useLanguage()

  return (
    server: ServerConnection.Key,
    draftID: string,
    directory: string | undefined,
    use: (directory: string) => void | Promise<object>,
    wanted?: () => boolean,
  ) => {
    const policy = navigation()?.value
    const ctx = global.serverCtx(server)

    if (!policy || !ctx || server !== ServerConnection.Key.make("sidecar")) return false

    const signal = AbortSignal.timeout(15_000)

    const timedOut = () =>
      showToast({
        variant: "error",
        title: language.t("common.requestFailed"),
        description: language.t("session.new.workspaceTimedOut"),
      })

    signal.addEventListener("abort", timedOut, { once: true })
    const forget = (directory: string) => forgetNavigationWorkspace(ctx, directory)

    const open = async () => {
      let hidden = hiddenWorkspace(ctx, directory)

      if (directory && hidden === undefined) {
        await ctx.data.project.sync({ includeHidden: true }).catch(() => undefined)
        hidden = hiddenWorkspace(ctx, directory)
      }

      signal.throwIfAborted()

      const chosen = await policy.draft({
        directory,
        draftID,
        signal,
        hidden: hidden !== false,
        register: (input) => registerNavigationWorkspace(ctx, input),
        forget,
      })

      const discard = async () => {
        if (hidden !== false)
          await policy
            .discardDraft({ directory: chosen, forget: () => forget(chosen) })
            .catch(() => undefined)
      }

      try {
        signal.throwIfAborted()
        signal.removeEventListener("abort", timedOut)

        // The person can open another screen while the folder is prepared.
        if (wanted?.() === false) return await discard()

        await use(chosen)
      } catch (error) {
        await discard()
        throw error
      }
    }

    void open()
      .catch(() => {
        if (!signal.aborted) showToast({ variant: "error", title: language.t("common.requestFailed") })
      })
      .finally(() => signal.removeEventListener("abort", timedOut))

    return true
  }
}

/**
 * Opens a draft where the built-in navigation keeps its conversations: in `directory`, else in a folder of the draft's
 * own. False when that navigation does not serve this server, so the caller opens the draft its own way. A draft that
 * is no longer `wanted` when its folder is ready does not open.
 */
export function useOpenNavigationDraft() {
  const folder = useNavigationDraftFolder()
  const tabs = useTabs()

  return (
    server: ServerConnection.Key,
    draftID: string,
    directory?: string,
    model?: ReturnType<ComposerState["model"]["current"]>,
    prompt: string | Prompt = "",
    wanted?: () => boolean,
  ) =>
    folder(
      server,
      draftID,
      directory,
      (chosen) => tabs.newDraft({ server, directory: chosen, draftID }, prompt, model),
      wanted,
    )
}

/** Moves an open draft out of its project, into a folder of its own. */
export function useLeaveNavigationProject() {
  const folder = useNavigationDraftFolder()
  const tabs = useTabs()

  return (server: ServerConnection.Key, draftID: string) =>
    folder(server, draftID, undefined, (directory) =>
      tabs.updateDraft(draftID, { server, directory, worktree: undefined, branch: undefined }),
    )
}

/** What the built-in navigation needs to create a project; `open` shows the created project to the person. */
export function useNavigationProjectActions(
  server: () => ServerConnection.Key,
  open: (directory: string) => void,
): NavigationProjectActions {
  const global = useGlobal()
  const language = useLanguage()
  const tabs = useTabs()
  const leaveProject = useLeaveNavigationProject()
  const ctx = () => global.serverCtx(server())

  // A deleted project has no page, and what was not sent in it goes on without a project.
  const leaveDeleted = (directory: string) => {
    const drafts = tabs.store.filter(
      (tab): tab is DraftTab =>
        tab.type === "draft" && tab.server === server() && pathKey(tab.directory) === pathKey(directory),
    )

    for (const draft of drafts) {
      if (draft.projectPage) void tabs.closeTab(tabs.store.indexOf(draft))
      else leaveProject(server(), draft.draftID)
    }
  }

  return {
    async projectNames(signal) {
      const projects = await ctx()?.sdk.api.project.list(undefined, { signal })

      return projects?.map((project) => displayName({ name: project.name, worktree: project.canonical })) ?? []
    },
    async createProject(input) {
      const current = ctx()

      if (!current) throw new Error(language.t("common.requestFailed"))

      input.signal.throwIfAborted()

      const project = await current.sdk.api.experimental.project.register({
        directory: input.directory,
        name: input.name,
      })

      input.signal.throwIfAborted()
      current.sync.project.update(project)
      current.projects.touch(project.canonical)

      if (input.open !== false) open(project.canonical)
    },
    async forgetProject(directory, options) {
      const current = ctx()

      if (!current || !(await forgetNavigationWorkspace(current, directory, options?.hiddenOnly ?? false))) return false

      if (options?.withdraw) {
        await current.sync.project.forget(directory)
        leaveDeleted(directory)
      }

      return true
    },
  }
}

/**
 * Opens a project of the app's own server on the built-in navigation's project page, reusing its open page. False
 * when no project page applies, so the caller keeps its own route.
 */
export function useOpenNavigationProject() {
  const item = useShellNavigation()
  const global = useGlobal()
  const tabs = useTabs()

  return (server: ServerConnection.Key, directory: string) => {
    if (!item()?.value.projectPage || server !== ServerConnection.Key.make("sidecar")) return false

    global.serverCtx(server)?.projects.touch(directory)

    const existing = tabs.store.find(
      (tab) =>
        tab.type === "draft" && tab.projectPage && tab.server === server && pathKey(tab.directory) === pathKey(directory),
    )

    if (existing) tabs.select(existing)
    else void tabs.newDraft({ server, directory, projectPage: true })

    return true
  }
}

function projectHistory(ctx: ServerCtx, project: string, limit: number, signal: AbortSignal) {
  return ctx.sdk.api.session.list(
    { project, limit, parentID: null, archived: false, "experimental.sortBy": "created" },
    { signal },
  )
}

export function useNavigationProjectPage(directory: () => string | undefined) {
  const item = useShellNavigation()
  const server = useServer()
  const language = useLanguage()
  const actions = createProjectSessionActions()

  const target = createMemo(() => {
    const root = directory()
    const entry = item()

    if (!root || server.conn.type !== "sidecar" || !entry?.value.projectPage) return

    const project = server.ctx.projects.unique().find((item) => pathKey(item.worktree) === pathKey(root))

    if (project) return { entry, project }
  })

  return (composer: (placeholder: string) => JSX.Element, fallback: () => JSX.Element) => (
    <Show when={target()} fallback={fallback()}>
      {(target) => {
        let history: SessionInfo[] = []

        return (
          <Contribution plugin={target().entry.plugin} fallback={fallback}>
            {() =>
              target().entry.value.projectPage?.({
                get project() {
                  const project = target().project

                  return { id: project.id, directory: project.worktree, title: displayName(project) }
                },
                composer,
                async sessions(limit, signal) {
                  const page = await projectHistory(server.ctx, target().project.id, limit, signal)
                  signal.throwIfAborted()
                  history = page.data

                  return history.map((session) => ({ id: session.id, title: sessionLabel(session, language.t("command.session.new")) }))
                },
                openSession(id) {
                  const session = history.find((session) => session.id === id)

                  if (session) actions.openProjectSession(server.conn, target().project.worktree, session)
                },
              })
            }
          </Contribution>
        )
      }}
    </Show>
  )
}

export function PluginNavigation(props: {
  connection: ServerConnection.Sidecar
  tab?: Tab
  onNavigate?: () => void
  onOpenSession?: (id: string, open: () => void) => void
  /** Opens a new draft once the surface holding the navigation is gone, so it cannot take the focus back. */
  onOpenDraft?: (open: () => void) => void
}) {
  const item = useShellNavigation()
  const global = useGlobal()
  const language = useLanguage()
  const settings = useSettings()
  const layout = useLayout()
  const tabs = useTabs()
  const actions = createProjectSessionActions()
  const openProjectPage = useOpenNavigationProject()
  const openNavigationDraft = useOpenNavigationDraft()
  const key = () => ServerConnection.key(props.connection)
  const ctx = () => global.serverCtx(key())
  const [projectSessions, setProjectSessions] = createSignal(new Map<string, SessionInfo[]>())

  const query = useQuery(() => ({
    ...homeSessionsQuery(props.connection, ctx()),
    enabled: ctx()?.sdk.connection.status() === "connected",
  }))

  createEffect(() => {
    const current = ctx()

    if (current?.sdk.connection.status() === "connected")
      void current.data.project.sync({ includeHidden: true }).catch(() => undefined)
  })

  const statusOf = (current: ServerCtx, session: SessionInfo) =>
    sessionStatus(current, session.id, {
      root: true,
      autoApprove: settings.permissions.autoApproves(projectSettingsKey(current.sdk.scope, session.projectID)),
      snapshot: session,
    })

  const sessions = createMemo(() => {
    const current = ctx()

    if (!current) return []

    const fetched = [...(query.data?.() ?? []), ...[...projectSessions().values()].flat()]

    return current.data.session.apply(mergeSidebarSessions(fetched, current.data.session.known()))
  })

  if (!props.onNavigate) onCleanup(() => setSidebarConversationActivity(undefined))

  const openProject = (directory: string) => {
    if (!openProjectPage(key(), directory)) {
      layout.home.setSelection({ server: key(), directory })

      if (layout.route().type !== "home") tabs.toggleHome({ home: false, current: props.tab })
    }

    props.onNavigate?.()
  }

  const projectActions = useNavigationProjectActions(key, openProject)

  return (
    <Show when={item()} keyed>
      {(entry) => (
        <Contribution plugin={entry.plugin}>
          {() =>
            entry.value.render({
              get projects() {
                const draft = props.tab?.type === "draft" && props.tab.server === key() ? props.tab : undefined
                const current = ctx()
                const draftProject = draft && current?.data.location.info({ directory: draft.directory })?.project.id

                const hasDraft = (project: { id: string; worktree: string }) =>
                  draft && (draftProject === project.id || pathKey(draft.directory) === pathKey(project.worktree))

                return (current?.projects.used() ?? []).map((project) => ({
                  id: project.id,
                  directory: project.worktree,
                  title: displayName(project),
                  pageOpen: !!draft?.projectPage && hasDraft(project),
                }))
              },
              get sessions(): NavigationSession[] {
                const current = ctx()

                if (!current) return []

                return sessions().map((session) => ({
                  id: session.id,
                  title: sessionLabel(session, language.t("command.session.new")),
                  directory: current.projects.forSession(session)?.worktree ?? session.location.directory,
                  created: session.time.created,
                  updated: session.time.updated ?? session.time.created,
                  get hiddenProject() {
                    return hiddenConversation(current, session)
                  },
                  get active() {
                    return (
                      props.tab?.type === "session" && props.tab.server === key() && props.tab.sessionId === session.id
                    )
                  },
                  get activity() {
                    const status = statusOf(current, session)

                    return status === "running" || status === "input" ? status : "idle"
                  },
                  get done() {
                    return finishedUnseen(current, session, { status: statusOf(current, session), active: this.active })
                  },
                }))
              },
              async loadProjectSessions(project, limit, signal) {
                const current = ctx()

                if (!current) return false

                const page = await projectHistory(current, project, limit + 1, signal)

                signal.throwIfAborted()
                setProjectSessions((previous) => new Map(previous).set(project, page.data.slice(0, limit)))

                return page.data.length > limit
              },
              ...projectActions,
              openProject,
              openDraft(directory) {
                const open = () => openNavigationDraft(key(), uuid(), directory)

                if (props.onOpenDraft) return props.onOpenDraft(open)
                open()
                props.onNavigate?.()
              },
              async removeSessions(ids, callbacks) {
                return (await ctx()?.removeSessions(ids, callbacks)) ?? false
              },
              sessionRemoved(id, directory) {
                ctx()?.data.session.forget(id)
                notifySessionTabsRemoved({ server: key(), directory, sessionIDs: [id] })
              },
              openSession(id) {
                const session = sessions().find((item) => item.id === id)

                if (!session) return

                const connection = props.connection
                const directory = ctx()?.projects.forSession(session)?.worktree ?? session.location.directory
                const open = () => actions.openProjectSession(connection, directory, session)

                if (props.onOpenSession) return props.onOpenSession(id, open)

                open()
                props.onNavigate?.()
              },
              announce(status, label) {
                if (!props.onNavigate) setSidebarConversationActivity({ status, label })
              },
            })
          }
        </Contribution>
      )}
    </Show>
  )
}
