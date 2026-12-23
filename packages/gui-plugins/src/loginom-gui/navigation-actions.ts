import { isSessionNotFoundError } from "@opencode/client/promise"
import { createKeyed, type IpcClient, type Plugin } from "@opencode/plugin/gui"
import { builtinContext, type ShellNavigationInput } from "@opencode/plugin/gui/builtin"
import { createSignal, onCleanup } from "solid-js"
import { isManagedProject, type ManagedFolders } from "./folders"
import type definition from "./index"
import type { ProjectContent, SidebarActionIssue } from "./machine"
import { createSidebarActionController } from "./sidebar-action-controller"
import type { SidebarActions } from "./sidebar-actions"
import { createSidebarOperations, SidebarActionError } from "./sidebar-operations"
import { createSidebarPins, projectPin, sessionPin } from "./sidebar-pins"

type Context = Parameters<Plugin.Setup<typeof definition>>[0]

export function createNavigationActions(
  ctx: Context,
  input: ShellNavigationInput,
  folders: IpcClient<typeof ManagedFolders.spec>,
  createProject: (name: string, signal: AbortSignal, open: boolean) => Promise<{ directory: string; title: string }>,
  fillProject: (directory: string, content: Partial<ProjectContent>) => Promise<void>,
): SidebarActions {
  const store = ctx.stores["loginom.sidebar.pins"]
  const pins = createSidebarPins(store)
  const [movedProject, setMovedProject] = createSignal<{ directory: string }>()
  const connected = () => {
    const server = ctx.servers.get("sidecar")

    return server?.connected ? server : undefined
  }

  createKeyed(connected, (server) => {
    onCleanup(server.data.on("session.deleted", (event) => pins.remove([sessionPin(event.data.sessionID)])))
  })

  createKeyed(
    () => {
      const server = connected()

      if (server) return { server, ids: store.value.ids }
    },
    ({ server, ids }) => {
      const controller = new AbortController()

      onCleanup(() => controller.abort())

      for (const pin of ids) {
        if (!pin.startsWith("session:")) continue

        const id = pin.slice("session:".length)

        if (input.sessions.some((item) => item.id === id)) continue

        void server.client.session.get({ sessionID: id }, { signal: controller.signal }).then(
          (item) => {
            if (!controller.signal.aborted) server.data.session.remember(item)
          },
          (error: unknown) => {
            if (isSessionNotFoundError(error)) pins.remove([pin])
          },
        )
      }
    },
    { equals: (a, b) => a.server === b.server && a.ids === b.ids },
  )

  function operations() {
    const server = connected()

    if (!server) throw new SidebarActionError("actionUnavailable")

    return createSidebarOperations({
      session: server.client.session,
      folders,
      project: (id) => input.projects.find((item) => item.id === id),
      hidden: (item) => server.data.project.get(item.projectID)?.experimental?.hidden === true,
      busy: (item) =>
        input.sessions.some((entry) => entry.id === item.id && entry.activity !== "idle") ||
        server.data.session.status(item.id) === "running" ||
        server.data.session.pending.list(item.id).some((entry) => entry.type !== "synthetic"),
      createProject: (name) => createProject(name, ctx.signal, false),
      async renameProject(id, name) {
        // The server announces the change, and the navigation follows it.
        await server.client.project.update({ projectID: id, name })
      },
      fillProject,
      async registerLoose(directory) {
        const project = await server.client.experimental.project.register({ directory, experimental: { hidden: true } })

        server.data.project.remember(project)
      },
      forgetNewProject: input.forgetProject,
      forgetLoose: (directory) => input.forgetProject(directory, { hiddenOnly: true }),
      observe: (item) => server.data.session.remember(item),
      removeSessions(ids, callbacks) {
        if (!input.removeSessions) throw new SidebarActionError("actionUnavailable")
        return input.removeSessions(ids, callbacks)
      },
      sessionDeleted(id, directory) {
        pins.remove([sessionPin(id)])
        input.sessionRemoved?.(id, directory)
      },
      async projectDeleted(_id, directory) {
        if (!(await input.forgetProject(directory, { withdraw: true }))) throw new SidebarActionError("actionFailed")
        pins.remove([projectPin(directory)])
      },
    })
  }

  function issueText(issue: SidebarActionIssue) {
    if (typeof issue === "string") return ctx.t(issue)

    const progress =
      issue.remaining === undefined
        ? ctx.t("projectDeletePartialUnknown", { removed: issue.removed })
        : ctx.t("projectDeletePartial", { removed: issue.removed, remaining: issue.remaining })
    return `${progress} ${ctx.t(issue.reason)}`
  }

  const controller = createSidebarActionController({
    operations: {
      async count(id) {
        return operations().count(id)
      },
      async execute(action) {
        return operations().execute(action)
      },
    },
    notify: (issue) => ctx.toast.show({ variant: "error", title: ctx.t("actions"), description: issueText(issue) }),
    moved(outcome) {
      if (outcome.type === "detached") {
        ctx.toast.show({ title: ctx.t("detach"), description: ctx.t("detached") })

        return
      }

      const name = outcome.project.title
      const count = outcome.count
      setMovedProject({ directory: outcome.project.directory })
      ctx.toast.show({
        title: ctx.t("move"),
        description: count ? ctx.t("movedFiles", { name, count }) : ctx.t("moved", { name }),
      })
    },
  })

  return {
    ...controller,
    movedProject,
    pathForFile: builtinContext(ctx).desktop?.pathForFile,
    pinned: pins.has,
    togglePin: pins.toggle,
    canManage: isManagedProject,
    confirmText: (key, name) => ctx.t(key, { name }),
    issueText,
    locale: () => ctx.locale.locale(),
    filesLabel: (key, count) => ctx.t(key, { count }),
  }
}
